import { buildMatch, escapeLike, parseDay, roleMember, type ParsedSearch, type SearchFilter, type SqlFragment } from "../search";
import type { Category, ThreadQuery } from "../types";
import { Sql } from "./sql";

/** Predicate over messages `m` and threads `t` that selects the messages a view shows, never including aggregate state. */
export type ViewWhere = SqlFragment;

const addr = "lower(json_extract(m.from_json, '$[0].address'))";
const IN_ROLES: Record<string, true> = { inbox: true, sent: true, drafts: true, trash: true, spam: true, archive: true };
const DATE_OP = /^(before|after):(\d{4}-\d{1,2}-\d{1,2})$/i;
const ftsWords = (text: string): string[] => text.match(/[\p{L}\p{N}]+/gu) ?? [];

/** Single PK-driven check that message `m` is in neither trash nor spam. */
export const NOT_TRASH_OR_SPAM = `NOT EXISTS (SELECT 1 FROM message_folders xf JOIN folders xr ON xr.id = xf.folder_id WHERE xf.message_id = m.id AND xr.role IN ('trash','spam'))`;

/**
 * Compact EXISTS/NOT EXISTS equivalent of ARCHIVE_PREDICATE (same Gmail and generic IMAP semantics)
 * without 7 repeated IN (SELECT ...) subqueries per message.
 */
export function fastArchivePredicate(alias = "m"): string {
  return `(
    EXISTS (SELECT 1 FROM message_folders xf JOIN folders xr ON xr.id = xf.folder_id WHERE xf.message_id = ${alias}.id AND xr.role = 'archive')
    OR (
      EXISTS (SELECT 1 FROM accounts xa WHERE xa.id = ${alias}.account_id AND xa.provider = 'gmail')
      AND EXISTS (SELECT 1 FROM message_folders xf JOIN folders xr ON xr.id = xf.folder_id WHERE xf.message_id = ${alias}.id AND xr.role = 'all')
      AND NOT EXISTS (SELECT 1 FROM message_folders xf JOIN folders xr ON xr.id = xf.folder_id WHERE xf.message_id = ${alias}.id AND xr.role IN ('inbox','trash','spam','sent','drafts'))
    )
  )`;
}

export const FAST_ARCHIVE_PREDICATE = fastArchivePredicate("m");

/** Matches an address JSON array column by each entry's name/address values only (never JSON keys like "name" or "address"). */
export function addressJsonLike(column: string, value: string, negated = false, narrowed = false): SqlFragment {
  // The plain text test settles nearly every row, so JSON is only read where it can match. It can't see text JSON escapes.
  const quick = !negated && !/["\\\x00-\x1f]/.test(value) && !/\S\s+\S/.test(value);
  if (quick) {
    const slow = addressEntryLike(column, value);
    return { sql: `(${rowsLike(column, narrowed)} AND ${slow.sql})`, params: [...slow.params, ...slow.params] };
  }
  return addressEntryLike(column, value, negated);
}

/** Rows whose text column holds a value: read from a covering index, or row by row when other words already narrow the search. */
function rowsLike(column: string, narrowed: boolean): string {
  return narrowed ? `${column} LIKE ? ESCAPE '\\'` : `m.id IN (SELECT id FROM messages WHERE ${column.replace(/^m\./, "")} LIKE ? ESCAPE '\\')`;
}

function addressEntryLike(column: string, value: string, negated = false): SqlFragment {
  return {
    sql: `${negated ? "NOT " : ""}EXISTS (SELECT 1 FROM json_each(${column}) je WHERE (COALESCE(json_extract(je.value, '$.name'), '') || ' ' || COALESCE(json_extract(je.value, '$.address'), '')) LIKE ? ESCAPE '\\')`,
    params: [`%${escapeLike(value)}%`],
  };
}

function storeInFilter(f: SearchFilter): SqlFragment {
  let sql: string;
  const params: (string | number)[] = [];
  if (f.value === "archive") sql = FAST_ARCHIVE_PREDICATE;
  else if (Object.prototype.hasOwnProperty.call(IN_ROLES, f.value)) sql = roleMember(f.value);
  else {
    sql = "EXISTS (SELECT 1 FROM message_folders xf JOIN folders xr ON xr.id = xf.folder_id WHERE xf.message_id = m.id AND (lower(xr.name) = ? OR lower(xr.path) = ?))";
    params.push(f.value, f.value);
  }
  return { sql: f.negated ? `NOT ${sql}` : sql, params };
}

/**
 * Store-optimized WHERE builder for local SQLite search:
 * - Combines bare FTS terms with FTS5 column prefilters for positive from:/to:/cc:/subject: filters.
 * - Verifies from:/to:/cc: against json_each name/address values so JSON keys ("address", "name") never falsely match.
 * - Handles negated -before:YYYY-MM-DD and -after:YYYY-MM-DD cleanly instead of passing them to FTS5.
 * - Uses FAST_ARCHIVE_PREDICATE for in:archive.
 */
export function buildStoreSearchWhere(p: ParsedSearch, now: number): SqlFragment & { excludeTrashSpam: boolean } {
  const parts: string[] = [];
  const params: (string | number)[] = [];
  const add = (f: SqlFragment) => { parts.push(f.sql); params.push(...f.params); };

  const remainingTerms: ParsedSearch["terms"] = [];
  const negatedDates: SqlFragment[] = [];
  for (const t of p.terms) {
    if (t.negated && !t.phrase) {
      const dm = DATE_OP.exec(t.text);
      if (dm) {
        const day = parseDay(dm[2]!);
        if (day !== null) {
          negatedDates.push({ sql: dm[1]!.toLowerCase() === "before" ? "m.date >= ?" : "m.date < ?", params: [day] });
          continue;
        }
      }
    }
    remainingTerms.push(t);
  }

  const bareMatch = buildMatch(remainingTerms, true);
  if (bareMatch) {
    parts.push("m.id IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)");
    params.push(bareMatch);
  }
  for (const t of remainingTerms) {
    if (!t.negated) continue;
    const w = ftsWords(t.text);
    if (w.length > 0) {
      parts.push("m.id NOT IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)");
      params.push(`"${w.join(" ")}"`);
    }
  }

  for (const f of p.from) add(addressJsonLike("m.from_json", f.value, f.negated, bareMatch !== null));
  for (const f of p.to) add(addressJsonLike("m.to_json", f.value, f.negated, bareMatch !== null));
  for (const f of p.cc) add(addressJsonLike("m.cc_json", f.value, f.negated, bareMatch !== null));
  for (const f of p.subject) {
    parts.push(`${f.negated ? "NOT " : ""}${rowsLike("m.subject", bareMatch !== null)}`);
    params.push(`%${escapeLike(f.value)}%`);
  }
  for (const f of p.in) add(storeInFilter(f));
  for (const f of p.account) {
    parts.push(`${f.negated ? "NOT " : ""}m.account_id IN (SELECT id FROM accounts WHERE lower(email) = ? OR id = ?)`);
    params.push(f.value, f.value);
  }
  for (const f of p.filename) {
    parts.push(`m.id ${f.negated ? "NOT " : ""}IN (SELECT xt.message_id FROM attachments xt WHERE xt.filename LIKE ? ESCAPE '\\')`);
    params.push(`%${escapeLike(f.value)}%`);
  }
  if (p.hasAttachment !== null) parts.push(`m.has_attachments = ${p.hasAttachment ? 1 : 0}`);
  if (p.unread !== null) parts.push(`m.seen = ${p.unread ? 0 : 1}`);
  if (p.pinned !== null) parts.push(p.pinned ? "t.pinned = 1" : "t.pinned = 0");
  if (p.snoozed !== null) {
    parts.push(p.snoozed ? "(t.snoozed_until IS NOT NULL AND t.snoozed_until > ?)" : "(t.snoozed_until IS NULL OR t.snoozed_until <= ?)");
    params.push(now);
  }
  if (p.muted !== null) parts.push(p.muted ? "t.muted = 1" : "t.muted = 0");
  if (p.larger !== null) { parts.push("m.size > ?"); params.push(p.larger); }
  if (p.smaller !== null) { parts.push("m.size < ?"); params.push(p.smaller); }
  if (p.before !== null) { parts.push("m.date < ?"); params.push(p.before); }
  if (p.after !== null) { parts.push("m.date >= ?"); params.push(p.after); }
  for (const d of negatedDates) add(d);

  const positiveIn = p.in.some((f) => !f.negated);
  return { sql: parts.length ? parts.join(" AND ") : "1=1", params, excludeTrashSpam: !positiveIn };
}

/** SQL for "sender matches a blocked pattern", or null when nothing is blocked (so the clause costs nothing). */
export function blockedClause(patterns: ReadonlySet<string>): SqlFragment | null {
  if (patterns.size === 0) return null;
  const exact = [...patterns].filter((p) => !p.startsWith("@"));
  const domains = [...patterns].filter((p) => p.startsWith("@"));
  const parts: string[] = [];
  const params: string[] = [];
  if (exact.length) { parts.push(`${addr} IN (${Sql.marks(exact.length)})`); params.push(...exact); }
  if (domains.length) { parts.push(`substr(${addr}, instr(${addr}, '@')) IN (${Sql.marks(domains.length)})`); params.push(...domains); }
  return { sql: `(${parts.join(" OR ")})`, params };
}

/** True for a server Drafts copy whose deletion has not reached the server yet. */
const BEING_DELETED = `EXISTS (SELECT 1 FROM pending_ops xp WHERE xp.kind = 'delete_draft' AND xp.account_id = m.account_id AND (
  json_extract(xp.arg, '$.messageId') = m.message_id
  OR (json_extract(xp.arg, '$.uid') = m.uid AND m.folder_id IN (SELECT xpf.id FROM folders xpf WHERE xpf.account_id = m.account_id AND xpf.path = json_extract(xp.arg, '$.path') AND xpf.uid_validity IS json_extract(xp.arg, '$.uidValidity')))))`;

/** True for a server Drafts copy the Drafts view leaves out: a local draft stands behind it (matched by Message-ID, or by UID in the Drafts folder), or it is being deleted. */
export const COVERED_BY_LOCAL_DRAFT = `(EXISTS (SELECT 1 FROM drafts xd WHERE xd.account_id = m.account_id AND (
  (xd.server_message_id IS NOT NULL AND xd.server_message_id = m.message_id)
  OR (xd.server_uid IS NOT NULL AND xd.server_uid = m.uid AND m.folder_id IN (SELECT xdf.id FROM folders xdf WHERE xdf.role = 'drafts')))) OR ${BEING_DELETED})`;

/** A read thread in a project stays out of the inbox. It shows there only while the inbox holds an unread message of it. */
const NOT_FILED_IN_PROJECT = `(t.project_id IS NULL OR EXISTS (SELECT 1 FROM messages pm JOIN message_folders pf ON pf.message_id = pm.id
  JOIN folders pr ON pr.id = pf.folder_id WHERE pm.thread_id = t.id AND pm.seen = 0 AND pm.draft = 0 AND pr.role = 'inbox'))`;

/** Base predicate for a view, without account, category, unread or search filters. Returns null when the view can never match anything. */
export function viewPredicate(query: ThreadQuery, now: number, blocked: ReadonlySet<string>): ViewWhere | null {
  const blockedSql = blockedClause(blocked);
  switch (query.view) {
    case "inbox": {
      const parts = [roleMember("inbox"), "(t.snoozed_until IS NULL OR t.snoozed_until <= ?)", NOT_FILED_IN_PROJECT];
      const params: (string | number)[] = [now];
      if (blockedSql) { parts.push(`NOT ${blockedSql.sql}`); params.push(...blockedSql.params); }
      return { sql: parts.join(" AND "), params };
    }
    case "sent": return { sql: roleMember("sent"), params: [] };
    case "drafts": return { sql: `${roleMember("drafts")} AND NOT ${COVERED_BY_LOCAL_DRAFT}`, params: [] };
    case "trash": return { sql: roleMember("trash"), params: [] };
    case "spam": return { sql: roleMember("spam"), params: [] };
    case "archive": return { sql: FAST_ARCHIVE_PREDICATE, params: [] };
    case "pinned": return { sql: `t.pinned = 1 AND ${NOT_TRASH_OR_SPAM}`, params: [] };
    case "snoozed": return { sql: `t.snoozed_until IS NOT NULL AND t.snoozed_until > ? AND ${NOT_TRASH_OR_SPAM}`, params: [now] };
    case "folder":
      return query.folderId === undefined ? null : { sql: "m.id IN (SELECT xf.message_id FROM message_folders xf WHERE xf.folder_id = ?)", params: [query.folderId] };
    case "project":
      return query.projectId === undefined ? null : { sql: `t.project_id = ? AND ${NOT_TRASH_OR_SPAM}`, params: [query.projectId] };
    case "blocked":
      return blockedSql ? { sql: `${roleMember("trash")} AND ${blockedSql.sql}`, params: blockedSql.params } : null;
    case "search":
      return { sql: "1=1", params: [] };
  }
}

/** Focused inbox: people threads only, or one bundle's category. Only applies to the inbox view. */
export function categoryClause(query: ThreadQuery): { category: Category } | null {
  if (query.view !== "inbox") return null;
  if (query.category) return { category: query.category };
  if (query.focused) return { category: "people" };
  return null;
}
