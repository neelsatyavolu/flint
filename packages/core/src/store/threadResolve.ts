import {
  cleanMessageId, hasParentLink, isAutomatedHeaders, isGenericSubject, joinSubject, linkedIds, participantSet, sharesParticipant, SUBJECT_JOIN_WINDOW_MS, threadKeyFor,
} from "../threading";
import type { AccountId, Address, ThreadId } from "../types";
import { addresses } from "./mappers";
import { chunks, parseJson, Sql } from "./sql";
import type { IngestMessage } from "./types";

export type ResolvedThread = { threadId: ThreadId; mergedThreadIds: ThreadId[] };

const escapeLike = (v: string) => v.replace(/[\\%_]/g, (c) => `\\${c}`);

function getOrCreate(q: Sql, accountId: AccountId, key: string, subject: string, date: number): ThreadId {
  const found = q.get<{ id: number }>("SELECT id FROM threads WHERE account_id = ? AND thread_key = ?", accountId, key);
  if (found) return found.id;
  return q.run("INSERT INTO threads (account_id, thread_key, subject, last_date) VALUES (?,?,?,?)", accountId, key, subject, date).lastInsertRowid;
}

function findLinkedThreads(q: Sql, accountId: AccountId, key: string | null, ownId: string | null, linked: string[]): Set<ThreadId> {
  const found = new Set<ThreadId>();
  const keys = [...(key ? [key] : []), ...[...linked, ...(ownId ? [ownId] : [])].map((id) => `mid:${id}`)];
  for (const part of chunks([...new Set(keys)], 200)) {
    for (const r of q.all<{ id: number }>(`SELECT id FROM threads WHERE account_id = ? AND thread_key IN (${Sql.marks(part.length)})`, accountId, ...part)) found.add(r.id);
  }
  for (const part of chunks(linked, 200)) {
    for (const r of q.all<{ thread_id: number }>(`SELECT DISTINCT thread_id FROM messages WHERE account_id = ? AND message_id IN (${Sql.marks(part.length)})`, accountId, ...part)) found.add(r.thread_id);
  }
  if (ownId) {
    for (const r of q.all<{ thread_id: number }>("SELECT DISTINCT thread_id FROM messages WHERE account_id = ? AND in_reply_to = ?", accountId, ownId)) found.add(r.thread_id);
  }
  return found;
}

function findBySubject(q: Sql, accountId: AccountId, msg: IngestMessage, own: ReadonlySet<string>): ThreadId | null {
  if (isGenericSubject(msg.subject) || isAutomatedHeaders(msg.headers)) return null;
  const core = joinSubject(msg.subject);
  if (!core) return null;
  const others = (...lists: Address[][]) => new Set([...participantSet(...lists)].filter((a) => !own.has(a)));
  const mine = others(msg.from, msg.to, msg.cc);
  const rows = q.all<{ thread_id: number; subject: string; from_json: string; to_json: string; cc_json: string; headers_json: string | null }>(
    `SELECT thread_id, subject, from_json, to_json, cc_json, headers_json FROM messages
     WHERE account_id = ? AND draft = 0 AND date BETWEEN ? AND ? AND subject LIKE ? ESCAPE '\\' ORDER BY date DESC LIMIT 200`,
    accountId, msg.date - SUBJECT_JOIN_WINDOW_MS, msg.date + SUBJECT_JOIN_WINDOW_MS, `%${escapeLike(core)}%`,
  );
  for (const r of rows) {
    if (joinSubject(r.subject) !== core) continue;
    if (isAutomatedHeaders(parseJson<Record<string, string>>(r.headers_json, {}))) continue;
    if (sharesParticipant(mine, others(addresses(r.from_json), addresses(r.to_json), addresses(r.cc_json)))) return r.thread_id;
  }
  return null;
}

/** Moves everything from `others` into `primary`, carrying pin, mute, snooze and project state, then deletes the empty threads. */
export function mergeThreads(q: Sql, primary: ThreadId, others: ThreadId[]): void {
  if (others.length === 0) return;
  const marks = Sql.marks(others.length);
  const state = q.all<{ pinned: number; muted: number; snoozed_until: number | null; resurfaced_at: number | null; project_id: number | null }>(
    `SELECT pinned, muted, snoozed_until, resurfaced_at, project_id FROM threads WHERE id IN (${marks})`, ...others,
  );
  for (const table of ["messages", "drafts", "reminders", "tracked_messages"]) {
    q.run(`UPDATE ${table} SET thread_id = ? WHERE thread_id IN (${marks})`, primary, ...others);
  }
  const max = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.max(a, b));
  const cur = q.get<{ pinned: number; muted: number; snoozed_until: number | null; resurfaced_at: number | null; project_id: number | null }>("SELECT pinned, muted, snoozed_until, resurfaced_at, project_id FROM threads WHERE id = ?", primary)!;
  const pinned = cur.pinned === 1 || state.some((s) => s.pinned === 1);
  const muted = cur.muted === 1 || state.some((s) => s.muted === 1);
  const snoozed = state.reduce<number | null>((acc, s) => max(acc, s.snoozed_until), cur.snoozed_until);
  const resurfaced = state.reduce<number | null>((acc, s) => max(acc, s.resurfaced_at), cur.resurfaced_at);
  const project = cur.project_id ?? state.find((s) => s.project_id !== null)?.project_id ?? null;
  q.run("UPDATE threads SET pinned = ?, muted = ?, snoozed_until = ?, resurfaced_at = ?, project_id = ? WHERE id = ?", pinned, muted, snoozed, resurfaced, project, primary);
  q.run(`DELETE FROM threads WHERE id IN (${marks})`, ...others);
}

const sendOnlyIds = (q: Sql): string[] => q.all<{ id: string }>("SELECT id FROM accounts WHERE send_only = 1").map((r) => r.id);

type Linked = { thread_id: number; owner: string; message_id: string | null; date: number };

/** Messages in these accounts that this one answers, or that answer it, newest first. */
function linkedMessages(q: Sql, accountIds: string[], ownId: string | null, linked: string[]): Linked[] {
  if (accountIds.length === 0) return [];
  const select = `SELECT m.thread_id, t.account_id AS owner, m.message_id, m.date FROM messages m JOIN threads t ON t.id = m.thread_id WHERE m.account_id IN (${Sql.marks(accountIds.length)})`;
  const out: Linked[] = [];
  for (const part of chunks(linked, 200)) out.push(...q.all<Linked>(`${select} AND m.message_id IN (${Sql.marks(part.length)})`, ...accountIds, ...part));
  if (ownId) out.push(...q.all<Linked>(`${select} AND m.in_reply_to = ?`, ...accountIds, ownId));
  return out.sort((a, b) => b.date - a.date);
}

/** The conversation in a receiving account that mail from a send-only address belongs to: the one with the message it answers. */
function conversationFor(q: Sql, senders: string[], ownId: string | null, linked: string[], parent: string | null): ThreadId | null {
  const all = q.all<{ id: string }>("SELECT id FROM accounts").map((r) => r.id);
  const found = linkedMessages(q, all, ownId, linked).filter((m) => !senders.includes(m.owner));
  const answered = found.find((m) => m.message_id === parent) ?? found[0];
  if (answered) return answered.thread_id;
  // A conversation is also known by its first message, which may be this one or one only this account has.
  const receivers = all.filter((id) => !senders.includes(id));
  const keys = [...linked, ...(ownId ? [ownId] : [])].slice(0, 200).map((id) => `mid:${id}`);
  if (receivers.length === 0 || keys.length === 0) return null;
  return q.get<{ id: number }>(
    `SELECT id FROM threads WHERE account_id IN (${Sql.marks(receivers.length)}) AND thread_key IN (${Sql.marks(keys.length)}) ORDER BY last_date DESC LIMIT 1`, ...receivers, ...keys,
  )?.id ?? null;
}

/** Mail sent from a send-only address is kept in the conversation it answers, whichever account that one is in. */
export function resolveThread(q: Sql, accountId: AccountId, folderId: number, msg: IngestMessage, own: ReadonlySet<string>): ResolvedThread {
  const senders = sendOnlyIds(q);
  if (senders.length === 0) return resolveInAccount(q, accountId, folderId, msg, own, []);
  const ownId = cleanMessageId(msg.messageId);
  const linked = linkedIds({ messageId: ownId, inReplyTo: msg.inReplyTo, references: msg.references });
  const sent = linkedMessages(q, senders, ownId, linked);
  const alone = [...new Set(sent.filter((m) => senders.includes(m.owner)).map((m) => m.thread_id))];
  if (senders.includes(accountId)) {
    const home = conversationFor(q, senders, ownId, linked, cleanMessageId(msg.inReplyTo));
    if (home === null) return resolveInAccount(q, accountId, folderId, msg, own, []);
    mergeThreads(q, home, alone);
    return { threadId: home, mergedThreadIds: alone };
  }
  const resolved = resolveInAccount(q, accountId, folderId, msg, own, sent.filter((m) => m.owner === accountId).map((m) => m.thread_id));
  mergeThreads(q, resolved.threadId, alone);
  return { threadId: resolved.threadId, mergedThreadIds: [...resolved.mergedThreadIds, ...alone] };
}

/** Moves conversations a send-only account has to itself into the ones they answer. Returns the threads that changed. */
export function joinSentReplies(q: Sql, accountId: AccountId): ThreadId[] {
  const senders = sendOnlyIds(q);
  if (!senders.includes(accountId)) return [];
  const rows = q.all<{ thread_id: number; message_id: string | null; in_reply_to: string | null; refs: string }>(
    "SELECT m.thread_id, m.message_id, m.in_reply_to, m.refs FROM messages m JOIN threads t ON t.id = m.thread_id WHERE m.account_id = ? AND t.account_id = ? ORDER BY m.date DESC", accountId, accountId,
  );
  const changed = new Set<ThreadId>();
  for (const r of rows) {
    if (changed.has(r.thread_id)) continue;
    const linked = linkedIds({ messageId: r.message_id, inReplyTo: r.in_reply_to, references: parseJson<string[]>(r.refs, []) });
    const home = conversationFor(q, senders, r.message_id, linked, r.in_reply_to);
    if (home === null) continue;
    mergeThreads(q, home, [r.thread_id]);
    changed.add(r.thread_id).add(home);
  }
  return [...changed];
}

/**
 * SPEC section 4 thread key resolution, including subject fallback and merging of threads a new message links together.
 * `also`: threads of this account already known to be the same conversation.
 */
function resolveInAccount(q: Sql, accountId: AccountId, folderId: number, msg: IngestMessage, own: ReadonlySet<string>, also: ThreadId[]): ResolvedThread {
  const input = {
    gmThrid: msg.gmThrid ?? null,
    messageId: cleanMessageId(msg.messageId),
    inReplyTo: cleanMessageId(msg.inReplyTo),
    references: msg.references,
  };
  const key = threadKeyFor(input);
  if (input.gmThrid && key) return { threadId: getOrCreate(q, accountId, key, msg.subject, msg.date), mergedThreadIds: [] };

  const found = findLinkedThreads(q, accountId, key, input.messageId, linkedIds(input));
  for (const id of also) found.add(id);
  if (found.size === 0 && !hasParentLink(input)) {
    const bySubject = findBySubject(q, accountId, msg, own);
    if (bySubject !== null) found.add(bySubject);
  }
  if (found.size === 0) {
    return { threadId: getOrCreate(q, accountId, key ?? `local:${folderId}:${msg.uid}`, msg.subject, msg.date), mergedThreadIds: [] };
  }
  const ids = [...found].sort((a, b) => a - b);
  const keyed = key ? q.get<{ id: number }>("SELECT id FROM threads WHERE account_id = ? AND thread_key = ?", accountId, key) : undefined;
  const primary = keyed && found.has(keyed.id) ? keyed.id : ids[0]!;
  const others = ids.filter((id) => id !== primary);
  mergeThreads(q, primary, others);
  return { threadId: primary, mergedThreadIds: others };
}
