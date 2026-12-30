import { useEffect, useLayoutEffect, useMemo, useRef, useState, type JSX } from "react";
import { Sparkles } from "lucide-react";
import clsx from "clsx";
import type { ThreadDetail } from "@flint/core";
import { useSettings } from "../../lib/hooks";
import { useOptionalAppCore } from "../../state/AppContext";
import { Button } from "../../ui/Button";
import { Skeleton } from "../../ui/Skeleton";
import { ProseText } from "./ProseText";
import { RunAnnouncer, runAnnouncement } from "./RunAnnouncer";
import { ThreadTranslate } from "./ThreadTranslate";
import { useAiAvailability, useAiRun } from "./useAiRun";
import { isBusy } from "./aiRun";
import { readStored, writeStored } from "../../lib/storage";
import styles from "./ThreadSummary.module.css";

type Props = { threadId: number; messageCount: number; wordCount: number; thread?: ThreadDetail; staged?: boolean };

/** Wait briefly before starting a summary run so rapid j/k navigation never kicks off wasted LLM calls. */
export const SUMMARY_DWELL_MS = 500;
const MAX_CACHE = 80;
const cache = new Map<string, string>();
function cacheSummary(key: string, value: string): void {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value as string);
}
/** Whether summaries were on the last time we knew. A new thread reserves the summary's space from this while availability reloads. */
const WANTED_KEY = "flint.summaries";
let lastWanted = readStored(WANTED_KEY) === "1";
/**
 * A summary shows only where it saves reading: a real back and forth, or one long mail from a person. Newsletters,
 * receipts and other bulk mail are skimmed faster than their summary, so they never get one.
 */
export const needsSummary = (messageCount: number, wordCount: number, bulk = false): boolean => !bulk && ((messageCount >= 4 && wordCount >= 250) || wordCount >= 500);
const isBulk = (thread: ThreadDetail | undefined): boolean => thread !== undefined && (thread.category !== "people" || thread.messages.some((m) => m.unsubscribe !== null && !m.isFromMe));

/** Streams and shows the thread summary. The backend caches by thread and latest message; this cache just spares a re-stream while navigating. */
export function ThreadSummary({ threadId, messageCount, wordCount, thread, staged = false }: Props): JSX.Element | null {
  const ai = useAiAvailability();
  const app = useOptionalAppCore();
  const fallback = useSettings(app === null);
  const settings = app?.settings ?? fallback.settings;
  const { state, start, reset } = useAiRun();
  const [open, setOpen] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const cacheKey = `${threadId}:${messageCount}`;
  const [cached, setCached] = useState<string | undefined>(() => cache.get(cacheKey));
  /** Known before the summary is written, so only one that arrives while the thread is open fades in. */
  const openedWithSummary = useMemo(() => cache.has(cacheKey), [cacheKey]);

  const resolved = !ai.loading && settings !== undefined;
  const enabled = resolved ? ai.ready && settings?.ai.autoSummarize !== false : lastWanted;
  const wanted = needsSummary(messageCount, wordCount, isBulk(thread)) && enabled;
  useEffect(() => {
    if (!resolved) return;
    lastWanted = ai.ready && settings?.ai.autoSummarize !== false;
    writeStored(WANTED_KEY, lastWanted ? "1" : "0");
  }, [resolved, ai.ready, settings?.ai.autoSummarize]);

  useEffect(() => {
    const hit = cache.get(cacheKey);
    setCached(hit);
    setOpen(false);
    reset();
    if (staged || !wanted || !resolved || hit) return;
    const timer = setTimeout(() => void start({ kind: "summarize", threadId }), SUMMARY_DWELL_MS);
    return () => clearTimeout(timer);
    // start and reset are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey, wanted, resolved, staged]);

  useEffect(() => {
    if (state.status === "done" && state.text.trim()) {
      cacheSummary(cacheKey, state.text);
      setCached(state.text);
    }
  }, [state.status, state.text, cacheKey]);

  // Two lines are always reserved, so the summary never moves the messages when it lands. "More" shows only when it hides something.
  const textRef = useRef<HTMLDivElement>(null);
  // The summary appears whole once it is written. Streaming it line by line would push the messages down every few frames.
  const text = cached ?? (isBusy(state) ? "" : state.text);
  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el || open) return;
    const check = () => setOverflows(el.scrollHeight > el.clientHeight + 1);
    check();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, open]);

  const translate = ai.ready ? <ThreadTranslate threadId={threadId} thread={thread} staged={staged} /> : null;
  if (!wanted) return translate;

  return (
    <>
    <section className={styles.summary} aria-label="Thread summary">
      <RunAnnouncer message={runAnnouncement(state, { busy: "Summarizing this thread", done: "Summary ready", error: "Couldn't summarize this thread" })} />
      <Sparkles size={15} strokeWidth={1.6} className={styles.glyph} aria-hidden />
      {state.status === "error" && !cached ? (
        <div className={`t-body ${styles.error}`}>
          <span>Couldn't summarize this thread.</span>
          <Button size="sm" variant="ghost" onClick={() => void start({ kind: "summarize", threadId })}>Try again</Button>
        </div>
      ) : text ? (
        <>
          <div className={clsx(styles.text, !open && styles.clamped, !openedWithSummary && styles.arrive)} ref={textRef}>
            <ProseText text={text} className={styles.prose} />
          </div>
          {overflows || open ? (
            <button type="button" className={styles.more} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Less" : "More"}</button>
          ) : null}
        </>
      ) : (
        <div className={styles.lines} aria-busy="true">
          <Skeleton height={12} width="92%" />
          <Skeleton height={12} width="64%" />
          {state.note ? <span className="sr-only">{state.note}</span> : null}
        </div>
      )}
    </section>
    {translate}
    </>
  );
}
