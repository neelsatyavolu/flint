import { detectCode } from "../codes/detect";
import { FlintError } from "../types";
import { formatAddress, formatDate, formatToday, neutralizeTags } from "./context";
import { detectNeedsReply } from "./needsReply";
import type { AiContext, AiThreadBrief } from "./ports";
import { bundlePrompt, digestPrompt } from "./prompts";
import { smallDigest } from "./small";
import type { TaskPlan } from "./tasks";

// Plans for the inbox-management tasks: "Catch me up", bundle summaries and the
// local needs-reply list. Citations are index-aligned: [n] is always entry n.

const DIGEST_THREADS = 12;
const DIGEST_WAITING = 8;
const DIGEST_NOTICES = 15;
const NOTICE_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;
const BUNDLE_THREADS = 15;
const NEEDS_REPLY_POOL = 40;
const DIGEST_TEXT_CHARS = 400;
const BUNDLE_TEXT_CHARS = 250;
const MAX_CONTEXT_CHARS = 14_000;
/** Well under the three hours after which Home asks for a new brief, so that one is really new. */
const DIGEST_TTL_MS = 60 * 60 * 1000;

const NOTHING_UNREAD = "Nothing needs you right now.";
const NOTHING_IN_BUNDLE = "There's nothing in this bundle to summarize.";

function requireList(ctx: AiContext) {
  if (!ctx.listThreadsForAi) throw new FlintError("internal", "This build can't list mail for AI yet.");
  return ctx.listThreadsForAi.bind(ctx);
}

function mergedSelf(briefs: AiThreadBrief[]): { name: string; addresses: string[] } | undefined {
  const selves = briefs.map((b) => b.self).filter((s): s is NonNullable<AiThreadBrief["self"]> => s !== undefined);
  if (!selves.length) return undefined;
  return { name: selves[0]!.name, addresses: [...new Set(selves.flatMap((s) => s.addresses))] };
}

/** Numbered thread blocks within the character budget. Returns the text and how many threads made it in. */
export function numberedBriefs(briefs: AiThreadBrief[], textChars: number, timeZone?: string, limit = Infinity): { text: string; count: number } {
  const blocks: string[] = [];
  let used = 0;
  for (const [i, b] of briefs.entries()) {
    const body = b.lastText.replace(/\s+/g, " ").trim().slice(0, textChars) || "(no text)";
    const block = `[${i + 1}] From: ${formatAddress(b.from)}${b.lastFromMe ? " (you)" : ""} | Subject: ${b.subject || "(no subject)"} | Date: ${formatDate(b.date, timeZone)} | Messages: ${b.messageCount} | Unread: ${b.unreadCount}\n${body}`;
    if (blocks.length > 0 && used + block.length > Math.min(MAX_CONTEXT_CHARS, limit)) break;
    blocks.push(block);
    used += block.length;
  }
  return { text: neutralizeTags(blocks.join("\n\n")), count: blocks.length };
}

function signature(briefs: AiThreadBrief[], count: number): string {
  return briefs.slice(0, count).map((b) => `${b.threadId}.${b.date}.${b.unreadCount}`).join(",");
}

function indexAligned(briefs: AiThreadBrief[], count: number) {
  return briefs.slice(0, count).map((b) => ({ threadId: b.threadId, subject: b.subject }));
}

/** What the brief is about: unread mail from people, read mail still waiting on the user, and recent unread notices. */
async function digestBriefs(ctx: AiContext): Promise<AiThreadBrief[]> {
  const list = requireList(ctx);
  const [people, candidates, notices] = await Promise.all([
    list("unread_people", DIGEST_THREADS), list("needs_reply_candidates", NEEDS_REPLY_POOL), list("unread_notifications", DIGEST_NOTICES),
  ]);
  const now = ctx.now();
  const waiting = new Set(detectNeedsReply(candidates, now, DIGEST_WAITING).map((i) => i.threadId));
  const all = [...people, ...candidates.filter((b) => waiting.has(b.threadId)), ...notices.filter((b) => now - b.date <= NOTICE_MAX_AGE_MS)];
  return [...new Map(all.map((b) => [b.threadId, b])).values()].filter((b) => !hasCode(b));
}

/** Sign-in codes stay out: they are no news by the time the brief is read, and the brief is written without being asked for. */
const hasCode = (b: AiThreadBrief): boolean =>
  detectCode({ subject: b.subject, text: b.lastText, html: null, fromName: b.from?.name || null, fromAddress: b.from?.address ?? "" }) !== null;

export async function planDigest(ctx: AiContext): Promise<TaskPlan> {
  const briefs = await digestBriefs(ctx);
  if (briefs.length === 0) return immediate(NOTHING_UNREAD);
  const { text, count } = numberedBriefs(briefs, DIGEST_TEXT_CHARS, ctx.timeZone, ctx.maxChars);
  const now = ctx.now();
  const today = formatToday(now, ctx.timeZone);
  return {
    system: digestPrompt(`${today}, ${formatDate(now, ctx.timeZone).slice(11, 16)}`, mergedSelf(briefs)),
    messages: [{ role: "user", content: `<mail_excerpts>\n${text}\n</mail_excerpts>\n\nWrite the brief from these ${count} threads.` }],
    effort: "low",
    streamText: true,
    small: smallDigest(`${today}, ${formatDate(now, ctx.timeZone).slice(11, 16)}`, mergedSelf(briefs)),
    // The day is part of the key: "tomorrow" in yesterday's brief is wrong today.
    cacheKey: `ai:digest:${today.split(",")[0]}:${signature(briefs, count)}`,
    cacheTtlMs: DIGEST_TTL_MS,
    citations: () => briefs.slice(0, count).map((b) => ({ threadId: b.threadId, subject: b.subject, from: b.from })),
  };
}

export async function planBundleSummary(category: "notifications" | "newsletters", ctx: AiContext): Promise<TaskPlan> {
  const briefs = await requireList(ctx)(category, BUNDLE_THREADS);
  if (briefs.length === 0) return immediate(NOTHING_IN_BUNDLE);
  const { text, count } = numberedBriefs(briefs, BUNDLE_TEXT_CHARS, ctx.timeZone, ctx.maxChars);
  return {
    system: bundlePrompt(category, formatToday(ctx.now(), ctx.timeZone)),
    messages: [{ role: "user", content: `<mail_excerpts>\n${text}\n</mail_excerpts>\n\nSummarize these ${count} threads.` }],
    effort: "low",
    streamText: true,
    cacheKey: `ai:bundle:${category}:${signature(briefs, count)}`,
    cacheTtlMs: DIGEST_TTL_MS,
    citations: () => indexAligned(briefs, count),
  };
}

/** The needs-reply list as JSON text, from the local heuristic. */
export async function planNeedsReply(ctx: AiContext): Promise<TaskPlan> {
  const briefs = await requireList(ctx)("needs_reply_candidates", NEEDS_REPLY_POOL);
  return immediate(JSON.stringify(detectNeedsReply(briefs, ctx.now())));
}

function immediate(text: string): TaskPlan {
  return { system: "", messages: [], effort: "low", streamText: true, immediate: text };
}
