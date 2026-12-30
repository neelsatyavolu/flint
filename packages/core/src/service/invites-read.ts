// Reading side of calendar invitations: parse on demand, merge with the user's response and the other versions of the
// event, and shape the message view, the thread-row chip and the upcoming list. Sending (RSVP) lives in invites-google/-imip.
import { INVITE_PARSER_VERSION, type StoredInvite } from "../calendar/contracts";
import { MAX_ICS_BYTES, decodeIcs, isCalendarAttachment, ownAddressesOf, parseAndStore } from "../calendar/capture";
import { allDayToday, mergeInvite } from "../calendar/merge";
import { localZone } from "../calendar/zones";
import { logger } from "../log";
import { resolveRoute } from "./calendarRouting";
import type { AccountId, Invite, InviteChip, InviteListItem, MessageRowId, MessageView, ThreadId } from "../types";
import { FlintError } from "../types";
import type { ServiceContext } from "./context";

const log = logger("service.invites");
/** How long opening a thread waits for calendar parts to download before showing the card later. */
export const INVITE_WAIT_MS = 1_500;

const INVITE_CACHE_TTL_MS = 10_000;
const MERGED_CACHE_MAX = 300;
const CHIPS_CACHE_MAX = 100;

type MergedEntry = { value: Invite; at: number; expiresAt: number; changes: number };
type ChipsEntry = { value: Map<ThreadId, InviteChip>; at: number; expiresAt: number; changes: number };

export type InviteRuntimeState = {
  inflight: Map<MessageRowId, Promise<StoredInvite | null>>;
  mergedCache: Map<string, MergedEntry>;
  chipsCache: Map<string, ChipsEntry>;
};

export function createInviteState(): InviteRuntimeState {
  return { inflight: new Map(), mergedCache: new Map(), chipsCache: new Map() };
}

const fallbackState = new WeakMap<ServiceContext, InviteRuntimeState>();
const dbChangeReader = new WeakMap<object, () => number>();

function runtimeState(ctx: ServiceContext): InviteRuntimeState {
  if (ctx.inviteState) return ctx.inviteState;
  let state = fallbackState.get(ctx);
  if (!state) {
    state = createInviteState();
    fallbackState.set(ctx, state);
  }
  return state;
}

/** O(1) SQLite write counter for instant cache invalidation on any DB mutation (rsvp, trash, parseAndStore, account update). */
function dbChanges(ctx: ServiceContext): number {
  const db = ctx.store?.db;
  if (!db || typeof db.prepare !== "function") return -1;
  let read = dbChangeReader.get(db);
  if (!read) {
    const stmt = db.prepare("SELECT total_changes() AS n");
    read = () => (stmt.get() as { n: number } | undefined)?.n ?? -1;
    dbChangeReader.set(db, read);
  }
  try {
    return read();
  } catch {
    return -1;
  }
}

export function invalidateInviteCache(ctx: ServiceContext): void {
  const state = runtimeState(ctx);
  state.mergedCache.clear();
  state.chipsCache.clear();
}

export function clearInviteState(ctx: ServiceContext): void {
  const state = runtimeState(ctx);
  state.inflight.clear();
  state.mergedCache.clear();
  state.chipsCache.clear();
}

function lruSet<V>(map: Map<string, V>, key: string, value: V, max: number): void {
  if (map.has(key)) map.delete(key);
  else if (map.size >= max) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

function emitCoalescedMailChanged(ctx: ServiceContext, items: Iterable<{ accountId: AccountId; threadId: ThreadId }>): void {
  const byAccount = new Map<AccountId, Set<ThreadId>>();
  for (const { accountId, threadId } of items) {
    let threads = byAccount.get(accountId);
    if (!threads) {
      threads = new Set();
      byAccount.set(accountId, threads);
    }
    threads.add(threadId);
  }
  for (const [accountId, threads] of byAccount) {
    ctx.emit({ type: "mail_changed", accountId, threadIds: [...threads] });
  }
}

/** Re-reads a stored invite with the current parser when it was written by an older one. */
function refreshed(ctx: ServiceContext, stored: StoredInvite): StoredInvite {
  if (stored.parserVersion >= INVITE_PARSER_VERSION) return stored;
  const account = ctx.store.getAccount(stored.accountId);
  if (!account) return stored;
  return parseAndStore(stored.ics, { store: ctx.store, accountId: stored.accountId, messageId: stored.messageId, ownAddresses: ownAddressesOf(account), now: ctx.now() }) ?? stored;
}

async function downloadAndParse(ctx: ServiceContext, messageId: MessageRowId, background = false): Promise<StoredInvite | null> {
  const { store } = ctx;
  const message = store.getMessage(messageId);
  const account = message ? store.getAccount(message.accountId) : null;
  if (!message || !account) return null;
  const parts = store.calendarAttachments(messageId).filter((p) => p.size <= MAX_ICS_BYTES).slice(0, 3);
  for (const part of parts) {
    let data: Buffer;
    try {
      const sync = ctx.syncs.get(message.accountId);
      data = background ? await sync.fetchAttachment(part.id, { priority: "background" }) : await sync.fetchAttachment(part.id);
    } catch (error) {
      log.debug("could not download a calendar part", { messageId, reason: (error as Error).message });
      return null; // not marked as scanned: try again next time
    }
    const parsed = parseAndStore(decodeIcs(data), { store, accountId: message.accountId, messageId, ownAddresses: ownAddressesOf(account), now: ctx.now() });
    if (parsed) {
      invalidateInviteCache(ctx);
      return parsed;
    }
  }
  store.markInviteChecked([messageId]);
  return null;
}

/** The stored invite of a message, parsing it first (downloading the calendar part) when it has not been looked at. */
export function ensureInvite(ctx: ServiceContext, messageId: MessageRowId, opts?: { background?: boolean }): Promise<StoredInvite | null> {
  const stored = ctx.store.getStoredInvite(messageId);
  if (stored) return Promise.resolve(refreshed(ctx, stored));
  if (ctx.store.isInviteChecked(messageId)) return Promise.resolve(null);
  const { inflight } = runtimeState(ctx);
  let work = inflight.get(messageId);
  if (!work) {
    work = downloadAndParse(ctx, messageId, opts?.background === true).finally(() => inflight.delete(messageId));
    inflight.set(messageId, work);
  }
  return work;
}

/**
 * Makes sure the messages that carry a calendar part have their invite parsed. The UI waits a moment (INVITE_WAIT_MS) and
 * hears about the rest through mail_changed; agents wait for all of it.
 */
export async function ensureInvitesFor(ctx: ServiceContext, messages: readonly Pick<MessageView, "id" | "attachments" | "accountId" | "threadId">[]): Promise<void> {
  const todo = messages.filter((m) => m.attachments.some(isCalendarAttachment) && !ctx.store.getStoredInvite(m.id) && !ctx.store.isInviteChecked(m.id));
  if (todo.length === 0) return;
  const work = Promise.all(todo.map((m) => ensureInvite(ctx, m.id).catch(() => null)));
  if (ctx.caller()) { await work; return; }
  let timer: NodeJS.Timeout | undefined;
  const settled = await Promise.race([
    work.then(() => true),
    new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), INVITE_WAIT_MS); timer.unref(); }),
  ]);
  clearTimeout(timer);
  if (!settled) {
    void work.then(() => emitCoalescedMailChanged(ctx, todo));
  }
}

/** Merges a stored invite with its other versions and the user's answer. Synchronous: everything is local. */
export function mergedInvite(ctx: ServiceContext, stored: StoredInvite): Invite {
  const now = ctx.now();
  const changes = dbChanges(ctx);
  const state = runtimeState(ctx);
  const recKey = stored.invite.recurrenceId ?? "";
  const cacheKey = `${stored.accountId}|${stored.messageId}|${stored.invite.uid}|${recKey}|${stored.parserVersion}`;
  if (changes >= 0) {
    const hit = state.mergedCache.get(cacheKey);
    if (hit && hit.changes === changes && now >= hit.at && now < hit.expiresAt) {
      state.mergedCache.delete(cacheKey);
      state.mergedCache.set(cacheKey, hit);
      return hit.value;
    }
  }
  const { store } = ctx;
  const account = store.requireAccount(stored.accountId);
  const versions = store.invitesForEvent(stored.accountId, stored.invite.uid, recKey);
  if (!versions.some((v) => v.messageId === stored.messageId)) versions.push(stored);
  const response = store.getResponse(stored.accountId, stored.invite.uid, recKey) ?? (recKey ? store.getResponse(stored.accountId, stored.invite.uid, "") : null);
  const route = resolveRoute(store, account, stored.invite);
  const calendarVia = route.kind === "caldav" ? "caldav" : route.kind === "google" && route.via === "calendar" ? "google-calendar" : null;
  const value = mergeInvite({ stored, versions, response }, { now, ownAddresses: ownAddressesOf(account), account, calendarVia });
  if (changes >= 0) {
    const expiresAt = Math.min(now + INVITE_CACHE_TTL_MS, value.end > now ? value.end : now + INVITE_CACHE_TTL_MS);
    lruSet(state.mergedCache, cacheKey, { value, at: now, expiresAt, changes }, MERGED_CACHE_MAX);
  }
  return value;
}

/** The merged invite for a message from what is already stored (no download). Null when the message has none. */
export function inviteFromStore(ctx: ServiceContext, messageId: MessageRowId): Invite | null {
  const stored = ctx.store.getStoredInvite(messageId);
  return stored ? mergedInvite(ctx, refreshed(ctx, stored)) : null;
}

/** FlintApi.getInvite. */
export async function getInvite(ctx: ServiceContext, messageId: MessageRowId): Promise<Invite | null> {
  if (!ctx.store.getMessage(messageId)) throw new FlintError("not_found", "That message no longer exists.");
  const stored = await ensureInvite(ctx, messageId);
  return stored ? mergedInvite(ctx, stored) : null;
}

/** Adds the invite to a message view when the message has one stored. */
export function withInvite(ctx: ServiceContext, view: MessageView): MessageView {
  const invite = inviteFromStore(ctx, view.id);
  return invite ? { ...view, invite } : view;
}

// ---------- thread row chip ----------

export const chipOf = (invite: Invite, messageId: MessageRowId): InviteChip => ({
  uid: invite.uid, method: invite.method, title: invite.title, start: invite.start, end: invite.end, allDay: invite.allDay,
  startDate: invite.startDate, state: invite.state, yourResponse: invite.yourResponse,
  organizerName: invite.reply ? invite.reply.from.name || invite.reply.from.address : invite.organizer ? invite.organizer.name || invite.organizer.address : null,
  messageId,
});

/** How much a chip matters on a row: a coming invite beats a reply or counter, which beat anything finished. */
const weight = (state: Invite["state"]): number => (state === "new" || state === "updated" ? 3 : state === "reply" || state === "counter" ? 2 : state === "superseded" ? 0 : 1);

/** The one invitation per thread that the row shows. Threads with none are absent from the map. */
export function chipsForThreads(ctx: ServiceContext, threadIds: readonly ThreadId[]): Map<ThreadId, InviteChip> {
  const out = new Map<ThreadId, InviteChip>();
  if (threadIds.length === 0) return out;
  const now = ctx.now();
  const changes = dbChanges(ctx);
  const state = runtimeState(ctx);
  const cacheKey = threadIds.join(",");
  if (changes >= 0) {
    const hit = state.chipsCache.get(cacheKey);
    if (hit && hit.changes === changes && now >= hit.at && now < hit.expiresAt) {
      state.chipsCache.delete(cacheKey);
      state.chipsCache.set(cacheKey, hit);
      return new Map(hit.value);
    }
  }
  const best = new Map<ThreadId, { chip: InviteChip; score: number; date: number }>();
  let soonestEnd = now + INVITE_CACHE_TTL_MS;
  for (const row of ctx.store.invitesForThreads([...threadIds])) {
    let invite: Invite;
    try {
      invite = mergedInvite(ctx, refreshed(ctx, row));
    } catch (error) {
      log.debug("skipped an invite for the thread chip", { messageId: row.messageId, reason: (error as Error).message });
      continue;
    }
    if (invite.end > now && invite.end < soonestEnd) soonestEnd = invite.end;
    const score = weight(invite.state);
    const current = best.get(row.threadId);
    const sooner = current !== undefined && score === 3 && current.score === 3 && invite.start < current.chip.start;
    const better = !current || score > current.score || sooner || (score === current.score && score < 3 && row.messageDate >= current.date);
    if (better) best.set(row.threadId, { chip: chipOf(invite, row.messageId), score, date: row.messageDate });
  }
  for (const [id, b] of best) out.set(id, b.chip);
  if (changes >= 0) {
    lruSet(state.chipsCache, cacheKey, { value: new Map(out), at: now, expiresAt: soonestEnd, changes }, CHIPS_CACHE_MAX);
  }
  return out;
}

// ---------- upcoming list ----------

const DEFAULT_LIST = 50;

/** FlintApi.listInvites: coming invitations (new or updated, newest version per event), soonest first. */
export async function listInvites(ctx: ServiceContext, opts: { accountId?: AccountId; from?: number; to?: number; limit?: number } = {}): Promise<InviteListItem[]> {
  const from = opts.from ?? ctx.now();
  const limit = Math.max(1, Math.min(opts.limit ?? DEFAULT_LIST, 200));
  const rows = ctx.store.upcomingInvites({ ...(opts.accountId ? { accountId: opts.accountId } : {}), from, to: opts.to ?? null, limit: limit * 4 + 50 });
  const items: InviteListItem[] = [];
  for (const row of rows) {
    const message = ctx.store.getMessage(row.messageId);
    if (!message) continue;
    const invite = mergedInvite(ctx, refreshed(ctx, row));
    if (invite.state !== "new" && invite.state !== "updated") continue;
    if ((invite.allDay ? invite.end <= allDayToday(from, localZone()) : invite.end < from) || (opts.to !== undefined && invite.start >= opts.to)) continue;
    items.push({ threadId: message.threadId, accountId: row.accountId, subject: message.subject, invite: chipOf(invite, row.messageId) });
  }
  items.sort((a, b) => a.invite.start - b.invite.start || a.invite.messageId - b.invite.messageId);
  return items.slice(0, limit);
}

// ---------- catch-up for older mail ----------

const BACKFILL_BATCH = 25;
/** A message whose download failed is left alone this long, so a few unreachable ones cannot starve older mail. */
const BACKFILL_RETRY_MS = 6 * 60 * 60 * 1000;
const BACKFILL_SCAN = 500;

/**
 * Parses the invitations of mail that arrived before this feature or whose body was never fetched, newest first. Messages that
 * cannot be downloaded now stay unscanned and are tried again after BACKFILL_RETRY_MS, while older messages go ahead of them.
 * Returns how many invitations were found.
 */
export async function backfillInvites(ctx: ServiceContext, maxMessages = BACKFILL_BATCH): Promise<number> {
  let found = 0;
  const touched = new Map<ThreadId, AccountId>();
  const triedKey = (id: MessageRowId): string => `inviteBackfillTried:${id}`;
  const candidates = ctx.store.uncheckedInviteMessages(BACKFILL_SCAN).filter((m) => ctx.store.kvGet(triedKey(m.messageId), ctx.now()) === null);
  for (const { messageId, accountId } of candidates.slice(0, maxMessages)) {
    const stored = await ensureInvite(ctx, messageId, { background: true }).catch(() => null);
    const message = ctx.store.getMessage(messageId);
    if (stored && message) { found += 1; touched.set(message.threadId, accountId); }
    else if (!ctx.store.isInviteChecked(messageId)) ctx.store.kvSet(triedKey(messageId), "1", BACKFILL_RETRY_MS, ctx.now());
  }
  emitCoalescedMailChanged(ctx, [...touched.entries()].map(([threadId, accountId]) => ({ accountId, threadId })));
  return found;
}
