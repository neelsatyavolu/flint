import { blockText, textOf, type Block, type Frag, type Picture } from "./blocks";

export const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const LOOKS = ["pill", "dim", "bold", "italic", "strike", "code", "shift", "tone", "mark", "href"] as const;
type Set = Frag & { dim?: boolean };
const sameLook = (a: Set, b: Set): boolean => !a.br && !b.br && LOOKS.every((k) => (a[k] || undefined) === (b[k] || undefined));

/** Joins neighbours with one look, and trims the ends. */
function tidy(frags: Set[]): Set[] {
  const out: Set[] = [];
  for (const f of frags) {
    const last = out.at(-1);
    if (last && sameLook(last, f)) out[out.length - 1] = { ...last, text: last.text + f.text };
    else out.push(f);
  }
  return out.map((f, i) => {
    let text = f.text.replace(/ {2,}/g, " ");
    if (i === 0 || out[i - 1]!.br) text = text.trimStart();
    if (i === out.length - 1 || out[i + 1]!.br) text = text.trimEnd();
    return { ...f, text };
  }).filter((f) => f.br || f.text !== "");
}

/** Grey next to the ink most of the mail is set in: said more quietly. */
const isDim = (f: Frag, ink: number): boolean => !f.href && !f.pill && f.ink !== undefined && f.ink.c < 0.07 && f.ink.l >= 0.46 && f.ink.l <= 0.8 && f.ink.l - ink >= 0.1;
const words = (frags: Frag[]): Frag[] => frags.filter((f) => !f.br && f.text.trim() !== "");
const allDim = (frags: Frag[], ink: number): boolean => words(frags).every((f) => isDim(f, ink));

function inline(frags: Frag[], ink: number, plainBold = false): string {
  const quiet = allDim(frags, ink);
  return tidy(frags.map((f) => ({ ...f, dim: !quiet && isDim(f, ink) }))).map((f) => {
    if (f.br) return "<br>";
    let html = esc(f.text);
    if (f.code) html = `<code>${html}</code>`;
    if (f.shift) html = `<${f.shift}>${html}</${f.shift}>`;
    if (f.strike) html = `<s>${html}</s>`;
    if (f.italic) html = `<em>${html}</em>`;
    if (f.bold && !plainBold) html = `<strong>${html}</strong>`;
    if (f.mark) html = `<mark>${html}</mark>`;
    if (f.pill) html = `<span class="fl-pill">${html}</span>`;
    if (f.dim) html = `<span class="fl-dim">${html}</span>`;
    if (f.tone && !f.href) html = `<span class="fl-${f.tone}">${html}</span>`;
    return f.href ? `<a href="${esc(f.href)}">${html}</a>` : html;
  }).join("");
}

export const AMOUNT = /^[-+−(]?\s*(?:[$€£¥₹]|[A-Z]{2,3}\s?[$]?)?\s*\d[\d.,\s]*(?:%|[A-Z]{3}|[$€£¥₹])?\)?$/;
const RTL = /[\u0590-\u08ff]/;
const SMALL_TEXT = 12.5;

function image(b: { image: Picture }, thumb = false): string {
  const { src, alt, width, href } = b.image;
  const img = `<img src="${esc(src)}" alt="${esc(alt)}"${width && width < 480 ? ` width="${width}"` : ""}${thumb ? ' class="fl-thumb"' : ""}>`;
  return href ? `<a href="${esc(href)}">${img}</a>` : img;
}

const cell = (blocks: Block[], ink: number): string => blocks.map((b) => (b.kind === "text" ? (blocks.length > 1 && b.size <= SMALL_TEXT ? `<span class="fl-small">${inline(b.frags, ink)}</span>` : inline(b.frags, ink)) : b.kind === "image" ? image(b, true) : "")).join("<br>");

function table(b: Extract<Block, { kind: "table" }>, ink: number): string {
  const body = b.head ? b.rows.slice(1) : b.rows;
  const columns = Math.max(...b.rows.map((r) => r.length));
  const text = (r: Block[][], i: number) => (r[i] ?? []).map(blockText).join(" ").trim();
  const amounts = Array.from({ length: columns }, (_, i) => i > 0 && body.some((r) => text(r, i)) && body.every((r) => text(r, i) === "" || AMOUNT.test(text(r, i))));
  // "Date | March 19": names on the left, answers on the right.
  const facts = columns === 2 && !b.head && !amounts[1] && body.length > 1 && body.every((r) => text(r, 0).length <= 32);
  const row = (r: Block[][], tag: "td" | "th") => `<tr>${Array.from({ length: columns }, (_, i) => `<${tag}${amounts[i] ? ' class="fl-num"' : ""}>${cell(r[i] ?? [], ink)}</${tag}>`).join("")}</tr>`;
  return `<div class="fl-scroll"><table class="${facts ? "fl-facts" : "fl-data"}">${b.head ? `<thead>${row(b.rows[0]!, "th")}</thead>` : ""}<tbody>${body.map((r) => row(r, "td")).join("")}</tbody></table></div>`;
}

/** The size and ink most of the mail is set in, which headings, labels and grey text are measured against. */
function bodyLook(blocks: Block[]): { base: number; ink: number } {
  const sizes = new Map<number, number>();
  const inks = new Map<number, number>();
  const more = (map: Map<number, number>, key: number, n: number) => map.set(key, (map.get(key) ?? 0) + n);
  const add = (list: Block[]) => list.forEach((b) => {
    if (b.kind === "text") {
      if (!b.heading) more(sizes, b.size, textOf(b.frags).length);
      for (const f of b.frags) if (!f.href) more(inks, Math.round((f.ink?.l ?? 0) * 20) / 20, f.text.length);
    } else if (b.kind === "quote" || b.kind === "box" || b.kind === "media") add(b.blocks);
    else if (b.kind === "list") b.items.forEach(add);
    else if (b.kind === "marks") b.items.forEach((m) => add(m.blocks));
  });
  add(blocks);
  const top = (list: [number, number][]) => list.reduce((best, c) => (c[1] > best[1] ? c : best), [0, 0] as [number, number]);
  const all = [...sizes];
  const most = top(all);
  // A short notice can hold more small print, or a longer title, than text.
  const usual = most[1] > all.reduce((n, c) => n + c[1], 0) * 0.7 ? most : top(all.filter(([size]) => size >= 13.5 && size <= 17));
  // The darkest ink with a fair share: short mail can hold more grey text than black.
  const inked = [...inks].reduce((n, c) => n + c[1], 0);
  return { base: usual[0] || 15, ink: Math.min(...[...inks].filter(([, n]) => n >= inked * 0.12).map(([l]) => l), 1) };
}

const LABEL_TEXT = 48;
/** A short quiet line over a title ("eye") or over what it names ("label"). */
function labelOf(b: Extract<Block, { kind: "text" }>, next: Block | undefined, state: { base: number; ink: number }): "eye" | "label" | null {
  const text = textOf(b.frags);
  const said = words(b.frags);
  if (!next || next.kind === "rule" || next.kind === "buttons" || b.heading || b.size > state.base || text.length > LABEL_TEXT || /[.!?,]$|\n/.test(text) || said.some((f) => f.href || f.pill)) return null;
  const styled = said.every((f) => f.bold || f.caps) || !/\p{Ll}/u.test(text);
  const tinted = said.every((f) => f.hue) || allDim(b.frags, state.ink);
  if (next.kind === "text" && headingOf(next, state.base)) return styled || tinted || b.size < state.base ? "eye" : null;
  return styled && (tinted || b.size < state.base) && /\p{L}/u.test(text) ? "label" : null;
}

/** A bold line over the text it introduces, which it stays close to. */
function isLead(b: Extract<Block, { kind: "text" }>, next: Block | undefined): boolean {
  const text = textOf(b.frags);
  return b.gap && next?.kind === "text" && next.gap && text.length <= 80 && !text.includes("\n") && words(b.frags).every((f) => f.bold && !f.href) && !words(next.frags).every((f) => f.bold);
}

/** The sender's icon and name, above the mail. */
export function renderBrand(b: Extract<Block, { kind: "text" }>, icon: Picture | null): string {
  return `<div class="fl-brand">${icon ? `<img src="${esc(icon.src)}" alt="">` : ""}${inline(b.frags, 1, true)}</div>`;
}

function headingOf(b: Extract<Block, { kind: "text" }>, base: number): 0 | 2 | 3 {
  if (b.heading) return b.heading;
  const text = textOf(b.frags);
  if (text.length > 140 || text.split("\n").length > 3) return 0;
  if (b.size >= 18 && b.size >= base * 1.3) return 2;
  return b.size >= 15 && b.size >= base * 1.1 && b.frags.every((f) => f.br || f.bold || !f.text.trim()) ? 3 : 0;
}

export function renderBlocks(blocks: Block[], state = { ...bodyLook(blocks), primary: false }): string {
  const out: string[] = [];
  /** Lines of the paragraph being built: lines the sender did not space apart stay together. */
  let lines: string[] = [];
  let small = false;
  let quiet = false;
  const close = () => {
    if (lines.length) out.push(`<p${small ? ' class="fl-small"' : quiet ? ' class="fl-soft"' : ""}>${lines.join("<br>")}</p>`);
    lines = [];
  };
  for (const [i, b] of blocks.entries()) {
    if (b.kind === "text") {
      const over = labelOf(b, blocks[i + 1], state);
      if (over) {
        close();
        out.push(`<p class="fl-${over}">${inline(b.frags, 1, true)}</p>`);
        continue;
      }
      const level = headingOf(b, state.base);
      const tiny = b.size <= SMALL_TEXT && b.size < state.base;
      const soft = !tiny && allDim(b.frags, state.ink);
      if (!level && isLead(b, blocks[i + 1])) {
        close();
        out.push(`<p class="fl-lead${soft ? " fl-soft" : ""}">${inline(b.frags, state.ink)}</p>`);
        continue;
      }
      if (level || b.gap || tiny !== small || soft !== quiet) close();
      if (level) out.push(`<h${level}>${inline(b.frags, 1, true)}</h${level}>`);
      else {
        small = tiny;
        quiet = soft;
        lines.push(inline(b.frags, state.ink));
      }
      continue;
    }
    close();
    switch (b.kind) {
      case "image": out.push(`<figure>${image(b)}</figure>`); break;
      case "buttons": {
        const items = b.items.map((i) => {
          const primary = i.filled && !state.primary;
          if (primary) state.primary = true;
          return `<a class="fl-btn${primary ? " fl-primary" : ""}" href="${esc(i.href)}">${esc(i.label)}</a>`;
        });
        out.push(`<div class="fl-btns">${items.join("")}</div>`);
        break;
      }
      case "list": {
        const tag = b.ordered ? "ol" : "ul";
        out.push(`<${tag}${b.ordered && b.start !== 1 ? ` start="${b.start}"` : ""}>${b.items.map((i) => `<li>${renderBlocks(i, state)}</li>`).join("")}</${tag}>`);
        break;
      }
      case "quote": out.push(`<blockquote>${renderBlocks(b.blocks, state)}</blockquote>`); break;
      case "pre": out.push(`<pre>${esc(b.text)}</pre>`); break;
      case "rule": if (out.length && out.at(-1) !== "<hr>" && blocks[i - 1]?.kind !== "table" && blocks[i + 1]?.kind !== "table") out.push("<hr>"); break;
      case "box": out.push(`<div class="fl-well">${renderBlocks(b.blocks, state)}</div>`); break;
      case "media": out.push(`<div class="fl-media">${image(b, true)}<div>${renderBlocks(b.blocks, state)}</div></div>`); break;
      case "marks": out.push(`<ul class="fl-marks">${b.items.map((m) => `<li>${"src" in m.mark ? image({ image: m.mark }) : `<span${m.mark.tone ? ` class="fl-${m.mark.tone}"` : ""}>${esc(m.mark.text)}</span>`}<div>${renderBlocks(m.blocks, state)}</div></li>`).join("")}</ul>`); break;
      case "table": out.push(table(b, state.ink)); break;
    }
  }
  close();
  if (out.at(-1) === "<hr>") out.pop();
  const html = out.join("");
  return RTL.test(html) ? html.replace(/<(p|h2|h3|li|td|th|blockquote)(?=[ >])/g, '<$1 dir="auto"') : html;
}
