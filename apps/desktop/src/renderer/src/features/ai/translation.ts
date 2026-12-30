import { useEffect, useMemo, useState } from "react";
import { createStore, useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { AiChunk, MessageView, ThreadDetail } from "@flint/core";
import { flint } from "../../lib/api";
import { sameMarkers, type FrameTranslation, type WantPart } from "../../lib/frameTranslate";
import { splitQuoted } from "../mail/quotedText";
import { detectLanguage } from "./detectLanguage";

/**
 * Translates the open conversation where it stands: each message asks for its own pieces of text (a paragraph, a table
 * cell, a button) and puts the answers in their place. Pieces travel in batches, and what was translated is kept.
 */

const MAX_PARTS = 40;
const MAX_CHARS = 5000;
/** Longer pieces are left as they are; core refuses them. */
export const MAX_PART_CHARS = 12_000;
const MAX_RUNS = 3;
const MAX_CACHED = 4000;
/** The most text a conversation translates without being asked to; a very long one offers the rest. */
export const AUTO_CHARS = 40_000;

type Reply = Parameters<WantPart>[1];

export type TranslationState = {
  threadId: number | null;
  language: string;
  /** False while the reader looks at the original. */
  shown: boolean;
  /** True once a message has asked for its text; until then there is nothing to be finished with. */
  asked: boolean;
  pending: number;
  failed: boolean;
  /** Nobody asked for this translation, so it stops at AUTO_CHARS. */
  auto: boolean;
  /** Some text was left out for that reason. */
  held: boolean;
  /** Goes up on every retry, so messages ask again for what is missing. */
  attempt: number;
};

const idle: TranslationState = { threadId: null, language: "", shown: true, asked: false, pending: 0, failed: false, auto: false, held: false, attempt: 0 };
export const translationStore = createStore<TranslationState>(() => idle);

const cache = new Map<string, string>();
const waiting = new Map<string, Set<Reply>>();
let queue: string[] = [];
let runs = 0;
/** Text sent for this conversation so far. */
let spent = 0;
/** Goes up when the conversation changes, so what was asked for the last one is dropped. */
let generation = 0;
let flushTimer: ReturnType<typeof setTimeout> | null = null;

const cacheKey = (part: string) => `${translationStore.getState().language}\0${part}`;
const syncPending = () => translationStore.setState({ pending: waiting.size });

function remember(key: string, value: string): void {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value as string);
}

function answer(part: string, text: string | null): void {
  const replies = waiting.get(part);
  waiting.delete(part);
  replies?.forEach((reply) => reply(text));
}

/** The finished parts of a streamed answer, by number. The last one counts only once the stream is over. */
export function parseParts(text: string, done: boolean): Map<number, string> {
  const marks = [...text.matchAll(/^[ \t]*\[\[(\d+)\]\][ \t]?/gm)];
  const out = new Map<number, string>();
  marks.forEach((m, i) => {
    const next = marks[i + 1];
    if (!next && !done) return;
    const value = text.slice(m.index + m[0].length, next?.index).trim();
    if (value) out.set(Number(m[1]), value);
  });
  return out;
}

/** Ends every run in progress. */
const live = new Set<() => void>();

/** Runs one AI task and reports the text so far. Chunks can arrive before the run's id does, so those are held. */
function stream(task: Parameters<typeof flint.aiRun>[0], onText: (text: string, done: boolean) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    let id: string | null = null;
    let over = false;
    let text = "";
    const early: AiChunk[] = [];
    const end = (fn: () => void) => { over = true; unsubscribe(); live.delete(cancel); fn(); };
    const cancel = () => {
      if (id !== null) void flint.aiCancel(id).catch(() => undefined);
      end(() => reject(new Error("stopped")));
    };
    const take = (chunk: AiChunk) => {
      if (over || chunk.runId !== id) return;
      if (chunk.type === "text") onText((text += chunk.text), false);
      else if (chunk.type === "done") end(() => { onText(chunk.text || text, true); resolve(); });
      else if (chunk.type === "error") end(() => reject(new Error(chunk.message)));
    };
    const unsubscribe = flint.subscribe((e) => {
      if (e.type !== "ai") return;
      if (id === null) early.push(e.chunk);
      else take(e.chunk);
    });
    live.add(cancel);
    flint.aiRun(task).then(({ runId }) => {
      id = runId;
      if (over) void flint.aiCancel(runId).catch(() => undefined);
      else early.forEach(take);
    }, (err) => { if (!over) end(() => reject(err)); });
  });
}

function nextBatch(): string[] {
  let chars = 0;
  let n = 0;
  while (n < queue.length && n < MAX_PARTS && (n === 0 || chars + queue[n]!.length <= MAX_CHARS)) chars += queue[n++]!.length;
  const batch = queue.slice(0, n);
  queue = queue.slice(n);
  return batch.filter((part) => waiting.has(part));
}

async function run(batch: string[]): Promise<void> {
  const mine = generation;
  const { language } = translationStore.getState();
  const left = new Set(batch.keys());
  runs++;
  const settle = (text: string, done: boolean) => {
    for (const [n, value] of parseParts(text, done)) {
      const part = batch[n - 1];
      // One that lost its links or bold can't be put in place. It stays among what failed, so a retry asks for it again.
      if (part === undefined || !sameMarkers(part, value) || !left.delete(n - 1)) continue;
      remember(`${language}\0${part}`, value);
      if (mine === generation) answer(part, value);
    }
    if (mine === generation) syncPending();
  };
  try {
    await stream({ kind: "translateParts", parts: batch, language }, settle);
  } catch {
    // What is left counts as failed below; the reader offers to try again.
  }
  runs--;
  if (mine === generation) {
    for (const i of left) answer(batch[i]!, null);
    if (left.size) translationStore.setState({ failed: true });
    syncPending();
  }
  flush();
}

function flush(): void {
  while (runs < MAX_RUNS && queue.length) {
    const batch = nextBatch();
    if (batch.length) void run(batch);
  }
}

export const wantPart: WantPart = (part, reply) => {
  const known = cache.get(cacheKey(part));
  if (!translationStore.getState().asked) translationStore.setState({ asked: true });
  if (known !== undefined) {
    reply(known);
    return () => undefined;
  }
  const replies = waiting.get(part);
  if (!replies && translationStore.getState().auto && spent + part.length > AUTO_CHARS) {
    translationStore.setState({ held: true });
    reply(null);
    return () => undefined;
  }
  if (replies) replies.add(reply);
  else {
    spent += part.length;
    waiting.set(part, new Set([reply]));
    queue = [...queue, part];
    syncPending();
    // Every message of the conversation asks in the same moment, so wait for all of them and fill the batches.
    flushTimer ??= setTimeout(() => { flushTimer = null; flush(); }, 30);
  }
  return () => {
    const list = waiting.get(part);
    if (!list?.delete(reply) || list.size) return;
    waiting.delete(part);
    syncPending();
  };
};

/** `auto` for one nobody asked for. */
export function startTranslation(threadId: number, language: string, auto = false): void {
  const now = translationStore.getState();
  if (now.threadId === threadId && now.language === language) translationStore.setState({ shown: true });
  else {
    stopTranslation();
    translationStore.setState({ ...idle, threadId, language, auto });
  }
}

export const showTranslation = (shown: boolean): void => translationStore.setState({ shown });
export const retryTranslation = (): void => translationStore.setState((s) => ({ failed: false, attempt: s.attempt + 1 }));
export const translateRest = (): void => translationStore.setState((s) => ({ auto: false, held: false, attempt: s.attempt + 1 }));

export function stopTranslation(): void {
  generation++;
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  waiting.clear();
  queue = [];
  spent = 0;
  [...live].forEach((cancel) => cancel());
  translationStore.setState(idle);
}

const bodyText = (m: Pick<MessageView, "text" | "html">) =>
  splitQuoted(m.text ?? (m.html ?? "").replace(/<style[\s\S]*?<\/style>|<[^>]+>/g, " ")).body;

/** How to translate this message, or null when it stays as it is: no translation is on, or it is already in the reader's language. */
export function useMessageTranslation(message: MessageView): FrameTranslation | null {
  const language = useStore(translationStore, (s) => (s.threadId === message.threadId ? s.language : null));
  const shown = useStore(translationStore, (s) => s.shown);
  const attempt = useStore(translationStore, (s) => s.attempt);
  const { text, html, isFromMe } = message;
  const wanted = useMemo(() => {
    if (language === null) return false;
    const found = detectLanguage(bodyText({ text, html }));
    return found ? found.name.toLowerCase() !== language.toLowerCase() : !isFromMe;
  }, [language, text, html, isFromMe]);
  return useMemo(() => (wanted && language !== null ? { shown, attempt, language, want: wantPart } : null), [wanted, shown, attempt, language]);
}

/** The subject goes with the conversation: translated whenever that is on. A subject already in the reader's language comes back unchanged. */
export function useSubjectTranslation(thread: Pick<ThreadDetail, "id">): FrameTranslation | null {
  const on = useStore(translationStore, (s) => s.threadId === thread.id);
  const { shown, attempt, language } = useStore(translationStore, useShallow((s) => ({ shown: s.shown, attempt: s.attempt, language: s.language })));
  return useMemo(() => (on ? { shown, attempt, language, want: wantPart } : null), [on, shown, attempt, language]);
}

/** Each text with its translation, or null until it is there (and while the original is shown). */
export function useTranslatedTexts(texts: string[], translation: FrameTranslation | null): (string | null)[] {
  const [found, setFound] = useState<ReadonlyMap<string, string>>(new Map());
  const key = texts.join("\0");
  const want = translation?.want;
  const attempt = translation?.attempt;
  const language = translation?.language;
  useEffect(() => setFound(new Map()), [key, language]);
  useEffect(() => {
    if (!want) return;
    const stops = [...new Set(key.split("\0"))].filter((t) => /\p{L}/u.test(t) && t.length <= MAX_PART_CHARS)
      .map((t) => want(t, (value) => { if (value !== null) setFound((m) => new Map(m).set(t, value)); }));
    return () => stops.forEach((stop) => stop());
  }, [key, want, attempt, language]);
  return texts.map((t) => (translation?.shown ? found.get(t) ?? null : null));
}
