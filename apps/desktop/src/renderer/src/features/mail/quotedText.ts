const ATTRIBUTION = /^(on .{5,200} wrote:|-{2,}\s*original message\s*-{2,}|-{2,}\s*forwarded message\s*-{2,})\s*$/i;
/**
 * Outlook/forwarded header block in front of quoted mail: "From: ... Sent: ..." or
 * "From: ... Date: ... To:/Subject:/Cc:". Requiring To/Subject/Cc after Date avoids
 * mis-splitting flight/order/event cards that merely list "From: SFO / Date: Oct 25".
 */
const OUTLOOK_HEADER = /^\s*from:[\s\S]{1,300}?(?:sent:|date:[\s\S]{1,300}?(?:to|subject|cc):)/i;
const FORWARDED = /^-{2,}\s*forwarded message\s*-{2,}/i;
const FORWARD_SUBJECT = /^\s*(fwd?|fw)\s*:/i;
const WROTE_LINE = /^\s*(on .{5,200} wrote:|-{2,}\s*original message\s*-{2,})\s*$/i;

/**
 * Splits a plain-text reply into what the sender wrote and the quoted tail ("> ..." lines with
 * their "On ... wrote:" line). Returns an empty `quoted` when nothing is clearly quoted or when
 * the whole message is a quote.
 */
export function splitQuoted(text: string): { body: string; quoted: string } {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const nextFilled = (from: number) => lines.slice(from).find((l) => l.trim() !== "");
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const isQuote = line.startsWith(">");
    const isAttribution = ATTRIBUTION.test(line.trim()) && (nextFilled(i + 1)?.startsWith(">") ?? false);
    const isOutlook = /^-{2,}\s*original message\s*-{2,}$/i.test(line.trim()) || (/^from:/i.test(line.trim()) && OUTLOOK_HEADER.test(lines.slice(i, i + 5).join("\n")));
    if (isQuote || isAttribution || isOutlook) {
      start = i;
      break;
    }
  }
  if (start <= 0) return { body: text, quoted: "" };
  const body = lines.slice(0, start).join("\n").trimEnd();
  if (body === "") return { body: text, quoted: "" };
  return { body, quoted: lines.slice(start).join("\n").trim() };
}

/** Rough word count of a message for the summary threshold. */
export function wordCount(message: { text: string | null; html: string | null }): number {
  const source = message.text ?? (message.html ?? "").replace(/<style[\s\S]*?<\/style>|<[^>]+>/g, " ");
  return source.split(/\s+/).filter(Boolean).length;
}

/** True when the HTML references an https image, so the blocked-images notice is worth showing. */
export function hasRemoteImages(html: string | null): boolean {
  return html !== null && /<img[^>]+src\s*=\s*["']?https?:\/\//i.test(html);
}

/** Which messages start expanded: the last one and the newest unread one. */
export function initialExpanded(messages: { id: number; seen: boolean }[]): Set<number> {
  const out = new Set<number>();
  const last = messages.at(-1);
  if (last) out.add(last.id);
  const unread = [...messages].reverse().find((m) => !m.seen);
  if (unread) out.add(unread.id);
  return out;
}

const BLOCK_TAGS = new Set(["DIV", "P", "TABLE", "TBODY", "TR", "TD", "BLOCKQUOTE", "SECTION", "ARTICLE", "UL", "OL", "MAIN", "HEADER", "FOOTER"]);

/** Reads at most `limit` collapsed text characters from `root` without materializing huge subtrees. */
function leadingText(root: Element, limit: number): { text: string; truncated: boolean } {
  let out = "";
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const raw = node.nodeValue;
    if (raw) {
      const collapsed = raw.replace(/\s+/g, " ");
      if (out.length === 0) {
        const trimmed = collapsed.trimStart();
        if (trimmed) out = trimmed;
      } else if (out.endsWith(" ") && collapsed.startsWith(" ")) {
        out += collapsed.slice(1);
      } else {
        out += collapsed;
      }
      if (out.length > limit) return { text: out.slice(0, limit).trimEnd(), truncated: true };
    }
    node = walker.nextNode();
  }
  return { text: out.trimEnd(), truncated: false };
}

/** True when `el` is a deep/wide container wrapper rather than a leaf or shallow attribution/header block. */
function isDeepContainer(el: Element): boolean {
  let blockChildren = 0;
  for (let c = el.firstElementChild; c; c = c.nextElementSibling) {
    if (BLOCK_TAGS.has(c.tagName)) {
      blockChildren++;
      if (blockChildren > 6) return true;
      for (let g = c.firstElementChild; g; g = g.nextElementSibling) {
        if (BLOCK_TAGS.has(g.tagName)) return true;
      }
    }
  }
  return false;
}

/** The first element that begins quoted history, by any of the known mail clients' markers. */
function findQuoteStart(doc: Document): Element | null {
  const found: Element[] = [];
  // Gmail, Proton Mail, Apple Mail, Outlook web.
  // Gmail and Proton wrap forwarded messages in the same quote container, so a "Forwarded message" block is content, not history.
  const marked = Array.from(
    doc.querySelectorAll(
      "div.gmail_quote, blockquote.gmail_quote, .gmail_quote_container, .protonmail_quote, blockquote[type='cite'], #divRplyFwdMsg, #appendonsend",
    ),
  );
  const forwarded = marked.filter((el) => FORWARDED.test(leadingText(el, 120).text));
  const firstMarked = marked.find((el) => !forwarded.includes(el)) ?? null;
  if (firstMarked) found.push(firstMarked);

  for (const el of Array.from(doc.body.querySelectorAll("div, p, span, font, blockquote"))) {
    // Nothing after an already-found client marker can be earlier in document order.
    if (firstMarked && (el === firstMarked || firstMarked.contains(el) || (firstMarked.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING))) break;
    if (forwarded.some((f) => f.contains(el))) continue;
    // Never heuristic-split inside a table cell (newsletters, digests, receipts); explicit client markers above still apply.
    if (el.closest("td, th")) continue;
    if (isDeepContainer(el)) continue;
    const { text, truncated } = leadingText(el, 400);
    if (truncated) {
      if (/^\s*from:/i.test(text) && OUTLOOK_HEADER.test(text)) {
        found.push(el);
        break;
      }
      continue;
    }
    if (WROTE_LINE.test(text) || (/^from:/i.test(text) && OUTLOOK_HEADER.test(text))) {
      found.push(el);
      break;
    }
  }
  if (found.length === 0) return null;
  found.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  let start = found[0]!;
  const prev = start.previousElementSibling;
  if (prev && (prev.tagName === "HR" || (prev.tagName !== "BLOCKQUOTE" && !isDeepContainer(prev) && WROTE_LINE.test(leadingText(prev, 260).text)))) start = prev;
  return start;
}

const MAX_SPLIT_CACHE = 60;
const splitHtmlCache = new Map<string, { body: string; quoted: string | null }>();

/**
 * Splits mail HTML into what the sender wrote and the quoted history behind it. Returns `quoted: null` when no quote
 * marker is found or when nothing is left above it (a message that is only a quote stays whole). Both halves keep the
 * original <head>, so styles apply to each.
 */
export function splitQuotedHtml(html: string, subject = ""): { body: string; quoted: string | null } {
  // A forward's content is the point of the message, so nothing in it is hidden.
  if (typeof DOMParser === "undefined" || FORWARD_SUBJECT.test(subject)) return { body: html, quoted: null };
  const hit = splitHtmlCache.get(html);
  if (hit) {
    splitHtmlCache.delete(html);
    splitHtmlCache.set(html, hit);
    return hit;
  }
  const doc = new DOMParser().parseFromString(html, "text/html");
  const start = findQuoteStart(doc);
  let result: { body: string; quoted: string | null };
  if (!start) {
    result = { body: html, quoted: null };
  } else {
    const range = doc.createRange();
    range.setStartBefore(start);
    range.setEnd(doc.body, doc.body.childNodes.length);
    const quotedFrag = range.extractContents();
    // Hoist body-level <style> blocks into <head> so CSS text never counts as visible body content and both halves keep the styles.
    for (const s of Array.from(doc.body.querySelectorAll("style"))) doc.head.appendChild(s);
    const hasContent = (doc.body.textContent ?? "").trim() !== "" || doc.body.querySelector("img, table, video") !== null;
    if (!hasContent) {
      result = { body: html, quoted: null };
    } else {
      const body = doc.documentElement.outerHTML;
      doc.body.replaceChildren(quotedFrag);
      const quoted = doc.documentElement.outerHTML;
      result = { body, quoted };
    }
  }
  splitHtmlCache.set(html, result);
  if (splitHtmlCache.size > MAX_SPLIT_CACHE) splitHtmlCache.delete(splitHtmlCache.keys().next().value as string);
  return result;
}
