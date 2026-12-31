import { firstColor, toOklch } from "../mailDark/color";
import { parseDecls } from "../mailDark/css";

export type StyleMap = Record<string, string>;

const WANTED = /^(display|visibility|opacity|max-height|mso-hide|font|font-size|font-weight|font-style|text-decoration|text-decoration-line|background|background-color|border|border-top|border-bottom|border-radius|padding|padding-top|padding-right|padding-bottom|padding-left|margin|margin-top|margin-right|margin-bottom|margin-left|width|height|color|white-space|text-transform)$/;
/** The reader column is about this wide, so phone-only rules do not apply and desktop ones do. */
const FRAME_WIDTH = 640;
const MAX_RULES = 800;

/** Rules that apply at reader width, in order. Media blocks for phones, print and dark mode are left out. */
function rulesOf(css: string): { selector: string; body: string }[] {
  const text = css.replace(/\/\*[\s\S]*?\*\/|<!--|-->/g, "");
  const out: { selector: string; body: string }[] = [];
  const read = (from: number, to: number): void => {
    let at = from;
    while (at < to && out.length < MAX_RULES) {
      const open = text.indexOf("{", at);
      if (open === -1 || open >= to) return;
      let depth = 1;
      let end = open + 1;
      for (; end < to && depth > 0; end++) {
        if (text[end] === "{") depth++;
        else if (text[end] === "}") depth--;
      }
      const head = text.slice(at, open).split(";").pop()!.trim();
      if (head.startsWith("@")) {
        const min = /min-width:\s*(\d+)/i.exec(head);
        if (/^@media/i.test(head) && !/max-width|max-device-width|print|prefers-color-scheme/i.test(head) && (!min || Number(min[1]) <= FRAME_WIDTH)) read(open + 1, end - 1);
      } else {
        out.push({ selector: head, body: text.slice(open + 1, end - 1) });
      }
      at = end;
    }
  };
  read(0, text.length);
  return out;
}

/** The declarations clean view cares about for every element, from the mail's own style blocks and inline styles. */
export function resolveStyles(doc: Document): (el: Element) => StyleMap {
  const sheet = new Map<Element, StyleMap>();
  const important = new Map<Element, StyleMap>();
  for (const style of Array.from(doc.querySelectorAll("style"))) {
    for (const { selector, body } of rulesOf(style.textContent ?? "")) {
      const decls = parseDecls(body).filter((d) => WANTED.test(d.prop));
      if (decls.length === 0) continue;
      for (const part of selector.split(",")) {
        const sel = part.replace(/:link\b/g, "").trim();
        if (!sel || sel.includes(":")) continue;
        let hits: Element[];
        try {
          hits = Array.from(doc.querySelectorAll(sel));
        } catch {
          continue; // a selector only some mail client understands
        }
        for (const el of hits) {
          for (const d of decls) {
            const target = /!important/i.test(d.value) ? important : sheet;
            const value = d.value.replace(/\s*!important/i, "");
            target.set(el, { ...target.get(el), [d.prop]: value });
          }
        }
      }
    }
  }
  const memo = new Map<Element, StyleMap>();
  return (el) => {
    const known = memo.get(el);
    if (known) return known;
    const own: StyleMap = {};
    for (const d of parseDecls(el.getAttribute("style") ?? "")) if (WANTED.test(d.prop)) own[d.prop] = d.value.replace(/\s*!important/i, "");
    const merged = { ...sheet.get(el), ...own, ...important.get(el) };
    memo.set(el, merged);
    return merged;
  };
}

const zero = (v: string | undefined) => v !== undefined && /^0(px|pt|em|%)?$/.test(v.trim());

/** Not shown by the sender at all: preheaders, phone-only copies. */
export function isHidden(el: Element, s: StyleMap): boolean {
  if (el.hasAttribute("hidden")) return true;
  return s["display"] === "none" || s["visibility"] === "hidden" || zero(s["opacity"]) || zero(s["max-height"]) || (s["mso-hide"] === "all" && zero(s["font-size"]));
}

const KEYWORDS: Record<string, number> = { "xx-small": 9, "x-small": 10, small: 13, medium: 16, large: 18, "x-large": 24, "xx-large": 32 };

export function fontSize(s: StyleMap, inherited: number): number {
  const value = s["font-size"] ?? /(?:^|\s)([\d.]+(?:px|pt|em|rem|%))/.exec(s["font"] ?? "")?.[1];
  if (!value) return inherited;
  const n = Number.parseFloat(value);
  if (Number.isNaN(n)) return KEYWORDS[value.trim()] ?? inherited;
  if (/pt\b/.test(value)) return n * 1.333;
  if (/rem\b/.test(value)) return n * 16;
  if (/em\b/.test(value)) return n * inherited;
  if (/%/.test(value)) return (n / 100) * inherited;
  return n;
}

export function isBold(s: StyleMap, inherited: boolean): boolean {
  const w = s["font-weight"] ?? /(?:^|\s)(bold|[1-9]00)(?=\s)/.exec(s["font"] ?? "")?.[1];
  return w === undefined ? inherited : /bold/.test(w) || Number(w) >= 600;
}

/** A painted fill that is not just the page's own white. */
export function hasFill(el: Element, s: StyleMap): boolean {
  const c = firstColor(s["background-color"] ?? s["background"] ?? el.getAttribute("bgcolor") ?? "");
  return c !== null && c.a >= 0.5 && toOklch(c).l < 0.97;
}

/** A line the sender drew, given a border's value. */
export const isLine = (border: string | undefined): boolean => border !== undefined && /(^|\s)([1-9][\d.]*px|thin|medium)\b/.test(border) && !/\b(none|hidden|transparent)\b/.test(border);

const px = (v: string | undefined): number => (v === undefined ? 0 : Number.parseFloat(v) || 0);

/** Room the sender left above or below an element, which separates paragraphs. Null when nothing says. */
export function verticalSpace(s: StyleMap): number | null {
  const parts = ["margin", "padding"].flatMap((p) => {
    const box = s[p]?.trim().split(/\s+/);
    return [...(box ? [px(box[0]), px(box[2] ?? box[0])] : []), ...[`${p}-top`, `${p}-bottom`].flatMap((k) => (s[k] === undefined ? [] : [px(s[k])]))];
  });
  return parts.length ? Math.max(...parts) : null;
}

/** Room beside an inline element. A mark set apart from its words only by padding needs a space once the padding goes. */
export function sideSpace(s: StyleMap): { left: number; right: number } {
  const side = (name: "left" | "right") => Math.max(...["margin", "padding"].map((p) => {
    const box = s[p]?.trim().split(/\s+/);
    return px(s[`${p}-${name}`] ?? (box ? (name === "left" ? box[3] ?? box[1] ?? box[0] : box[1] ?? box[0]) : undefined));
  }));
  return { left: side("left"), right: side("right") };
}
