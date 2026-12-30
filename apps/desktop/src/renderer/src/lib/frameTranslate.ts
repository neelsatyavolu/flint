/** Asks for one piece of text; answers with its translation, or null when that failed. Returns a function that stops listening. */
export type WantPart = (part: string, reply: (text: string | null) => void) => () => void;
export type FrameTranslation = { shown: boolean; attempt: number; language: string; want: WantPart };

/**
 * Translates a loaded mail document in place. The text is taken a line of layout at a time (a paragraph, a cell, a
 * button); links, bold text and pictures inside it travel as numbered markers and come back around the matching words.
 * Answers only ever become text nodes and copies of the mail's own elements, so nothing in them can run or style.
 */

const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TEXTAREA", "SELECT", "OPTION", "TITLE", "HEAD"]);
const MARKER = /<(\/?)(\d+)(\/?)>/g;
const LOOKS_LIKE_MARKUP = /<\/?\d+\/?>|\[\[\d+\]\]/;
const LETTER = /\p{L}/u;
const FOREIGN_LETTER = /(?!\p{Script=Latin})\p{L}/gu;
const MAX_CHARS = 12_000;
const DIMMED = 0.4;
const REVEAL: KeyframeAnimationOptions = { duration: 420, easing: "cubic-bezier(0.22, 1, 0.36, 1)" };

type Unit = { parent: Element; nodes: Node[]; source: string; elements: Map<number, Element>; lead: string; tail: string };
type Shown = { unit: Unit; translated: Node[] | null; dim: Animation | null; stop: () => void };

const isElement = (n: Node): n is Element => n.nodeType === 1;

function isBlock(el: Element, view: Window): boolean {
  if (el.tagName === "BR" || el.tagName === "IMG") return false;
  const { display } = view.getComputedStyle(el);
  return !display.startsWith("inline") && display !== "contents";
}

const hasBlock = (el: Element, view: Window): boolean => [...el.children].some((c) => isBlock(c, view) || hasBlock(c, view));

/** The text of a run with its elements as markers. */
function serialize(nodes: Node[], elements: Map<number, Element>, pre: boolean): string {
  return nodes.map((n) => {
    if (n.nodeType === 3) return pre ? n.nodeValue ?? "" : (n.nodeValue ?? "").replace(/[ \t\r\n\f]+/g, " ");
    if (!isElement(n)) return "";
    const id = elements.size + 1;
    elements.set(id, n);
    const inner = serialize([...n.childNodes], elements, pre);
    return LETTER.test(inner) || inner.trim() ? `<${id}>${inner}</${id}>` : `<${id}/>`;
  }).join("");
}

/** Two line breaks in a row start a new paragraph, whatever the mail calls it. */
function splitParagraphs(run: Node[]): Node[][] {
  const out: Node[][] = [[]];
  const blank = (n: Node) => n.nodeType !== 1 && !(n.nodeValue ?? "").trim();
  const isBreak = (n: Node | undefined) => n !== undefined && isElement(n) && n.tagName === "BR";
  run.forEach((n, i) => {
    let next = i + 1;
    while (next < run.length && blank(run[next]!)) next++;
    let prev = i - 1;
    while (prev >= 0 && blank(run[prev]!)) prev--;
    if (isBreak(n) && (isBreak(run[next]) || isBreak(run[prev]))) out.push([]);
    else out.at(-1)!.push(n);
  });
  return out;
}

function toUnit(parent: Element, run: Node[], view: Window): Unit | null {
  let nodes = run;
  let holder = parent;
  // A run that is one wrapper around everything is that wrapper's text; fewer markers, fewer ways to go wrong.
  for (;;) {
    const solid = nodes.filter((n) => isElement(n) || (n.nodeValue ?? "").trim());
    if (solid.length !== 1 || !isElement(solid[0]!) || !solid[0].childNodes.length) break;
    holder = solid[0];
    nodes = [...holder.childNodes];
  }
  const elements = new Map<number, Element>();
  const raw = serialize(nodes, elements, view.getComputedStyle(holder).whiteSpace.startsWith("pre"));
  const source = raw.trim();
  const words = source.replace(MARKER, "");
  if (!LETTER.test(words) || source.length > MAX_CHARS || nodes.some((n) => LOOKS_LIKE_MARKUP.test(n.textContent ?? ""))) return null;
  const at = raw.indexOf(source);
  return { parent: holder, nodes, source, elements, lead: raw.slice(0, at), tail: raw.slice(at + source.length) };
}

function collect(block: Element, view: Window, out: Unit[]): void {
  let run: Node[] = [];
  const end = () => {
    for (const nodes of splitParagraphs(run)) {
      const unit = nodes.length ? toUnit(block, nodes, view) : null;
      if (unit) out.push(unit);
    }
    run = [];
  };
  for (const n of block.childNodes) {
    if (isElement(n)) {
      if (SKIP.has(n.tagName) || n.namespaceURI !== "http://www.w3.org/1999/xhtml" || view.getComputedStyle(n).display === "none") {
        end();
        continue;
      }
      if (isBlock(n, view) || hasBlock(n, view)) {
        end();
        collect(n, view, out);
        continue;
      }
    } else if (n.nodeType !== 3) continue;
    run.push(n);
  }
  end();
}

/** True when a translation still has exactly the markers it was sent with. */
export function sameMarkers(source: string, translated: string): boolean {
  const of = (s: string) => (s.match(MARKER) ?? []).sort().join("");
  return of(source) === of(translated);
}

/** The translated nodes of a unit, or null unless every marker came back once and properly nested. */
export function rebuild(unit: Pick<Unit, "elements" | "lead" | "tail">, translated: string, doc: Document): Node[] | null {
  const root = doc.createDocumentFragment();
  const stack: { id: number; node: Node }[] = [{ id: 0, node: root }];
  const used = new Set<number>();
  const write = (text: string) => { if (text) stack.at(-1)!.node.appendChild(doc.createTextNode(text)); };
  let at = 0;
  write(unit.lead);
  for (const m of translated.matchAll(MARKER)) {
    write(translated.slice(at, m.index));
    at = m.index + m[0].length;
    const id = Number(m[2]);
    if (m[1]) {
      if (stack.length < 2 || stack.pop()!.id !== id) return null;
      continue;
    }
    const el = unit.elements.get(id);
    if (!el || used.has(id)) return null;
    used.add(id);
    const copy = el.cloneNode(Boolean(m[3]));
    // An element sent as empty has nothing to nest; one sent with words may come back empty, which would lose them.
    if (m[3] && LETTER.test(el.textContent ?? "")) return null;
    stack.at(-1)!.node.appendChild(copy);
    if (!m[3]) stack.push({ id, node: copy });
  }
  if (stack.length !== 1) return null;
  // Elements inside an element that travelled as one marker come with its copy.
  const missing = [...unit.elements].filter(([id]) => !used.has(id));
  if (missing.some(([, el]) => ![...used].some((id) => unit.elements.get(id)!.contains(el) && !LETTER.test(unit.elements.get(id)!.textContent ?? "")))) return null;
  write(translated.slice(at));
  write(unit.tail);
  return [...root.childNodes];
}

function swap(from: Node[], to: Node[]): void {
  const first = from[0];
  if (!first?.parentNode) return;
  for (const n of to) first.parentNode.insertBefore(n, first);
  for (const n of from) (n as ChildNode).remove();
}

export type FrameTranslator = { setShown: (shown: boolean) => void; retry: () => void; stop: () => void };

/** Starts translating `doc`. Pieces dim while they wait and come into focus as they arrive. */
export function translateFrame(doc: Document, want: WantPart, initiallyShown: boolean): FrameTranslator {
  const view = doc.defaultView;
  const none = { setShown: () => undefined, retry: () => undefined, stop: () => undefined };
  if (!view || !doc.body) return none;
  const found: Unit[] = [];
  collect(doc.body, view, found);
  // In mail written in another script, a line with none of it (a name, a code, an English footer) needs no translation.
  const words = found.map((u) => u.source).join(" ");
  const foreign = (words.match(FOREIGN_LETTER)?.length ?? 0) > (words.match(/\p{L}/gu)?.length ?? 0) * 0.2;
  const units: Shown[] = found.filter((u) => !foreign || u.source.search(FOREIGN_LETTER) >= 0)
    .map((unit) => ({ unit, translated: null, dim: null, stop: () => undefined }));
  const still = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  let shown = initiallyShown;

  const alone = (u: Unit) => u.nodes.length === u.parent.childNodes.length;
  const animate = (el: Element, frames: Keyframe[], options: KeyframeAnimationOptions) =>
    still || typeof el.animate !== "function" ? null : el.animate(frames, options);
  const reveal = (s: Shown) => {
    const { parent } = s.unit;
    animate(parent, [{ opacity: DIMMED, filter: "blur(3px)" }, { opacity: 1, filter: "blur(0)" }], REVEAL);
  };
  const undim = (s: Shown) => { s.dim?.cancel(); s.dim = null; };

  const ask = (s: Shown) => {
    let sync = true;
    let answered = false;
    s.stop = want(s.unit.source, (text) => {
      answered = true;
      const nodes = text === null ? null : rebuild(s.unit, text, doc);
      // Whether the unit fills its parent has to be read before the swap changes the count.
      const own = alone(s.unit);
      undim(s);
      if (!nodes) return;
      s.translated = nodes;
      if (!shown) return;
      swap(s.unit.nodes, nodes);
      if (!sync && own) reveal(s);
    });
    sync = false;
    if (!answered && shown && alone(s.unit)) {
      s.dim = animate(s.unit.parent, [{ opacity: 1 }, { opacity: DIMMED }], { duration: 260, easing: "ease-out", fill: "forwards" });
    }
  };
  units.forEach(ask);

  return {
    setShown(next) {
      if (next === shown) return;
      shown = next;
      for (const s of units) {
        if (!s.translated) { if (!next) undim(s); continue; }
        const own = (next ? s.unit.nodes : s.translated).length === s.unit.parent.childNodes.length;
        if (next) swap(s.unit.nodes, s.translated);
        else swap(s.translated, s.unit.nodes);
        if (own) reveal(s);
      }
    },
    retry() {
      for (const s of units) if (!s.translated) { s.stop(); ask(s); }
    },
    stop() {
      for (const s of units) {
        s.stop();
        undim(s);
        if (s.translated && shown) swap(s.translated, s.unit.nodes);
      }
    },
  };
}
