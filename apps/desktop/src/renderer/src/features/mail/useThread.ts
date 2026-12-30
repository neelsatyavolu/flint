import { useEffect, useRef } from "react";
import type { Address, MessageView, ThreadDetail, ThreadId } from "@flint/core";
import { flint } from "../../lib/api";
import { useFlintQuery } from "../../lib/hooks";

const MAX_CACHED = 40;
const MAX_AGE_MS = 60_000;
const cache = new Map<ThreadId, { thread: ThreadDetail; at: number }>();
const inflight = new Map<ThreadId, Promise<ThreadDetail>>();
/** Bumped whenever mail changes for a thread, so a request started before the change cannot cache its older result. */
const generation = new Map<ThreadId, number>();
let allGeneration = 0;
let watching = false;

const generationOf = (id: ThreadId): number => allGeneration + (generation.get(id) ?? 0);

/** Drops cached copies when mail changes, so a prefetched thread never shows an outdated state for long. */
function watch(): void {
  if (watching) return;
  watching = true;
  flint.subscribe((e) => {
    if (e.type !== "mail_changed") return;
    if (e.threadIds.length === 0) {
      cache.clear();
      inflight.clear();
      allGeneration += 1;
    } else {
      for (const id of e.threadIds) {
        cache.delete(id);
        inflight.delete(id);
        generation.set(id, (generation.get(id) ?? 0) + 1);
      }
    }
  });
}

function remember(thread: ThreadDetail): void {
  cache.delete(thread.id);
  cache.set(thread.id, { thread, at: Date.now() });
  while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value as ThreadId);
}

/** The thread as last loaded, if recent. Lets the reader paint a thread the instant it is selected. */
export function peekThread(id: ThreadId): ThreadDetail | undefined {
  const hit = cache.get(id);
  return hit && Date.now() - hit.at < MAX_AGE_MS ? hit.thread : undefined;
}

/** Loads a thread; concurrent callers (a hover prefetch, then the click) share one request. */
export function loadThread(id: ThreadId): Promise<ThreadDetail> {
  watch();
  const pending = inflight.get(id);
  if (pending) return pending;
  const started = generationOf(id);
  const p: Promise<ThreadDetail> = flint.getThread(id).then(
    (t) => {
      // Only the request that is still current clears the entry and may cache; an invalidated one is left alone.
      if (inflight.get(id) === p) inflight.delete(id);
      if (generationOf(id) === started) remember(t);
      return t;
    },
    (err: unknown) => {
      if (inflight.get(id) === p) inflight.delete(id);
      throw err;
    },
  );
  inflight.set(id, p);
  return p;
}

/** Warms the cache for a thread the reader is likely to open next. Errors are ignored. */
export function prefetchThread(id: ThreadId): void {
  if (peekThread(id) || inflight.has(id)) return;
  void loadThread(id).catch(() => undefined);
}

function sameAddresses(a: Address[] | undefined, b: Address[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.name !== b[i]!.name || a[i]!.address !== b[i]!.address) return false;
  }
  return true;
}

function sameMessage(a: MessageView, b: MessageView): boolean {
  if (a === b) return true;
  if (
    a.id !== b.id ||
    a.accountId !== b.accountId ||
    a.threadId !== b.threadId ||
    a.messageId !== b.messageId ||
    a.subject !== b.subject ||
    a.date !== b.date ||
    a.seen !== b.seen ||
    a.pinned !== b.pinned ||
    a.isFromMe !== b.isFromMe ||
    a.snippet !== b.snippet ||
    a.bodyLoaded !== b.bodyLoaded ||
    a.remoteImages !== b.remoteImages ||
    a.safeImages !== b.safeImages ||
    a.hasTrackers !== b.hasTrackers ||
    a.html !== b.html ||
    a.text !== b.text
  ) {
    return false;
  }
  if (
    !sameAddresses(a.from, b.from) ||
    !sameAddresses(a.to, b.to) ||
    !sameAddresses(a.cc, b.cc) ||
    !sameAddresses(a.bcc, b.bcc) ||
    !sameAddresses(a.replyTo, b.replyTo)
  ) {
    return false;
  }
  const aa = a.attachments ?? [];
  const ba = b.attachments ?? [];
  if (aa.length !== ba.length) return false;
  for (let i = 0; i < aa.length; i++) {
    const x = aa[i]!;
    const y = ba[i]!;
    if (x.id !== y.id || x.filename !== y.filename || x.contentType !== y.contentType || x.size !== y.size || x.inline !== y.inline || x.contentId !== y.contentId) return false;
  }
  if (a.unsubscribe !== b.unsubscribe) {
    if (!a.unsubscribe || !b.unsubscribe) return false;
    if (a.unsubscribe.url !== b.unsubscribe.url || a.unsubscribe.mailto !== b.unsubscribe.mailto || a.unsubscribe.oneClick !== b.unsubscribe.oneClick) return false;
  }
  if (a.verificationCode !== b.verificationCode) {
    if (!a.verificationCode || !b.verificationCode) return false;
    if (
      a.verificationCode.id !== b.verificationCode.id ||
      a.verificationCode.code !== b.verificationCode.code ||
      a.verificationCode.service !== b.verificationCode.service ||
      a.verificationCode.expiresAt !== b.verificationCode.expiresAt ||
      a.verificationCode.used !== b.verificationCode.used
    ) {
      return false;
    }
  }
  if (a.receipt !== b.receipt) {
    if (!a.receipt || !b.receipt) return false;
    if (a.receipt.trackedId !== b.receipt.trackedId || a.receipt.sentAt !== b.receipt.sentAt || a.receipt.events.length !== b.receipt.events.length || a.receipt.recipients.length !== b.receipt.recipients.length) return false;
    if (JSON.stringify(a.receipt) !== JSON.stringify(b.receipt)) return false;
  }
  if (a.invite !== b.invite) {
    if (!a.invite || !b.invite) return false;
    if (a.invite.uid !== b.invite.uid || a.invite.state !== b.invite.state || a.invite.yourResponse !== b.invite.yourResponse || a.invite.start !== b.invite.start || a.invite.end !== b.invite.end || a.invite.title !== b.invite.title) return false;
    if (JSON.stringify(a.invite) !== JSON.stringify(b.invite)) return false;
  }
  return true;
}

/** Structural thread comparison avoiding JSON.stringify of large HTML/text bodies on every refetch. */
function sameThread(a: ThreadDetail, b: ThreadDetail): boolean {
  if (a === b) return true;
  const ad = a.draftIds ?? [];
  const bd = b.draftIds ?? [];
  const am = a.messages ?? [];
  const bm = b.messages ?? [];
  if (
    a.id !== b.id ||
    a.accountId !== b.accountId ||
    a.subject !== b.subject ||
    a.category !== b.category ||
    a.pinned !== b.pinned ||
    a.muted !== b.muted ||
    a.snoozedUntil !== b.snoozedUntil ||
    ad.length !== bd.length ||
    am.length !== bm.length ||
    JSON.stringify(a.serverDrafts) !== JSON.stringify(b.serverDrafts)
  ) {
    return false;
  }
  for (let i = 0; i < ad.length; i++) {
    if (ad[i] !== bd[i]) return false;
  }
  const ao = a.outgoing ?? [];
  const bo = b.outgoing ?? [];
  if (ao.length !== bo.length) return false;
  for (let i = 0; i < ao.length; i++) {
    if (ao[i]!.scheduledId !== bo[i]!.scheduledId || ao[i]!.draftId !== bo[i]!.draftId || ao[i]!.sendAt !== bo[i]!.sendAt || ao[i]!.status !== bo[i]!.status) return false;
  }
  for (let i = 0; i < am.length; i++) {
    if (!sameMessage(am[i]!, bm[i]!)) return false;
  }
  return true;
}

/**
 * The open thread. `thread` is undefined until the requested id has loaded (or a prefetched copy exists), so a
 * previous thread never shows under a new header. A prefetched copy paints at once and the fresh load replaces it
 * only when it differs, keeping the same object so nothing re-renders.
 */
export function useThread(id: ThreadId | null): { thread: ThreadDetail | undefined; error: Error | undefined; refetch: () => void } {
  const q = useFlintQuery((api) => (api === flint ? loadThread(id as ThreadId) : api.getThread(id as ThreadId)), [id], {
    enabled: id !== null,
    threadId: id ?? undefined,
    equals: sameThread,
  });
  const fresh = q.data && q.data.id === id ? q.data : undefined;
  const held = useRef<ThreadDetail | undefined>(undefined);
  const next = fresh ?? (id !== null ? peekThread(id) : undefined);
  if (next === undefined || held.current?.id !== next.id || (held.current !== next && !sameThread(held.current, next))) held.current = next;
  useEffect(() => {
    if (fresh) remember(fresh);
  }, [fresh]);
  return { thread: held.current && held.current.id === id ? held.current : undefined, error: id === null ? undefined : q.error, refetch: q.refetch };
}
