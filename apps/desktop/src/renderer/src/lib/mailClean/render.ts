import { blockText, textOf, type Block, type Frag } from "./blocks";

export const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const LOOKS = ["bold", "italic", "strike", "code", "shift", "tone", "mark", "href"] as const;
const sameLook = (a: Frag, b: Frag): boolean => !a.br && !b.br && LOOKS.every((k) => (a[k] || undefined) === (b[k] || undefined));

/** Joins neighbours with one look, and trims the ends. */
function tidy(frags: Frag[]): Frag[] {
  const out: Frag[] = [];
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

function inline(frags: Frag[], plainBold = false): string {
  return tidy(frags).map((f) => {
    if (f.br) return "<br>";
    let html = esc(f.text);
    if (f.code) html = `<code>${html}</code>`;
    if (f.shift) html = `<${f.shift}>${html}</${f.shift}>`;
    if (f.strike) html = `<s>${html}</s>`;
    if (f.italic) html = `<em>${html}</em>`;
    if (f.bold && !plainBold) html = `<strong>${html}</strong>`;
    if (f.mark) html = `<mark>${html}</mark>`;
    if (f.tone && !f.href) html = `<span class="fl-${f.tone}">${html}</span>`;
    return f.href ? `<a href="${esc(f.href)}">${html}</a>` : html;
  }).join("");
}

export const AMOUNT = /^[-+−(]?\s*(?:[$€£¥₹]|[A-Z]{2,3}\s?[$]?)?\s*\d[\d.,\s]*(?:%|[A-Z]{3}|[$€£¥₹])?\)?$/;
const RTL = /[\u0590-\u08ff]/;
const SMALL_TEXT = 12.5;

function image(b: Extract<Block, { kind: "image" }>, thumb = false): string {
  const { src, alt, width, href } = b.image;
  const img = `<img src="${esc(src)}" alt="${esc(alt)}"${width && width < 480 ? ` width="${width}"` : ""}${thumb ? ' class="fl-thumb"' : ""}>`;
  return href ? `<a href="${esc(href)}">${img}</a>` : img;
}

const cell = (blocks: Block[]): string => blocks.map((b) => (b.kind === "text" ? (blocks.length > 1 && b.size <= SMALL_TEXT ? `<span class="fl-small">${inline(b.frags)}</span>` : inline(b.frags)) : b.kind === "image" ? image(b, true) : "")).join("<br>");

function table(b: Extract<Block, { kind: "table" }>): string {
  const body = b.head ? b.rows.slice(1) : b.rows;
  const columns = Math.max(...b.rows.map((r) => r.length));
  const text = (r: Block[][], i: number) => (r[i] ?? []).map(blockText).join(" ").trim();
  const amounts = Array.from({ length: columns }, (_, i) => i > 0 && body.some((r) => text(r, i)) && body.every((r) => text(r, i) === "" || AMOUNT.test(text(r, i))));
  // "Date | March 19": names on the left, answers on the right.
  const facts = columns === 2 && !b.head && !amounts[1] && body.length > 1 && body.every((r) => text(r, 0).length <= 32);
  const row = (r: Block[][], tag: "td" | "th") => `<tr>${Array.from({ length: columns }, (_, i) => `<${tag}${amounts[i] ? ' class="fl-num"' : ""}>${cell(r[i] ?? [])}</${tag}>`).join("")}</tr>`;
  return `<div class="fl-scroll"><table class="${facts ? "fl-facts" : "fl-data"}">${b.head ? `<thead>${row(b.rows[0]!, "th")}</thead>` : ""}<tbody>${body.map((r) => row(r, "td")).join("")}</tbody></table></div>`;
}

/** Text size most of the mail is set in, which headings are measured against. */
function bodySize(blocks: Block[]): number {
  const count = new Map<number, number>();
  const add = (list: Block[]) => list.forEach((b) => {
    if (b.kind === "text" && !b.heading) count.set(b.size, (count.get(b.size) ?? 0) + textOf(b.frags).length);
    else if (b.kind === "quote") add(b.blocks);
    else if (b.kind === "list") b.items.forEach(add);
  });
  add(blocks);
  return [...count].reduce((best, c) => (c[1] > best[1] ? c : best), [15, 0])[0];
}

function headingOf(b: Extract<Block, { kind: "text" }>, base: number): 0 | 2 | 3 {
  if (b.heading) return b.heading;
  const text = textOf(b.frags);
  if (text.length > 140 || text.split("\n").length > 3) return 0;
  if (b.size >= 18 && b.size >= base * 1.3) return 2;
  return b.size >= 15 && b.size >= base * 1.1 && b.frags.every((f) => f.br || f.bold || !f.text.trim()) ? 3 : 0;
}

export function renderBlocks(blocks: Block[], state = { base: bodySize(blocks), primary: false }): string {
  const out: string[] = [];
  /** Lines of the paragraph being built: lines the sender did not space apart stay together. */
  let lines: string[] = [];
  let small = false;
  const close = () => {
    if (lines.length) out.push(`<p${small ? ' class="fl-small"' : ""}>${lines.join("<br>")}</p>`);
    lines = [];
  };
  for (const b of blocks) {
    if (b.kind === "text") {
      const level = headingOf(b, state.base);
      const tiny = b.size <= SMALL_TEXT && b.size < state.base;
      if (level || b.gap || tiny !== small) close();
      if (level) out.push(`<h${level}>${inline(b.frags, true)}</h${level}>`);
      else {
        small = tiny;
        lines.push(inline(b.frags));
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
      case "rule": if (out.length && out.at(-1) !== "<hr>") out.push("<hr>"); break;
      case "table": out.push(table(b)); break;
    }
  }
  close();
  if (out.at(-1) === "<hr>") out.pop();
  const html = out.join("");
  return RTL.test(html) ? html.replace(/<(p|h2|h3|li|td|th|blockquote)(?=[ >])/g, '<$1 dir="auto"') : html;
}
