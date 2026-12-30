import type { Citation } from "./aiRun";

export type DigestItem = { text: string; threadId: number | null; subject: string; from?: Citation["from"] };
export type DigestGroup = { title: string | null; items: DigestItem[] };
export type ParsedDigest = { groups: DigestGroup[]; notes: string[] };

const MARKER = /\[(\d{1,2})\]/g;
const TRAILING_PARTIAL = /\s*\[\d{0,2}\]?(?:\[\d{0,2}\]?)*$/;

/**
 * Splits a streamed digest into titled groups of bullets. Each bullet ends with the [n] of the thread
 * it is about; `threads[n - 1]` is that thread (the backend keeps the two aligned). A line that carries
 * such a number is a bullet even when the model left its dash out. Other lines are group titles when a bullet follows them, closing notes otherwise.
 */
export function parseDigest(text: string, threads: Citation[]): ParsedDigest {
  const groups: DigestGroup[] = [];
  const notes: string[] = [];
  let pendingTitle: string | null = null;
  for (const raw of text.replace(/\r/g, "").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const dashed = /^[-*•]\s+(.*)$/.exec(line)?.[1];
    const body = dashed ?? (/\[\d{1,2}\]/.test(line) ? line : undefined);
    if (body === undefined) {
      if (pendingTitle !== null) notes.push(pendingTitle);
      pendingTitle = line;
      continue;
    }
    const n = Number([...body.matchAll(MARKER)][0]?.[1]);
    const thread = Number.isInteger(n) ? threads[n - 1] : undefined;
    const clean = body.replace(MARKER, "").replace(TRAILING_PARTIAL, "").replace(/\s{2,}/g, " ").trim();
    const last = groups.at(-1);
    const title = pendingTitle;
    pendingTitle = null;
    const item: DigestItem = { text: clean, threadId: thread?.threadId ?? null, subject: thread?.subject ?? "", ...(thread?.from ? { from: thread.from } : {}) };
    if (title !== null || !last) groups.push({ title, items: [item] });
    else last.items.push(item);
  }
  if (pendingTitle !== null) {
    // A trailing plain line is a note when it reads like a sentence, a group title still being streamed otherwise.
    if (/[.!]$/.test(pendingTitle) || pendingTitle.length > 40 || groups.length > 0 && !/^[A-Z][\w ]{2,38}$/.test(pendingTitle)) notes.push(pendingTitle);
    else groups.push({ title: pendingTitle, items: [] });
  }
  return { groups, notes };
}

/** The brief opens with one plain sentence that says what matters most. Returns it apart from the rest. */
export function splitLead(text: string): { lead: string | null; rest: string } {
  const [first = "", ...others] = text.trim().split("\n");
  const line = first.trim();
  return /[.!?。！？]$/.test(line) && !/^[-*•]\s|\[\d{1,2}\]/.test(line) ? { lead: line, rest: others.join("\n") } : { lead: null, rest: text };
}
