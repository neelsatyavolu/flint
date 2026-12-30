import { useEffect, useMemo, useState, type JSX } from "react";
import { ChevronDown, ChevronRight, Languages } from "lucide-react";
import type { ThreadDetail } from "@flint/core";
import { useSettings } from "../../lib/hooks";
import { useOptionalAppCore } from "../../state/AppContext";
import { Button } from "../../ui/Button";
import { Skeleton } from "../../ui/Skeleton";
import { splitQuoted } from "../mail/quotedText";
import { useThread } from "../mail/useThread";
import { detectLanguage } from "./detectLanguage";
import { ProseText } from "./ProseText";
import { RunAnnouncer, runAnnouncement } from "./RunAnnouncer";
import { userLanguage } from "./translateLanguage";
import { isBusy } from "./aiRun";
import { useAiRun } from "./useAiRun";
import styles from "./ThreadTranslate.module.css";

/** Wait this long before reading the thread for language detection, so skimming costs nothing. */
export const TRANSLATE_PROBE_DELAY_MS = 400;
const SAMPLE_MESSAGES = 3;
const MAX_CACHE = 80;
const cache = new Map<string, string>();
function cacheTranslation(key: string, value: string): void {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value as string);
}

/** What the people in the thread wrote, without quotes: the newest messages, newest first. */
export function languageSample(messages: { text: string | null; html: string | null; isFromMe: boolean }[]): string {
  return messages
    .filter((m) => !m.isFromMe)
    .slice(-SAMPLE_MESSAGES)
    .reverse()
    .map((m) => splitQuoted(m.text ?? (m.html ?? "").replace(/<style[\s\S]*?<\/style>|<[^>]+>/g, " ")).body)
    .join("\n\n");
}

/** The translation keeps From/Date lines and --- separators; show the separators as blank lines. */
const readable = (text: string): string => text.replace(/^\s*-{3,}\s*$/gm, "");

/**
 * Translates the open thread when it is clearly in another language than the user's, and offers to when it only
 * looks to be, or when automatic translation is off.
 * Renders nothing otherwise. The translation streams in above the messages and can be hidden.
 */
export function ThreadTranslate({ threadId, thread: providedThread, staged = false }: { threadId: number; thread?: ThreadDetail; staged?: boolean }): JSX.Element | null {
  /** The thread that has been open long enough to look at. An id, so moving to another thread starts the wait again. */
  const [probedId, setProbedId] = useState<number | null>(null);
  const fetched = useThread(providedThread || staged || probedId !== threadId ? null : threadId);
  const thread = staged || probedId !== threadId ? undefined : (providedThread ?? fetched.thread);
  const app = useOptionalAppCore();
  const fallback = useSettings(app === null);
  const settings = app?.settings ?? fallback.settings;
  const { state, start, reset } = useAiRun();
  const [open, setOpen] = useState(true);
  const [requested, setRequested] = useState<string | null>(null);
  const target = userLanguage();

  useEffect(() => {
    setRequested(null);
    setOpen(true);
    reset();
    if (staged) {
      setProbedId(null);
      return;
    }
    const timer = setTimeout(() => setProbedId(threadId), TRANSLATE_PROBE_DELAY_MS);
    return () => clearTimeout(timer);
    // reset is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId, staged]);

  const detected = useMemo(() => (thread ? detectLanguage(languageSample(thread.messages)) : null), [thread]);
  const cacheKey = thread ? `${threadId}:${thread.messages.length}:${target}` : "";
  const cached = cache.get(cacheKey);

  useEffect(() => {
    if (state.status === "done" && state.text.trim() && cacheKey && requested === cacheKey) cacheTranslation(cacheKey, state.text);
  }, [state.status, state.text, cacheKey, requested]);

  const foreign = detected !== null && detected.name.toLowerCase() !== target.toLowerCase();
  const translate = () => {
    setRequested(cacheKey);
    setOpen(true);
    if (!cached) void start({ kind: "translate", threadId, language: target });
  };

  const auto = foreign && detected.confident && settings?.ai.autoTranslate === true;
  useEffect(() => {
    // Once per thread and newest message: a failure waits for the button.
    if (auto && requested !== cacheKey) translate();
    // translate is rebuilt every render from the values listed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, cacheKey]);

  if (!thread || !foreign) return null;

  const shown = requested === cacheKey ? (cached ?? state.text) : cached;
  const busy = isBusy(state);
  const working = busy && requested === cacheKey;

  // First in both branches, so React keeps the same live region when the offer turns into the translation.
  const announcer = (
    <RunAnnouncer message={requested === cacheKey ? runAnnouncement(state, { busy: `Translating to ${target}`, done: "Translation ready", error: "Couldn't translate" }) : ""} />
  );

  if (shown === undefined || shown === "") {
    return (
      <>
      {announcer}
      <div className={styles.offer}>
        <Languages size={14} strokeWidth={1.5} aria-hidden />
        <span className={`t-body ${styles.hint}`}>{working ? `Translating from ${detected.name}` : `This looks like ${detected.name}.`}</span>
        {working ? null : <Button size="sm" variant="ghost" onClick={translate} disabled={busy}>Translate to {target}</Button>}
        {state.status === "error" && requested === cacheKey ? <span className={`t-body ${styles.hint}`}>Couldn't translate. Try again.</span> : null}
        {working ? <Skeleton width={120} height={12} /> : null}
      </div>
      </>
    );
  }

  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <>
    {announcer}
    <section className={styles.block} aria-label={`Translation to ${target}`}>
      <div className={styles.head}>
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}>
          <Chevron size={12} strokeWidth={1.5} aria-hidden />
          <span className="t-label">Translation · {detected.name} to {target}</span>
        </button>
      </div>
      {open ? (
        <div className={styles.text}>
          <ProseText text={readable(shown)} />
          {busy ? <span className={styles.caret} aria-hidden /> : null}
        </div>
      ) : null}
    </section>
    </>
  );
}
