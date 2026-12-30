import { logger } from "../log";
import type { FetchPriority } from "../mail/sync/accountSync";
import type { Store } from "../store";
import type { AccountId, MessageRowId } from "../types";
import type { SyncManager } from "./syncManager";

const log = logger("service.bodies");
const PARALLEL = 4;
/** How long one body fetch may hold up the others waiting behind it; the fetch itself carries on and lands in the store. */
export const BODY_FETCH_TIMEOUT_MS = 8_000;

export type EnsureBodiesOptions = {
  timeoutMs?: number;
  priority?: FetchPriority;
};

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
    timer.unref();
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Downloads the bodies of messages that only have headers locally. Messages are grouped by account so
 * one IMAP connection is not contended by multiple parallel mailbox lock waiters (nor timed out while
 * waiting behind an earlier message on the same connection), while distinct accounts run concurrently.
 * Failures (offline, message gone) are logged and skipped: the caller shows what it has.
 */
export async function ensureBodies(
  store: Store,
  syncs: SyncManager,
  messageIds: MessageRowId[],
  timeoutMsOrOpts: number | EnsureBodiesOptions = BODY_FETCH_TIMEOUT_MS,
): Promise<void> {
  const timeoutMs = typeof timeoutMsOrOpts === "number" ? timeoutMsOrOpts : (timeoutMsOrOpts.timeoutMs ?? BODY_FETCH_TIMEOUT_MS);
  const priority = typeof timeoutMsOrOpts === "number" ? undefined : timeoutMsOrOpts.priority;

  const byAccount = new Map<AccountId, MessageRowId[]>();
  const seen = new Set<MessageRowId>();
  for (const id of messageIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const m = store.getMessage(id);
    if (!m || m.bodyLoaded) continue;
    const list = byAccount.get(m.accountId);
    if (list) list.push(m.id);
    else byAccount.set(m.accountId, [m.id]);
  }
  if (byAccount.size === 0) return;

  const accounts = [...byAccount.entries()];
  const worker = async (): Promise<void> => {
    for (let entry = accounts.shift(); entry; entry = accounts.shift()) {
      const [accountId, ids] = entry;
      const sync = syncs.get(accountId);
      for (const messageId of ids) {
        try {
          const fetching = priority ? sync.fetchBody(messageId, { priority }) : sync.fetchBody(messageId);
          fetching.catch(() => undefined);
          await withTimeout(fetching, timeoutMs);
        } catch (error) {
          log.warn("could not load a message body", { messageId, reason: (error as Error).message });
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, accounts.length) }, worker));
}
