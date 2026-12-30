import { useEffect, useMemo, useState, type JSX } from "react";
import { Languages } from "lucide-react";
import { useStore } from "zustand";
import type { ThreadDetail } from "@flint/core";
import { useSettings } from "../../lib/hooks";
import { useOptionalAppCore } from "../../state/AppContext";
import { Button } from "../../ui/Button";
import { splitQuoted } from "../mail/quotedText";
import { useThread } from "../mail/useThread";
import { detectLanguage } from "./detectLanguage";
import { RunAnnouncer } from "./RunAnnouncer";
import { retryTranslation, showTranslation, startTranslation, stopTranslation, translateRest, translationStore } from "./translation";
import { userLanguage } from "./translateLanguage";
import { useUnfold } from "../../lib/motion/useUnfold";
import styles from "./ThreadTranslate.module.css";

/** Wait this long before reading the thread for language detection, so skimming costs nothing. */
export const TRANSLATE_PROBE_DELAY_MS = 400;
const SAMPLE_MESSAGES = 3;

/** What the people in the thread wrote, without quotes: the newest messages, newest first. */
export function languageSample(messages: { text: string | null; html: string | null; isFromMe: boolean }[]): string {
  return messages
    .filter((m) => !m.isFromMe)
    .slice(-SAMPLE_MESSAGES)
    .reverse()
    .map((m) => splitQuoted(m.text ?? (m.html ?? "").replace(/<style[\s\S]*?<\/style>|<[^>]+>/g, " ")).body)
    .join("\n\n");
}

/**
 * The line above a conversation in another language. The translation itself happens in the messages (see translation.ts);
 * this starts it, when the language is clear and automatic translation is on or when asked, and switches back to the original.
 */
export function ThreadTranslate({ threadId, thread: providedThread, staged = false }: { threadId: number; thread?: ThreadDetail; staged?: boolean }): JSX.Element | null {
  /** The thread that has been open long enough to look at. An id, so moving to another thread starts the wait again. */
  const [probedId, setProbedId] = useState<number | null>(null);
  const fetched = useThread(providedThread || staged || probedId !== threadId ? null : threadId);
  const thread = staged || probedId !== threadId ? undefined : (providedThread ?? fetched.thread);
  const app = useOptionalAppCore();
  const fallback = useSettings(app === null);
  const settings = app?.settings ?? fallback.settings;
  const state = useStore(translationStore);
  const target = userLanguage();

  useEffect(() => {
    if (staged) {
      setProbedId(null);
      return;
    }
    const timer = setTimeout(() => setProbedId(threadId), TRANSLATE_PROBE_DELAY_MS);
    return () => {
      clearTimeout(timer);
      stopTranslation();
    };
  }, [threadId, staged]);

  const detected = useMemo(() => (thread ? detectLanguage(languageSample(thread.messages)) : null), [thread]);
  const foreign = detected !== null && detected.name.toLowerCase() !== target.toLowerCase();
  const auto = foreign && detected.confident && settings?.ai.autoTranslate === true;
  useEffect(() => {
    if (auto) startTranslation(threadId, target, true);
  }, [auto, threadId, target]);

  if (!thread || !foreign) return null;

  const on = state.threadId === threadId;
  return <TranslateLine {...{ threadId, detected, target, on, state }} />;
}

function TranslateLine({ threadId, detected, target, on, state }: { threadId: number; detected: { name: string }; target: string; on: boolean; state: ReturnType<typeof translationStore.getState> }): JSX.Element {
  const ref = useUnfold<HTMLDivElement>();
  const working = on && (state.pending > 0 || !state.asked);
  const line = !on ? `This looks like ${detected.name}.`
    : !state.shown ? `Original in ${detected.name}`
    : working ? `Translating from ${detected.name}…`
    : state.failed ? "Some of this couldn't be translated."
    : state.held ? `Translated the first part from ${detected.name}`
    : `Translated from ${detected.name}`;
  return (
    <div ref={ref} className={styles.line}>
      <RunAnnouncer message={!on || !state.shown ? "" : working ? `Translating to ${target}` : state.failed ? "Couldn't translate everything" : "Translation ready"} />
      <Languages size={14} strokeWidth={1.6} aria-hidden />
      <span className={working && state.shown ? styles.working : undefined}>{line}</span>
      {!on ? <Button size="sm" variant="ghost" onClick={() => startTranslation(threadId, target)}>Translate to {target}</Button> : null}
      {on && state.shown && state.failed && !working ? <Button size="sm" variant="ghost" onClick={retryTranslation}>Try again</Button> : null}
      {on && state.shown && state.held && !state.failed && !working ? <Button size="sm" variant="ghost" onClick={translateRest}>Translate the rest</Button> : null}
      {on ? <Button size="sm" variant="ghost" onClick={() => showTranslation(!state.shown)}>{state.shown ? `Show in ${detected.name}` : `Show in ${target}`}</Button> : null}
    </div>
  );
}
