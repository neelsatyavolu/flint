import { createHash } from "node:crypto";
import { z } from "zod";
import { FlintError, type Address, type AiTask } from "../types";
import { askCitationsFor, planAsk } from "./ask-plan";
import { buildThreadContext, neutralizeTags, stripQuotedAndSignature } from "./context";
import { planBundleSummary, planDigest, planNeedsReply } from "./digest";
import type { AiContext } from "./ports";
import {
  composePrompt, quickRepliesPrompt, PROOFREAD_PROMPT, replyPrompt, rewritePrompt, summarizePrompt, translatePartsPrompt, translatePrompt, type Voice,
} from "./prompts";
import { smallCompose, smallProofread, smallReplies, smallReply, smallSummary, type SmallPlan } from "./small";
import type { ChatMessage, Effort } from "./stream";

/** The most text one translateParts or proofread request takes; the window splits longer mail. */
const MAX_PARTS_CHARS = 12_000;
export const SUMMARY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const QUICK_REPLIES_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const BULK_SENDER = /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|donotreply|notifications?|mailer-daemon|bounces?|alerts?|newsletter|news|digest|updates?|marketing)([-_.+0-9].*)?$/i;
const BULK_TEXT = /\b(unsubscribe|view (this email )?in (your )?browser|manage (your )?(email )?preferences)\b/i;

/** Quick replies only make sense for a real person who wrote last. */
export function quickRepliesSkipReason(newest: { from: { address: string }; fromMe?: boolean; text: string }): string | null {
  if (newest.fromMe) return "the user wrote last";
  if (BULK_SENDER.test(newest.from.address.split("@")[0] ?? "")) return "automated sender";
  if (BULK_TEXT.test(newest.text.slice(0, 20_000))) return "bulk mail";
  return null;
}

function hash(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/** Thrown by finalize when the output is unusable; the engine asks the model once more with `feedback`. */
export class OutputRejected extends Error {
  constructor(readonly feedback: string) {
    super(feedback);
  }
}

export type TaskPlan = {
  system: string;
  messages: ChatMessage[];
  effort: Effort;
  /** Stream deltas to the caller as they arrive. Off when the output is validated first. */
  streamText: boolean;
  cacheKey?: string;
  cacheTtlMs?: number;
  /** Answer without calling the model. */
  immediate?: string;
  finalize?: (text: string) => string;
  /** How the model on this Mac is asked, where that differs. */
  small?: SmallPlan;
  /** Translation there goes piece by piece. */
  smallParts?: { parts: string[]; language: string };
  /** False for an answer that is shown but not worth keeping, so asking again asks the model. */
  worthKeeping?: (text: string) => boolean;
  citations?: (text: string) => { threadId: number; subject: string; from?: Address }[];
};

const text = (max: number) => z.string().trim().min(1).max(max);
const turn = z.object({ role: z.enum(["user", "assistant"]), content: z.string().min(1).max(8000) });
const threadId = z.number().int().positive();

export const aiTaskSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("summarize"), threadId }),
  z.object({ kind: z.literal("reply"), threadId, instructions: z.string().max(4000).optional() }),
  z.object({ kind: z.literal("quickReplies"), threadId }),
  z.object({ kind: z.literal("compose"), prompt: text(8000), draftId: z.number().int().positive().optional() }),
  z.object({ kind: z.literal("rewrite"), text: text(50_000), style: text(300) }),
  z.object({ kind: z.literal("proofread"), parts: z.array(z.string().min(1).max(MAX_PARTS_CHARS)).min(1).max(100) })
    .refine((t) => t.parts.reduce((n, p) => n + p.length, 0) <= MAX_PARTS_CHARS, "That is too much text to proofread at once."),
  z.object({
    kind: z.literal("translate"),
    text: text(50_000).optional(),
    threadId: threadId.optional(),
    language: text(64),
  }).refine((t) => Boolean(t.text) !== Boolean(t.threadId), "Give either text or a thread to translate."),
  z.object({
    kind: z.literal("translateParts"),
    parts: z.array(text(MAX_PARTS_CHARS)).min(1).max(100),
    language: text(64),
  }).refine((t) => t.parts.reduce((n, p) => n + p.length, 0) <= MAX_PARTS_CHARS, "That is too much text to translate at once."),
  z.object({ kind: z.literal("ask"), question: text(2000), history: z.array(turn).max(20).optional() }),
  z.object({ kind: z.literal("digest") }),
  z.object({ kind: z.literal("summarizeBundle"), category: z.enum(["notifications", "newsletters"]) }),
  z.object({ kind: z.literal("needsReply") }),
]);

export function parseTask(input: unknown): AiTask {
  const parsed = aiTaskSchema.safeParse(input);
  if (!parsed.success) {
    throw new FlintError("invalid", parsed.error.issues[0]?.message ?? "That AI request is not valid.");
  }
  return parsed.data as AiTask;
}

function voiceOf(ctx: AiContext): Voice {
  const ai = ctx.getSettings().ai;
  return { writingStyle: ai.writingStyle ?? "", replyLanguage: ai.replyLanguage ?? "" };
}

async function loadThread(ctx: AiContext, id: number) {
  const thread = await ctx.getThreadForAi(id);
  if (!thread || thread.messages.length === 0) throw new FlintError("not_found", "That conversation is no longer available.");
  return thread;
}

function threadMaterial(subject: string, body: string): string {
  return `<email_thread>\nSubject: ${neutralizeTags(subject)}\n\n${body}\n</email_thread>`;
}

const word = (s: string) => s.trim().split(/\s+/).filter(Boolean);

const repliesSchema = z.array(z.string().trim().min(1).max(200)).max(3)
  .refine((list) => list.every((r) => word(r).length <= 12), "Each reply must be at most 12 words.");

/** Pulls the first JSON array out of model output that may carry fences or chatter. */
export function parseQuickReplies(raw: string): string[] {
  const unfenced = raw.replace(/```(?:json)?/gi, "");
  const start = unfenced.indexOf("[");
  const end = unfenced.lastIndexOf("]");
  let value: unknown;
  try {
    value = JSON.parse(start >= 0 && end > start ? unfenced.slice(start, end + 1) : unfenced);
  } catch {
    throw new OutputRejected("That was not valid JSON. Respond with only a JSON array of 0 to 3 strings, each at most 12 words.");
  }
  if (!Array.isArray(value) && typeof value === "object" && value !== null) {
    const inner = Object.values(value).find(Array.isArray);
    if (inner) value = inner;
  }
  const checked = repliesSchema.safeParse(value);
  if (!checked.success) {
    throw new OutputRejected("Respond with only a JSON array of 0 to 3 strings, each at most 12 words.");
  }
  return checked.data;
}

const markers = (s: string): string => (s.match(/<\/?\d+\/?>/g) ?? []).sort().join("");

/** True when every part came back with the markers it was sent with. */
export function partsComplete(parts: string[], raw: string): boolean {
  const marks = [...raw.matchAll(/^[ \t]*\[\[(\d+)\]\][ \t]?/gm)];
  const found = new Map(marks.map((m, i) => [Number(m[1]), raw.slice(m.index + m[0].length, marks[i + 1]?.index).trim()]));
  return parts.every((p, i) => { const got = found.get(i + 1); return Boolean(got) && markers(got!) === markers(p); });
}

export async function planTask(task: AiTask, ctx: AiContext): Promise<TaskPlan> {
  const voice = voiceOf(ctx);
  switch (task.kind) {
    case "summarize": {
      const thread = await loadThread(ctx, task.threadId);
      const latest = Math.max(...thread.messages.map((m) => m.date));
      const { text: body } = buildThreadContext(thread.messages, undefined, ctx.timeZone, ctx.maxChars);
      return {
        system: summarizePrompt(thread.self),
        messages: [{ role: "user", content: `${threadMaterial(thread.subject, body)}\n\nSummarize this thread.` }],
        effort: "low",
        streamText: true,
        small: smallSummary(thread.self, stripQuotedAndSignature(thread.messages.at(-1)?.text ?? "")),
        cacheKey: `ai:summary:${task.threadId}:${latest}`,
        cacheTtlMs: SUMMARY_TTL_MS,
      };
    }
    case "reply": {
      const thread = await loadThread(ctx, task.threadId);
      const { text: body } = buildThreadContext(thread.messages, undefined, ctx.timeZone, ctx.maxChars);
      const extra = task.instructions?.trim()
        ? `The user's instructions for this reply: ${task.instructions.trim()}`
        : "No special instructions. Write the most useful reply.";
      return {
        system: replyPrompt(voice, thread.self),
        messages: [{ role: "user", content: `${threadMaterial(thread.subject, body)}\n\n${extra}\n\nWrite the reply.` }],
        effort: "low",
        streamText: true,
        small: smallReply(voice, thread.self),
      };
    }
    case "quickReplies": {
      const thread = await loadThread(ctx, task.threadId);
      const newest = thread.messages.at(-1);
      if (!newest || quickRepliesSkipReason(newest)) {
        return { system: "", messages: [], effort: "low", streamText: false, immediate: "[]" };
      }
      const latest = Math.max(...thread.messages.map((m) => m.date));
      const { text: body } = buildThreadContext(thread.messages, 16_000, ctx.timeZone, ctx.maxChars);
      return {
        system: quickRepliesPrompt(voice, thread.self),
        messages: [{ role: "user", content: `${threadMaterial(thread.subject, body)}\n\nGive the quick replies to the newest message.` }],
        effort: "low",
        streamText: false,
        finalize: (raw) => JSON.stringify(parseQuickReplies(raw)),
        small: smallReplies,
        cacheKey: `ai:qr2:${task.threadId}:${thread.messages.length}:${latest}:${hash(`${voice.writingStyle}|${voice.replyLanguage}`)}`,
        cacheTtlMs: QUICK_REPLIES_TTL_MS,
      };
    }
    case "compose": {
      const draft = task.draftId && ctx.getDraft ? await ctx.getDraft(task.draftId) : null;
      const hasDraft = Boolean(draft && draft.text.trim());
      const draftBlock = hasDraft && draft
        ? `<draft>\nSubject: ${neutralizeTags(draft.subject)}\n\n${neutralizeTags(draft.text.slice(0, 12_000))}\n</draft>\n\n`
        : "";
      return {
        system: composePrompt(voice, hasDraft),
        messages: [{ role: "user", content: `${draftBlock}Instructions: ${task.prompt}` }],
        effort: "low",
        streamText: true,
        small: smallCompose(voice, hasDraft),
      };
    }
    case "rewrite":
      return {
        system: rewritePrompt(task.style),
        messages: [{ role: "user", content: `<text>\n${neutralizeTags(task.text)}\n</text>` }],
        effort: "low",
        streamText: true,
      };
    case "proofread":
      return {
        system: PROOFREAD_PROMPT,
        messages: [{ role: "user", content: `<text>\n${task.parts.map((p, i) => `[[${i + 1}]] ${neutralizeTags(p)}`).join("\n")}\n</text>` }],
        effort: "low",
        streamText: true,
        small: smallProofread(task.parts.length),
      };
    case "translate": {
      if (task.threadId) {
        const thread = await loadThread(ctx, task.threadId);
        const { text: body } = buildThreadContext(thread.messages, undefined, ctx.timeZone, ctx.maxChars);
        const latest = Math.max(...thread.messages.map((m) => m.date));
        return {
          system: translatePrompt(task.language, true),
          messages: [{ role: "user", content: `${threadMaterial(thread.subject, body)}\n\nTranslate into ${task.language}.` }],
          effort: "low",
          streamText: true,
          cacheKey: `ai:translate:${task.threadId}:${latest}:${hash(task.language)}`,
          cacheTtlMs: SUMMARY_TTL_MS,
        };
      }
      return {
        system: translatePrompt(task.language, false),
        messages: [{ role: "user", content: `<text>\n${neutralizeTags(task.text ?? "")}\n</text>` }],
        effort: "low",
        streamText: true,
      };
    }
    case "translateParts": {
      const numbered = task.parts.map((p, i) => `[[${i + 1}]] ${neutralizeTags(p)}`).join("\n");
      return {
        system: translatePartsPrompt(task.language),
        messages: [{ role: "user", content: `<parts>\n${numbered}\n</parts>\n\nTranslate the ${task.parts.length} parts into ${task.language}.` }],
        effort: "low",
        streamText: true,
        worthKeeping: (raw) => partsComplete(task.parts, raw),
        smallParts: { parts: task.parts.map(neutralizeTags), language: task.language },
        cacheKey: `ai:parts:${createHash("sha256").update(JSON.stringify([task.language, task.parts])).digest("hex")}`,
        cacheTtlMs: SUMMARY_TTL_MS,
      };
    }
    case "ask": {
      const asked = await planAsk(task, ctx);
      return {
        ...asked.plan,
        citations: (out) => askCitationsFor(out, asked.hits),
      };
    }
    case "digest":
      return planDigest(ctx);
    case "summarizeBundle":
      return planBundleSummary(task.category, ctx);
    case "needsReply":
      return planNeedsReply(ctx);
  }
}
