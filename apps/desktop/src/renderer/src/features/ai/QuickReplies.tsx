import { useEffect, useMemo, type JSX } from "react";
import { useSettings } from "../../lib/hooks";
import { useOptionalAppCore } from "../../state/AppContext";
import { useInlineReply } from "../../state/inlineReply";
import { Skeleton } from "../../ui/Skeleton";
import { parseQuickReplies } from "./quickRepliesParse";
import { useAiAvailability, useAiRun } from "./useAiRun";
import { isBusy } from "./aiRun";
import styles from "./QuickReplies.module.css";

/** A thread must stay open this long before a model call starts, so skimming with j/k costs nothing. */
export const QUICK_REPLIES_DWELL_MS = 1500;

const MAX_CACHE = 80;
const cache = new Map<string, string[]>();
function cacheReplies(key: string, value: string[]): void {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value as string);
}

type Props = {
  threadId: number;
  cacheKey?: string;
  /** The message the reply answers. With it, picking an option opens the docked reply seeded with the text. */
  messageId?: number;
  onPick?: (text: string) => void;
  staged?: boolean;
};

/** Three short reply options for the last message. `cacheKey` must change when the newest message does. Clicking one opens the docked reply with its text. */
export function QuickReplies({ threadId, cacheKey: key, messageId, onPick, staged = false }: Props): JSX.Element | null {
  const cacheKey = key ?? String(threadId);
  const ai = useAiAvailability();
  const app = useOptionalAppCore();
  const fallback = useSettings(app === null);
  const settings = app?.settings ?? fallback.settings;
  const { state, start, reset } = useAiRun();
  const wanted = ai.ready && settings !== undefined && settings.ai.smartReplies !== false;
  const cached = cache.get(cacheKey);
  const openedWithReplies = useMemo(() => cache.has(cacheKey), [cacheKey]);

  useEffect(() => {
    reset();
    if (staged || !wanted || cache.has(cacheKey)) return;
    const timer = setTimeout(() => void start({ kind: "quickReplies", threadId }), QUICK_REPLIES_DWELL_MS);
    return () => clearTimeout(timer);
    // start and reset are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey, wanted, staged]);

  const parsed = state.status === "done" ? parseQuickReplies(state.text) : [];
  useEffect(() => {
    if (parsed.length) cacheReplies(cacheKey, parsed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.status, state.text]);

  const pick = (text: string) => {
    if (messageId !== undefined) useInlineReply.getState().open({ threadId, messageId, mode: "reply", seedText: text });
    onPick?.(text);
  };

  if (!wanted || state.status === "error") return null;
  const replies = cached ?? parsed;
  if (replies.length === 0) {
    // Nothing shows while the thread is only being skimmed; placeholders appear once the model is actually asked.
    return !isBusy(state) ? null : (
      <div className={styles.row} aria-busy="true" aria-label="Loading quick replies">
        <Skeleton width={120} height={28} />
        <Skeleton width={120} height={28} />
        <Skeleton width={120} height={28} />
      </div>
    );
  }
  return (
    <div className={openedWithReplies ? styles.row : `${styles.row} ${styles.arrive}`} role="group" aria-label="Quick replies">
      {replies.map((r) => (
        <button key={r} type="button" className={styles.chip} title={r} onClick={() => pick(r)}>{r}</button>
      ))}
    </div>
  );
}
