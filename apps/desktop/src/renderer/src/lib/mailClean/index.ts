import { hashHtml } from "../mailDark";
import { blockText, readBlocks, safeHref, TooDeep, visibleText, type Block } from "./blocks";
import { AMOUNT, esc, renderBlocks, renderBrand } from "./render";
import { shape } from "./shape";
import { hasFill, isHidden, resolveStyles, type StyleMap } from "./styles";

/** Why a message keeps its own design. */
export type KeepReason = "picture" | "image-map" | "chart" | "lossy" | "empty" | "too-deep";
/** `designed`: laid out by a sender's template rather than typed by a person. */
export type CleanResult = { html: string; reason: null; designed: boolean } | { html: null; reason: KeepReason; designed: boolean };

const LEGAL = /\b(unsubscribe|opt[- ]?out|manage (?:your )?(?:email )?(?:preferences|subscriptions?)|email preferences|privacy (?:policy|notice)|terms (?:of|and|&)|all rights reserved|you(?:'|’)?(?: a)?re receiving|you received this|you (?:get|got|are getting) th(?:is|ese) (?:e-?)?mails?|(?:do not|don(?:'|’)t) reply|automated (?:message|email))|©|\(c\) ?20\d\d/i;
const IN_BROWSER = /\b(view|read|open|see)\b.{0,30}\b(browser|online|web version)\b/i;
const BIG_IMAGE = 300;
const WORDS_PER_PICTURE = 12;
const MAX_LOST = 0.01;

const wordsOf = (text: string): string[] => visibleText(text).split(/[\s\u00a0·]+/).filter(Boolean);
const onlyLinks = (b: Block): boolean => b.kind === "text" && b.frags.every((f) => f.br || f.href || !/[\p{L}\p{N}]/u.test(f.text));

/**
 * Fine print by what it says, not only by being small: "Tickets can be changed once" is small too, and must stay in
 * view. A person can write "please unsubscribe me", so text of normal size in typed mail also needs a link to count.
 */
const isFinePrint = (b: Block, designed: boolean): boolean =>
  b.kind === "text" && !b.heading && LEGAL.test(blockText(b)) && (designed || b.size <= 12.5 || b.frags.some((f) => f.href));

const isNextStep = (b: Block): boolean => b.kind === "rule" || (b.kind === "text" && b.size > 12.5 && !LEGAL.test(blockText(b)) && new Set(b.frags.flatMap((f) => f.href ?? [])).size === 1);

/** Splits off the fine print at the end. */
function splitFooter(blocks: Block[], designed: boolean): { main: Block[]; footer: Block[] } {
  const early = designed ? blocks.findIndex((b, i) => i < 4 && b.kind === "text" && blockText(b).length < 90 && b.frags.some((f) => f.href) && IN_BROWSER.test(blockText(b))) : -1;
  const rest = blocks.filter((_, i) => i !== early);
  let from = rest.length;
  while (from > 1) {
    const b = rest[from - 1]!;
    if (b.kind !== "rule" && !isFinePrint(b, designed) && !onlyLinks(b)) break;
    from--;
  }
  // One link of normal size before it is something to open, not fine print.
  while (from < rest.length && isNextStep(rest[from]!)) from++;
  const tail = rest.slice(from);
  const footer = tail.some((b) => isFinePrint(b, designed)) ? tail : [];
  return { main: footer.length ? rest.slice(0, from) : rest, footer: [...(early === -1 ? [] : [blocks[early]!]), ...footer] };
}

/** Text and links the sender showed, read straight from the mail, to check the clean copy against. */
function shownIn(root: Element, styleOf: (el: Element) => StyleMap): { words: string[]; links: Set<string> } {
  const parts: string[] = [];
  const links = new Set<string>();
  const stack: { node: Node; zero: boolean }[] = [{ node: root, zero: false }];
  while (stack.length) {
    const { node, zero } = stack.pop()!;
    if (node.nodeType === Node.TEXT_NODE) {
      if (!zero) parts.push(node.nodeValue ?? "");
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const el = node as Element;
    if (el.tagName === "STYLE" || el.tagName === "SCRIPT") continue;
    const s = styleOf(el);
    if (isHidden(el, s)) continue;
    const size = s["font-size"];
    const href = el.tagName === "A" ? safeHref(el.getAttribute("href")) : undefined;
    if (href && (visibleText(el.textContent ?? "").trim() || el.querySelector("img[src]"))) links.add(href);
    const nowZero = size === undefined ? zero : /^[01](px)?$/.test(size.trim());
    for (let c = el.lastChild; c; c = c.previousSibling) stack.push({ node: c, zero: nowZero });
    parts.push(" ");
  }
  return { words: wordsOf(parts.join("")), links };
}

/** Nothing readable may go missing: at most one word in a hundred, never one with a digit in it, and no link. */
function keepsEverything(root: Element, styleOf: (el: Element) => StyleMap, html: string, droppedLinks: string[]): boolean {
  const before = shownIn(root, styleOf);
  const after = new DOMParser().parseFromString(`<body>${html.replace(/<(?=\/?(?:p|h\d|li|td|th|tr|br|div|a|summary|blockquote|pre)\b)/g, " <")}</body>`, "text/html");
  // Compared as one run of characters: a word split across two styled spans is still the same word.
  const have = new Map<string, number>();
  for (const w of wordsOf(after.body.textContent ?? "")) have.set(w, (have.get(w) ?? 0) + 1);
  const joined = wordsOf(after.body.textContent ?? "").join("");
  let lost = 0;
  for (const w of before.words) {
    const n = have.get(w) ?? 0;
    if (n > 0) have.set(w, n - 1);
    else if (!joined.includes(w)) {
      if (/\d/.test(w)) return false;
      lost++;
    }
  }
  if (lost > before.words.length * MAX_LOST) return false;
  const kept = new Set([...Array.from(after.querySelectorAll("a[href]")).map((a) => a.getAttribute("href")), ...droppedLinks]);
  return [...before.links].every((l) => kept.has(l));
}

/** Bars drawn from colored, empty cells say something only as a picture. */
function looksLikeChart(root: Element, styleOf: (el: Element) => StyleMap): boolean {
  const widths = new Set<string>();
  for (const el of Array.from(root.querySelectorAll("td, div"))) {
    if (el.childElementCount > 0 || visibleText(el.textContent ?? "").trim()) continue;
    const s = styleOf(el);
    const size = `${s["width"] ?? el.getAttribute("width") ?? ""}x${s["height"] ?? el.getAttribute("height") ?? ""}`;
    if (/\d/.test(size) && hasFill(el, s)) widths.add(size);
  }
  return widths.size >= 5;
}

const picturesIn = (blocks: Block[]): number => blocks.reduce((n, b) => n + (b.kind === "box" ? picturesIn(b.blocks) : b.kind === "image" && (b.image.width === null || b.image.width >= BIG_IMAGE) ? 1 : 0), 0);

const BRAND_TEXT = 32;
const BRAND_PX = 22;
/** The sender's name at the very top, linked or beside its icon: a small line, not a heading. */
function isBrand(b: Block | undefined, hasIcon: boolean): b is Extract<Block, { kind: "text" }> {
  return b?.kind === "text" && !b.heading && b.size <= BRAND_PX && blockText(b).length <= BRAND_TEXT && !b.frags.some((f) => f.br) && (hasIcon || onlyLinks(b)) && !IN_BROWSER.test(blockText(b));
}

/**
 * Rewrites sanitized mail HTML as plain content for Penfold's own type and colors: no fonts, fills, banners or layout
 * tables. Returns a reason instead when the mail only works as designed or when anything readable would go missing.
 */
export function cleanMail(html: string): CleanResult {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const root = doc.body;
  const styleOf = resolveStyles(doc);
  const keep = (reason: KeepReason): CleanResult => ({ html: null, reason, designed });
  const designed = root.querySelector("table table, table[bgcolor], td[bgcolor], table[width], center") !== null;
  if (root.querySelector("img[usemap], area")) return keep("image-map");
  if (designed && looksLikeChart(root, styleOf)) return keep("chart");
  let read: ReturnType<typeof readBlocks>;
  try {
    read = readBlocks(root, styleOf, !designed);
  } catch (err) {
    if (err instanceof TooDeep || err instanceof RangeError) return keep("too-deep");
    throw err;
  }
  if (read.blocks.length === 0) return keep("empty");
  const shaped = designed ? shape(read.blocks, (b) => isFinePrint(b, designed)) : read.blocks;
  const { main: all, footer } = splitFooter(mergeTables(shaped), designed);
  const brand = designed && all.length > 1 && isBrand(all[0], read.icon !== null) ? all[0] : null;
  const main = brand ? all.slice(1) : all;
  const words = all.reduce((n, b) => n + wordsOf(blockText(b)).length, 0);
  if (designed && picturesIn(main) * WORDS_PER_PICTURE > words) return keep("picture");
  const foot = footer.length ? `<details class="fl-foot"><summary>${/unsubscribe|turn (?:them|these) off|opt[- ]?out/i.test(footer.map(blockText).join(" ")) ? "Unsubscribe and sender details" : "Sender details"}</summary>${renderBlocks(footer)}</details>` : "";
  const body = designed ? `<div class="fl-card">${renderBlocks(main)}</div>` : renderBlocks(main);
  const out = `<div class="fl${designed ? " fl-designed" : ""}">${brand ? renderBrand(brand, read.icon) : ""}${body}${foot}</div>`;
  return keepsEverything(root, styleOf, out, read.droppedLinks) ? { html: out, reason: null, designed } : keep("lossy");
}

const endsInAmount = (b: Extract<Block, { kind: "table" }>): boolean => AMOUNT.test(b.rows.at(-1)!.at(-1)!.map(blockText).join(" ").trim());

/** Receipts often give every line its own table; together they are one. */
function mergeTables(blocks: Block[]): Block[] {
  const out: Block[] = [];
  for (const b of blocks) {
    let last = out.at(-1);
    // A line drawn between them is only their hairline.
    if (b.kind === "table" && last?.kind === "rule" && out.at(-2)?.kind === "table") { out.pop(); last = out.at(-1); }
    if (b.kind === "table" && !b.head && b.rows.length === 1 && last?.kind === "table" && endsInAmount(last) && endsInAmount(b) && last.rows[0]!.length === b.rows[0]!.length) out[out.length - 1] = { ...last, rows: [...last.rows, ...b.rows] };
    else out.push(b);
  }
  return out;
}

const LIMIT = 120;
const cache = new Map<string, CleanResult>();

/** cleanMail, remembered, so reopening a conversation does not read its mail again. */
export function cleanMailCached(html: string): CleanResult {
  const key = hashHtml(html);
  const hit = cache.get(key) ?? cleanMail(html);
  cache.delete(key);
  cache.set(key, hit);
  if (cache.size > LIMIT) cache.delete(cache.keys().next().value as string);
  return hit;
}

/** Styles for clean mail inside the message frame. */
export const cleanCss = (c: { bg: string; fg: string; link: string; line?: string }): string => {
  const line = c.line ?? "rgba(128,128,128,.3)";
  const wash = `color-mix(in srgb, ${esc(c.fg)} 5%, transparent)`;
  const soft = `color-mix(in srgb, ${esc(c.fg)} 62%, transparent)`;
  return `
.fl{font-size:14.5px;line-height:22px;max-width:680px}
.fl>:first-child{margin-top:0}.fl>:last-child{margin-bottom:0}
.fl p,.fl ul,.fl ol,.fl pre,.fl blockquote{margin:0 0 14px}
.fl h2{font-size:20px;line-height:26px;font-weight:600;letter-spacing:-.01em;margin:24px 0 10px;text-wrap:balance}
.fl h3{font-size:15.5px;line-height:22px;font-weight:600;margin:20px 0 6px}
.fl ul,.fl ol{padding-left:22px}.fl li{margin:0 0 6px}.fl li>:last-child{margin-bottom:0}
.fl a{text-underline-offset:3px;text-decoration-thickness:1px;text-decoration-color:color-mix(in srgb,currentColor 40%,transparent)}
.fl .fl-soft,.fl .fl-dim{color:${soft}}
.fl-brand{display:flex;align-items:center;gap:9px;margin:0 0 14px;font-size:13.5px;line-height:20px;font-weight:600}
.fl-brand img{flex:none;width:22px;height:22px;border-radius:6px;object-fit:contain}
.fl .fl-brand a,.fl h2 a,.fl h3 a{color:inherit;text-decoration:none}
.fl-card{padding:26px 28px;border:1px solid ${line};border-radius:12px}
.fl .fl-card>:first-child,.fl .fl-well>:first-child,.fl .fl-media>div>:first-child,.fl .fl-marks div>:first-child,.fl p.fl-eye+h2,.fl p.fl-eye+h3{margin-top:0}
.fl .fl-card>:last-child,.fl .fl-well>:last-child,.fl .fl-media>div>:last-child,.fl .fl-marks div>:last-child{margin-bottom:0}
.fl p.fl-eye,.fl p.fl-label{font-size:12.5px;line-height:18px;font-weight:500;color:${soft}}
.fl p.fl-eye{margin:20px 0 2px}.fl p.fl-label{margin:18px 0 6px}.fl p.fl-lead{margin-bottom:2px}.fl hr+p.fl-label{margin-top:0}
.fl .fl-pill{display:inline-block;padding:0 8px;border-radius:6px;background:${wash};font-size:13px;line-height:22px;font-weight:500}
.fl-well{margin:0 0 16px;padding:14px 16px;border-radius:10px;background:${wash}}
.fl-well .fl-facts tr:first-child td,.fl-well .fl-data tr:first-child td{border-top:0}.fl-well tr:last-child td{border-bottom:0}.fl-well .fl-scroll{margin:-9px 0}
.fl-media{display:flex;align-items:center;gap:14px;margin:0 0 18px}.fl-media>div{flex:1;min-width:0}
.fl .fl-media .fl-thumb,.fl-media>a{flex:none}.fl .fl-media .fl-thumb{box-sizing:border-box;width:48px;height:48px;padding:3px;border-radius:9px;object-fit:contain;background:#fff;box-shadow:0 0 0 1px ${line}}
.fl ul.fl-marks{padding:0;list-style:none}.fl-marks li{display:flex;gap:9px}.fl-marks li>span,.fl-marks li>img,.fl-marks li>a{flex:none;width:16px}.fl-marks img{display:block;width:16px;height:16px;margin-top:3px;object-fit:contain}.fl-marks li>span{font-weight:600}.fl-marks li>div{flex:1;min-width:0}
@media (max-width:480px){.fl-card{padding:18px}}
.fl .fl-small{font-size:12.5px;line-height:18px;color:${soft}}
.fl figure{margin:0 0 16px}.fl figure img{display:block;max-width:100%;max-height:420px;height:auto;border-radius:6px}
.fl .fl-thumb{display:block;max-width:56px;max-height:56px;height:auto;border-radius:4px}
.fl td:has(>.fl-thumb:only-child){width:72px}
.fl-scroll+.fl-scroll{margin-top:-19px}
.fl hr{height:1px;margin:20px 0;border:0;background:${line}}
.fl blockquote{padding-left:14px;border-left:2px solid ${line};opacity:1;color:${soft}}
.fl pre,.fl code{font-family:"Geist Mono Variable",ui-monospace,Menlo,monospace;font-size:13px}
.fl mark{padding:0 2px;border-radius:2px;color:inherit;background:rgba(255,196,0,.28)}
.fl-btns{display:flex;flex-wrap:wrap;gap:8px;margin:18px 0}
.fl a.fl-btn{display:inline-flex;align-items:center;min-height:32px;padding:0 14px;border:1px solid ${line};border-radius:6px;color:${c.fg};font-size:13.5px;font-weight:500;text-decoration:none}
.fl a.fl-primary{border-color:transparent;background:${c.fg};color:${c.bg}}
.fl-scroll{overflow-x:auto;margin:6px 0 18px}
.fl table{width:100%;border-collapse:collapse;overflow-wrap:normal}
.fl td,.fl th{padding:9px 16px 9px 0;border-bottom:1px solid ${line};text-align:left;vertical-align:top}
.fl td:last-child,.fl th:last-child{padding-right:0}
.fl tr:first-child>td{border-top:1px solid ${line}}.fl thead+tbody tr:first-child>td{border-top:0}
.fl th{font-size:12.5px;font-weight:500;color:${soft}}.fl th strong{font-weight:500}
.fl .fl-num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
.fl .fl-facts td:first-child{width:1%;min-width:88px;padding-right:24px;white-space:nowrap;color:${soft}}
.fl-red{color:#d33a2c}.fl-amber{color:#a86a00}.fl-green{color:#1f8a4c}.fl-blue{color:#2f6fe0}
.fl-dark .fl-red{color:#ff8a7a}.fl-dark .fl-amber{color:#f0b44c}.fl-dark .fl-green{color:#6fd39a}.fl-dark .fl-blue{color:#8ab4ff}
.fl-foot{margin-top:22px;padding-top:12px;border-top:1px solid ${line}}.fl-designed>.fl-foot{margin-top:12px;border-top:0;padding-top:0}
.fl-foot summary{width:max-content;font-size:12.5px;line-height:18px;color:${soft};list-style:none;cursor:default}
.fl-foot summary::-webkit-details-marker{display:none}
.fl-foot summary::after{content:"";display:inline-block;width:5px;height:5px;margin:0 0 2px 7px;border:solid currentColor;border-width:0 1.25px 1.25px 0;transform:rotate(45deg)}
.fl-foot[open] summary{margin-bottom:12px}.fl-foot[open] summary::after{transform:rotate(-135deg);margin-bottom:-1px}
.fl-foot summary:hover{color:${c.fg}}
.fl-foot p,.fl-foot h2,.fl-foot h3{font-size:12.5px;line-height:18px;font-weight:400;margin:0 0 8px;color:${soft}}
`;
};
