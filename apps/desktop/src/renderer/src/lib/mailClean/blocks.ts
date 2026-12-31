import { firstColor, toOklch } from "../mailDark/color";
import { fontSize, hasFill, isBold, isHidden, isLine, sideSpace, verticalSpace, type StyleMap } from "./styles";

/** One stretch of text with one look, a line break, or a picture small enough to sit in a line. */
export type Frag = { text: string; bold?: boolean; italic?: boolean; strike?: boolean; code?: boolean; shift?: "sup" | "sub"; tone?: Tone; mark?: boolean; href?: string; size: number; br?: boolean; /** A word in a filled capsule: a status. */ pill?: boolean; /** The sender's text color: lightness and strength. */ ink?: { l: number; c: number }; /** Its color, for a mark at the start of a line. */ hue?: Tone; /** Set in capitals by the sender's styles. */ caps?: boolean };
export type Tone = "red" | "amber" | "green" | "blue";
export type Picture = { src: string; alt: string; width: number | null; height: number | null; href?: string };

export type Block =
  | { kind: "text"; frags: Frag[]; size: number; heading: 0 | 2 | 3; /** Starts a new paragraph rather than a new line. */ gap: boolean }
  | { kind: "image"; image: Picture }
  | { kind: "buttons"; items: { label: string; href: string; filled: boolean }[] }
  | { kind: "list"; ordered: boolean; start: number; items: Block[][] }
  | { kind: "quote"; blocks: Block[] }
  | { kind: "pre"; text: string }
  /** A logo or thumbnail with the words beside it. */
  | { kind: "media"; image: Picture; blocks: Block[] }
  /** Lines that each start with a tick, a dot or a small icon. */
  | { kind: "marks"; items: { mark: { text: string; tone?: Tone } | Picture; blocks: Block[] }[] }
  /** Set apart by the sender with a tint or a border. */
  | { kind: "box"; blocks: Block[] }
  | { kind: "rule" }
  | { kind: "table"; head: boolean; rows: Block[][][] };

type Look = Omit<Frag, "text" | "br"> & { pre?: boolean };
/** A tinted or bordered cell beside others is only part of a row. */
const bare = (cell: Block[]): Block[] => cell.flatMap((b) => (b.kind === "box" ? b.blocks : b.kind === "rule" ? [] : [b]));
export const markOf = (frags: Frag[]): { text: string; tone?: Tone } => {
  const tone = frags.find((f) => f.hue)?.hue;
  return { text: textOf(frags), ...(tone ? { tone } : {}) };
};
export type WalkResult = { blocks: Block[]; /** Links that went with a dropped logo. */ droppedLinks: string[]; /** The small icon before the first words: the sender's own mark. */ icon: Picture | null };

const BLOCKS = new Set(["ADDRESS", "ARTICLE", "ASIDE", "BODY", "CAPTION", "CENTER", "DD", "DETAILS", "DIV", "DL", "DT", "FIGCAPTION", "FIGURE", "FOOTER", "HEADER", "MAIN", "NAV", "P", "SECTION", "SUMMARY", "TBODY", "TD", "TFOOT", "TH", "THEAD", "TR"]);
const SKIPPED = new Set(["STYLE", "SCRIPT", "HEAD", "TITLE", "META", "LINK", "TEMPLATE", "MAP"]);
/** What `<font size>` means in pixels. */
const FONT_SIZES: Record<string, number> = { "1": 10, "2": 13, "3": 16, "4": 18, "5": 24, "6": 32, "7": 48 };
const MAX_DEPTH = 300;
const ICON_PX = 48;
/** Beside text: up to here a picture marks its line, and up to the next it is a logo or a thumbnail. */
const MARK_PX = 28;
const MEDIA_PX = 140;
const PILL_TEXT = 28;
/** What stands at the start of a line instead of a bullet. */
export const GLYPH = /^[✓✔☑✅✗✘❌○◯●•▪◦★☆⚠️→›]+$/u;
/** Pictures that are scanned, never dropped as decoration. */
const CODE = /\b(qr|bar ?code|ticket|pass)\b/i;
const DECOR = /\b(icon|logo|image|img|spacer|divider|arrow|bullet|border|shadow)\b/i;
const CELL_TEXT = 160;
const BUTTON_TEXT = 48;
/** Filler after a preheader. Without a space in it, it only keeps an address from becoming a link and stands for nothing. */
const PADDING_RUN = /(?:[\s\u00a0]*[\u200b\u200c\u034f\u00ad\ufeff\u2007]){3,}[\s\u00a0]*/g;

export class TooDeep extends Error {}

export const visibleText = (raw: string): string => raw.replace(PADDING_RUN, (run) => (/[ \t\r\n\u00a0]/.test(run) ? " " : "")).replace(/[\u200b\ufeff\u034f\u00ad]/g, "");
export const textOf = (frags: Frag[]): string => frags.map((f) => (f.br ? "\n" : f.text)).join("").replace(/[ \u00a0]+/g, " ").trim();
export const blockText = (b: Block): string => {
  switch (b.kind) {
    case "text": return textOf(b.frags);
    case "buttons": return b.items.map((i) => i.label).join(" ");
    case "list": return b.items.flat().map(blockText).join(" ");
    case "quote": return b.blocks.map(blockText).join(" ");
    case "pre": return b.text;
    case "media": case "box": return b.blocks.map(blockText).join(" ");
    case "marks": return b.items.flatMap((i) => i.blocks).map(blockText).join(" ");
    case "table": return b.rows.flat(2).map(blockText).join(" ");
    default: return "";
  }
};

export const safeHref = (href: string | null): string | undefined => (href && /^(https?:|mailto:|tel:)/i.test(href.trim()) ? href.trim() : undefined);

const hostOf = (href: string): string => {
  try {
    return new URL(href).hostname.replace(/^www\./, "") || href;
  } catch {
    return href;
  }
};

export function toneOf(value: string | undefined, strength = 0.13): Tone | undefined {
  const c = value ? firstColor(value) : null;
  if (!c) return undefined;
  const o = toOklch(c);
  if (o.c < strength || o.l < 0.35) return undefined;
  if (o.h < 45 || o.h > 340) return "red";
  if (o.h < 110) return "amber";
  return o.h < 175 ? "green" : o.h < 290 ? "blue" : undefined;
}

const dimension = (el: Element, s: StyleMap, name: "width" | "height"): number | null => {
  for (const v of [el.getAttribute(name), s[name]]) {
    const m = /^\s*([\d.]+)(px)?\s*$/.exec(v ?? "");
    if (m) return Number(m[1]);
  }
  return null;
};

/**
 * Reads a mail body as a list of content blocks: what is said, in order, without how it was painted. `simple` is mail
 * without a designed layout (a person typing), where a text color carries meaning ("answers in red") and is kept.
 */
export function readBlocks(root: Element, styleOf: (el: Element) => StyleMap, simple: boolean): WalkResult {
  const droppedLinks: string[] = [];
  let seenText = false;
  let icon: Picture | null = null;

  /** A cell that holds one small picture and nothing else. */
  const pictureCell = (cell: Element): Picture | null => {
    const img = cell.querySelector("img");
    if (!img || cell.querySelectorAll("img").length > 1 || visibleText(cell.textContent ?? "").trim() || isHidden(cell, styleOf(cell))) return null;
    const s = styleOf(img);
    const src = (img.getAttribute("src") ?? "").trim();
    const alt = visibleText(img.getAttribute("alt") ?? "").replace(/\s+/g, " ").trim();
    const [width, height] = [dimension(img, s, "width"), dimension(img, s, "height")];
    const size = width ?? height;
    if (!src || size === null || size < 10 || size > MEDIA_PX || /\blogo\b/i.test(alt) && !seenText || CODE.test(`${alt} ${src.slice(0, 300)}`)) return null;
    const href = safeHref(img.closest("a")?.getAttribute("href") ?? null);
    return { src, alt, width: size, height, ...(href ? { href } : {}) };
  };

  /** What stands in an element the sender tinted or drew a border around, and the lines above and below it. */
  const framed = (el: Element, s: StyleMap, inner: Block[]): Block[] => {
    if (simple || inner.length === 0) return inner;
    if (inner.some((b) => blockText(b) !== "" && b.kind !== "buttons") && (hasFill(el, s) ? fillOf(el, s) !== fillAround(el) : isLine(s["border"]))) return [{ kind: "box", blocks: inner }];
    return [...(isLine(s["border-top"]) ? [{ kind: "rule" } as const] : []), ...inner, ...(isLine(s["border-bottom"]) ? [{ kind: "rule" } as const] : [])];
  };
  const fillOf = (el: Element, s: StyleMap): string => (s["background-color"] ?? s["background"] ?? el.getAttribute("bgcolor") ?? "").trim().toLowerCase();
  const fillAround = (el: Element): string => {
    for (let up = el.parentElement; up; up = up.parentElement) {
      const fill = fillOf(up, styleOf(up));
      if (fill) return fill;
    }
    return "";
  };

  const readInto = (parent: Element, look: Look, depth: number): Block[] => {
    const blocks: Block[] = [];
    let run: Frag[] = [];
    let gap = true;

    const flush = (heading: 0 | 2 | 3 = 0) => {
      const lines = run;
      run = [];
      // Two breaks in a row end a paragraph.
      const parts: Frag[][] = [[]];
      let breaks = 0;
      for (const f of lines) {
        if (f.br) breaks++;
        else if (f.text.trim() !== "" || breaks === 0) {
          if (breaks > 1) parts.push([]);
          else if (breaks === 1 && parts.at(-1)!.length) parts.at(-1)!.push({ text: "", br: true, size: f.size });
          breaks = 0;
          parts.at(-1)!.push(f);
        }
      }
      const filled = parts.filter((p) => textOf(p) !== "");
      if (filled.length === 0) {
        if (lines.length) gap = true; // an empty line
        return;
      }
      for (const frags of filled) {
        const chars = new Map<number, number>();
        for (const f of frags) chars.set(f.size, (chars.get(f.size) ?? 0) + f.text.length);
        const size = [...chars].reduce((best, c) => (c[1] > best[1] ? c : best))[0];
        blocks.push({ kind: "text", frags, size, heading, gap });
        gap = true;
      }
      gap = breaks > 1;
      seenText = true;
    };
    const push = (b: Block) => {
      flush();
      blocks.push(b);
      gap = true;
    };
    const addButton = (item: { label: string; href: string; filled: boolean }) => {
      flush();
      const last = blocks.at(-1);
      if (last?.kind === "buttons") blocks[blocks.length - 1] = { ...last, items: [...last.items, item] };
      else blocks.push({ kind: "buttons", items: [item] });
      gap = true;
    };

    const readImage = (el: Element, s: StyleMap, at: Look) => {
      const src = (el.getAttribute("src") ?? "").trim();
      const alt = visibleText(el.getAttribute("alt") ?? "").replace(/\s+/g, " ").trim();
      const width = dimension(el, s, "width");
      const height = dimension(el, s, "height");
      if (!src || (width !== null && width <= 2) || (height !== null && height <= 2)) return;
      const label = (text: string) => run.push({ ...at, text });
      // Emoji and other symbols sent as pictures.
      if (alt && alt.length <= 8 && !/[\w]/.test(alt)) return void label(alt);
      const small = width !== null ? width <= ICON_PX : height !== null && height <= ICON_PX && !/logo/i.test(alt);
      const banner = (height ?? 0) <= 120 && (width ?? 0) <= 320;
      const logo = !CODE.test(`${alt} ${src.slice(0, 300)}`) && ((banner && /\blogo\b/i.test(`${alt} ${el.className} ${src.slice(0, 300)}`)) || (!seenText && height !== null && height <= 64 && (width ?? 0) <= 280));
      if (small || logo) {
        if (!seenText && !icon && !simple && small && (width ?? height ?? 0) >= 14) icon = { src, alt, width, height };
        // An icon that says something the words beside it do not, like "Delayed".
        if (!at.href && !logo && /[\p{L}\p{N}]{3}/u.test(alt) && !DECOR.test(alt) && !visibleText(el.parentElement?.textContent ?? "").toLowerCase().includes(alt.toLowerCase())) return void label(`${alt} `);
        const link = el.closest("a");
        if (!at.href || visibleText(link?.textContent ?? "").trim()) return;
        if (logo) droppedLinks.push(at.href);
        else label(alt || hostOf(at.href));
        return;
      }
      push({ kind: "image", image: { src, alt, width, height, ...(at.href ? { href: at.href } : {}) } });
    };

    const addMark = (item: Extract<Block, { kind: "marks" }>["items"][number]) => {
      flush();
      const last = blocks.at(-1);
      if (last?.kind === "marks") blocks[blocks.length - 1] = { ...last, items: [...last.items, item] };
      else blocks.push({ kind: "marks", items: [item] });
      gap = true;
    };
    /** Keeps the space a sender made with padding beside inline words. */
    const spaced = (s: StyleMap, at: Look, read: () => void) => {
      const room = sideSpace(s);
      if (room.left >= 3 && run.length) run.push({ size: at.size, text: " " });
      read();
      if (room.right >= 3 && run.length) run.push({ size: at.size, text: " " });
    };

    /** A link drawn as a button: filled or outlined itself, or alone in a filled cell. */
    const buttonLook = (a: Element, s: StyleMap, label: string): "filled" | "outline" | null => {
      if (!label || label.length > BUTTON_TEXT || a.querySelector("img")) return null;
      if (hasFill(a, s)) return (verticalSpace(s) ?? 0) > 2 || s["display"] === "inline-block" || s["display"] === "block" ? "filled" : null;
      if (s["border"] && !/^(0|none)/.test(s["border"]) && (verticalSpace(s) ?? 0) > 2) return "outline";
      for (let up = a.parentElement, i = 0; up && up !== root && i < 4; up = up.parentElement, i++) {
        if (visibleText(up.textContent ?? "").replace(/\s+/g, " ").trim() !== label) return null;
        if (up.tagName !== "BODY" && hasFill(up, styleOf(up))) return "filled";
      }
      return Array.from(a.children).some((c) => hasFill(c, styleOf(c))) ? "filled" : null;
    };

    const readTable = (table: Element, at: Look, d: number) => {
      const rows = Array.from(table.querySelectorAll("tr")).filter((tr) => tr.closest("table") === table && !isHidden(tr, styleOf(tr)));
      type Row = { cells: Block[][]; head: boolean };
      let group: Row[] = [];
      const end = () => {
        const width = group[0]?.cells.length ?? 0;
        const used = Array.from({ length: width }, (_, i) => i).filter((i) => group.some((r) => r.cells[i]!.length > 0));
        const kept = group.map((r) => ({ ...r, cells: used.map((i) => r.cells[i]!) }));
        group = [];
        if (used.length < 2) kept.forEach((r) => r.cells.flat().forEach(append));
        else push({ kind: "table", head: kept[0]!.head && kept.length > 1, rows: kept.map((r) => r.cells) });
      };
      const append = (b: Block) => {
        flush();
        blocks.push(b);
        gap = true;
      };
      const plain = (cell: Block[]) => cell.length <= 3 && cell.every((b) => b.kind === "text" || (b.kind === "image" && (b.image.width ?? 999) <= 140)) && cell.reduce((n, b) => n + blockText(b).length, 0) <= CELL_TEXT;
      for (const tr of rows) {
        const own = Array.from(tr.children).filter((c) => c.tagName === "TD" || c.tagName === "TH");
        const lead = simple || !own[0] ? null : pictureCell(own[0]);
        const rowLook = lookOf(tr, styleOf(tr), at);
        const cells: Block[][] = own.flatMap((c) => {
          const s = styleOf(c);
          const span = Math.min(12, Math.max(1, Number(c.getAttribute("colspan")) || 1));
          const read = isHidden(c, s) ? [] : readInto(c, lookOf(c, s, rowLook), d + 1);
          return [own.length > 1 ? bare(read) : read, ...Array.from({ length: span - 1 }, (): Block[] => [])];
        });
        const filled = cells.filter((c) => c.length > 0);
        // A picture and the words beside it stay side by side.
        const beside = lead ? cells.slice(1).filter((c) => c.length > 0) : [];
        if (lead && beside.length === 1 && blockText({ kind: "box", blocks: beside[0]! })) {
          end();
          if ((lead.width ?? 0) <= MARK_PX) addMark({ mark: lead, blocks: beside[0]! });
          else append({ kind: "media", image: lead, blocks: beside[0]! });
          continue;
        }
        const glyph = filled.length === 2 && filled[0]!.length === 1 ? filled[0]![0]! : null;
        if (!simple && glyph?.kind === "text" && GLYPH.test(textOf(glyph.frags))) {
          end();
          addMark({ mark: markOf(glyph.frags), blocks: filled[1]! });
          continue;
        }
        const inTable = filled.length > 1 && filled.every(plain) && !filled.every((c) => c.every((b) => b.kind === "text" && b.frags.every((f) => f.href || !f.text.trim())));
        if (!inTable) {
          end();
          // A row of links (a menu) stays one line; anything else reads top to bottom.
          if (filled.length > 1 && filled.every(plain) && filled.every((c) => c.every((b) => b.kind === "text"))) {
            filled.forEach((c, i) => {
              if (i) run.push({ size: at.size, text: " · " });
              c.forEach((b) => b.kind === "text" && run.push(...b.frags));
            });
            flush();
          } else if (filled.length === 1) {
            const cell = own.find((c) => !isHidden(c, styleOf(c)) && visibleText(c.textContent ?? "").trim() !== "") ?? own[0]!;
            framed(cell, styleOf(cell), filled[0]!).forEach(append);
          } else filled.flat().forEach(append);
          continue;
        }
        if (group.length && group[0]!.cells.length !== cells.length) end();
        group.push({ cells, head: own.every((c) => c.tagName === "TH") || (own.some((c) => c.tagName === "TH") && own.length > 2) });
      }
      end();
    };

    const visit = (node: Node, at: Look, d: number): void => {
      if (d > MAX_DEPTH) throw new TooDeep();
      if (node.nodeType === Node.TEXT_NODE) {
        if (at.size <= 1) return;
        const raw = visibleText(node.nodeValue ?? "");
        const { pre, ...frag } = at;
        if (pre) raw.split("\n").forEach((line, i) => { if (i) run.push({ text: "", br: true, size: at.size }); if (line) run.push({ ...frag, text: line }); });
        else if (raw.trim() || (raw && run.length)) run.push({ ...frag, text: raw.replace(/[\s\u00a0]+/g, " ") });
        else if (/\u00a0/.test(raw)) run.push({ ...frag, text: " " });
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const el = node as Element;
      const tag = el.tagName;
      if (SKIPPED.has(tag)) return;
      const s = styleOf(el);
      if (isHidden(el, s)) return;
      const next = lookOf(el, s, at);
      const each = (l: Look) => { for (const c of Array.from(el.childNodes)) visit(c, l, d + 1); };
      switch (tag) {
        case "BR": run.push({ text: "", br: true, size: at.size }); return;
        case "IMG": readImage(el, s, at); return;
        case "HR": push({ kind: "rule" }); return;
        case "TABLE": {
          flush();
          gap = true;
          const from = blocks.length;
          readTable(el, next, d);
          flush();
          blocks.push(...framed(el, s, blocks.splice(from)));
          gap = true;
          return;
        }
        case "PRE": if (el.textContent?.trim()) push({ kind: "pre", text: visibleText(el.textContent) }); return;
        case "BLOCKQUOTE": { const inner = readInto(el, next, d + 1); if (inner.length) push({ kind: "quote", blocks: inner }); return; }
        case "UL": case "OL": {
          flush();
          const items = Array.from(el.children).filter((c) => !isHidden(c, styleOf(c))).map((li) => readInto(li, lookOf(li, styleOf(li), next), d + 1)).filter((b) => b.length > 0);
          if (items.length) push({ kind: "list", ordered: tag === "OL", start: Number(el.getAttribute("start")) || 1, items });
          return;
        }
        case "H1": case "H2": case "H3": case "H4": case "H5": case "H6":
          flush();
          gap = true;
          each({ ...next, bold: false });
          flush(tag === "H1" || tag === "H2" ? 2 : 3);
          gap = true;
          return;
        case "A": {
          const href = safeHref(el.getAttribute("href"));
          if (!href) return each(next);
          const label = visibleText(el.textContent ?? "").replace(/\s+/g, " ").trim();
          const look = buttonLook(el, s, label);
          if (look) return addButton({ label, href, filled: look === "filled" });
          if (s["display"] === "block") { flush(); each({ ...next, href }); return flush(); }
          return spaced(s, at, () => each({ ...next, href }));
        }
      }
      const block = BLOCKS.has(tag) || s["display"] === "block" || s["display"] === "table";
      if (!block) {
        const pill = !simple && hasFill(el, s) && (visibleText(el.textContent ?? "").trim().length || 99) <= PILL_TEXT;
        return spaced(s, at, () => each(pill ? { ...next, pill, bold: false } : next));
      }
      flush();
      const space = verticalSpace(s);
      const apart = tag === "P" ? space === null || space > 2 : tag === "TD" || (space ?? 0) > 2;
      if (apart) gap = true;
      const from = blocks.length;
      each(next);
      flush();
      if (!simple && tag !== "BODY") blocks.push(...framed(el, s, blocks.splice(from)));
      if (apart) gap = true;
    };

    for (const c of Array.from(parent.childNodes)) visit(c, look, depth);
    flush();
    return blocks;
  };

  const lookOf = (el: Element, s: StyleMap, at: Look): Look => {
    const tag = el.tagName;
    const deco = s["text-decoration"] ?? s["text-decoration-line"] ?? "";
    const color = s["color"] ?? el.getAttribute("color") ?? undefined;
    const tone = simple && color ? toneOf(color) : at.tone;
    const { tone: _tone, ...rest } = at;
    const painted = !simple && color ? firstColor(color) : null;
    const ink = painted ? toOklch(painted) : at.ink;
    return {
      ...rest,
      size: el.tagName.startsWith("H") && el.tagName.length === 2 ? fontSize(s, 24) : tag === "SMALL" ? at.size * 0.85 : fontSize(s, (tag === "FONT" && FONT_SIZES[el.getAttribute("size") ?? ""]) || at.size),
      bold: tag === "B" || tag === "STRONG" || tag === "TH" || isBold(s, at.bold === true),
      italic: tag === "I" || tag === "EM" || at.italic === true || s["font-style"] === "italic",
      strike: tag === "S" || tag === "STRIKE" || tag === "DEL" || at.strike === true || /line-through/.test(deco),
      code: tag === "CODE" || tag === "KBD" || tag === "SAMP" || tag === "TT" || at.code === true,
      ...(tag === "SUP" ? { shift: "sup" as const } : tag === "SUB" ? { shift: "sub" as const } : {}),
      ...(tone ? { tone } : {}),
      ...(ink ? { ink: { l: ink.l, c: ink.c }, hue: painted ? toneOf(color, 0.07) : at.hue } : {}),
      ...(s["text-transform"] === "uppercase" ? { caps: true } : {}),
      mark: at.mark === true || tag === "MARK" || (simple && tag === "SPAN" && toneOf(s["background-color"] ?? s["background"]) !== undefined),
      ...(s["white-space"] ? { pre: /pre/.test(s["white-space"]) } : {}),
    };
  };

  return { blocks: readInto(root, { size: 15 }, 0), droppedLinks, icon };
}
