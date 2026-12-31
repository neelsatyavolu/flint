import { isEmptySearch, parseSearch } from "../search";
import { logger } from "../log";
import { FlintError, type Address, type Bundle, type ThreadId, type ThreadListItem, type ThreadPage, type ThreadQuery } from "../types";
import type { AccountsRepo } from "./accounts";
import { addresses, asCategory, lowerAddr } from "./mappers";
import type { ReceiptsRepo } from "./receipts";
import type { RulesRepo } from "./rulesRepo";
import { bool, inUnified, Sql, type Param } from "./sql";
import { localDraftEntries, NOT_QUEUED_DRAFT } from "./draftList";
import { buildStoreSearchWhere, categoryClause, NOT_TRASH_OR_SPAM, viewPredicate } from "./threadViews";

const log = logger("store.threads");
export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 200;
const DRAFTS_SCAN_LIMIT = 100_000;
/** How far down the newest conversations the quick path looks before it leaves the page to a full read. */
const NEWEST_SCAN = 3_000;

type Where = { sql: string; params: Param[] };
type MsgRow = { id: number; thread_id: number; from_json: string; date: number; seen: number; draft: number; has_attachments: number; snippet: string };
type PageRow = { id: number; k: number; ids: string };
type ThreadRow = { id: number; account_id: string; subject: string; category: string; pinned: number; muted: number; snoozed_until: number | null; resurfaced_at: number | null };

const KEY = "MAX(MAX(m.date), COALESCE(t.resurfaced_at, 0))";

export function encodeCursor(key: number, id: number): string {
  return Buffer.from(JSON.stringify([key, id])).toString("base64url");
}

export function decodeCursor(cursor: string): [number, number] {
  try {
    const v: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (Array.isArray(v) && v.length === 2 && typeof v[0] === "number" && typeof v[1] === "number") return [v[0], v[1]];
  } catch { /* fall through */ }
  throw new FlintError("invalid", "That page marker is no longer valid. Reload the list.");
}

/** Archive, and searches by state alone, match so much that the newest page is found near the top. */
function matchesMost(query: ThreadQuery): boolean {
  if (query.view === "archive") return true;
  if (query.view !== "search") return false;
  const p = parseSearch(query.search ?? "");
  return !p.terms.length && !p.from.length && !p.to.length && !p.cc.length && !p.subject.length && !p.filename.length && !p.in.some((f) => f.value !== "archive")
    && p.pinned !== true && p.snoozed !== true && p.muted !== true && p.larger === null;
}

export class ThreadListRepo {
  constructor(protected q: Sql, private accounts: AccountsRepo, private receipts: ReceiptsRepo, private rulesRepo: RulesRepo) {}

  /** ThreadQuery -> ThreadPage (see types.ts). Search input that cannot be parsed or run yields an empty page, never an error. */
  listThreads(query: ThreadQuery, now: number = Date.now()): ThreadPage {
    const empty: ThreadPage = { items: [], bundles: [], nextCursor: null };
    const limit = Math.max(1, Math.min(query.limit ?? DEFAULT_LIMIT, MAX_LIMIT));
    if (query.view === "drafts") return this.#listDrafts(query, limit, now);
    const where = this.#buildWhere(query, now);
    if (!where) return empty;
    try {
      const rows = this.#pageRows(where, query, limit);
      const page = rows.slice(0, limit);
      const items = this.#hydrate(page);
      const last = page[page.length - 1];
      const nextCursor = rows.length > limit && last ? encodeCursor(last.k, last.id) : null;
      const hiddenIn = nextCursor === null ? this.#hiddenIn(query, now) : [];
      return {
        items,
        bundles: query.focused && query.view === "inbox" && !query.category ? this.#bundles(query, now) : [],
        nextCursor,
        ...(hiddenIn.length > 0 ? { hiddenIn } : {}),
      };
    } catch (error) {
      if (error instanceof FlintError) throw error;
      if (query.view !== "search") throw error;
      log.warn("search failed", { message: (error as Error).message });
      return empty;
    }
  }

  /** List items for specific threads (home screen). Counts and snippets cover messages outside trash and spam. Input order is kept. */
  itemsForThreads(ids: ThreadId[]): ThreadListItem[] {
    if (ids.length === 0) return [];
    const rows = this.q.all<{ id: number; ids: string }>(
      `SELECT m.thread_id AS id, group_concat(m.id) AS ids FROM messages m WHERE m.thread_id IN (${Sql.marks(ids.length)}) AND ${NOT_TRASH_OR_SPAM} GROUP BY m.thread_id`, ...ids);
    const items = this.#hydrate(rows);
    const byId = new Map(items.map((i) => [i.id, i]));
    return ids.map((id) => byId.get(id)).filter((i): i is ThreadListItem => i !== undefined);
  }

  /**
   * The Drafts view: every local draft plus the server Drafts copies no local draft stands behind, newest first. Drafts are few,
   * so both sets are read whole, merged and paged here. Local rows without a thread carry the negative id of their draft.
   */
  #listDrafts(query: ThreadQuery, limit: number, now: number): ThreadPage {
    const page: ThreadPage = { items: [], bundles: [], nextCursor: null };
    if (query.unreadOnly) return page;
    const server = this.#buildWhere({ ...query, cursor: undefined }, now);
    const serverRows = server ? this.#pageRows(server, { ...query, cursor: undefined, unreadOnly: false }, DRAFTS_SCAN_LIMIT) : [];
    const serverItems = new Map(
      this.#hydrate(serverRows).map((i) => [i.id, this.#withServerDraft(i, server!)]),
    );
    const hidden = query.accountId ? new Set<string>() : new Set(this.accounts.listAccounts().filter((a) => !a.showInUnified).map((a) => a.id));
    const entries = [
      ...localDraftEntries(this.q, query.accountId).filter((e) => !hidden.has(e.item.accountId)),
      ...serverRows.flatMap((r) => { const item = serverItems.get(r.id); return item ? [{ key: r.k, id: r.id, item }] : []; }),
    ];
    const asc = query.sort === "oldest";
    entries.sort((a, b) => (asc ? a.key - b.key || a.id - b.id : b.key - a.key || b.id - a.id));
    const after = query.cursor ? decodeCursor(query.cursor) : null;
    const rest = after ? entries.filter((e) => (asc ? e.key > after[0] || (e.key === after[0] && e.id > after[1]) : e.key < after[0] || (e.key === after[0] && e.id < after[1]))) : entries;
    const shown = rest.slice(0, limit);
    const last = shown[shown.length - 1];
    return { ...page, items: shown.map((e) => e.item), nextCursor: rest.length > limit && last ? encodeCursor(last.key, last.id) : null };
  }

  /** A server draft row lists its recipients and names the message to open. */
  #withServerDraft(item: ThreadListItem, where: Where): ThreadListItem {
    const m = this.q.get<{ id: number; to_json: string; cc_json: string }>(
      `SELECT m.id, m.to_json, m.cc_json FROM messages m JOIN threads t ON t.id = m.thread_id
       WHERE m.thread_id = ? AND ${where.sql} ORDER BY m.date DESC, m.id DESC LIMIT 1`, item.id, ...where.params);
    if (!m) return item;
    const people = [...addresses(m.to_json), ...addresses(m.cc_json)];
    return { ...item, participants: people, draft: { draftId: null, messageId: m.id } };
  }

  /** For a search that leaves out Trash and Spam: the ones of them holding matches. */
  #hiddenIn(query: ThreadQuery, now: number): ("trash" | "spam")[] {
    if (query.view !== "search") return [];
    const where = this.#buildWhere(query, now, { keepTrashSpam: true });
    if (!where?.excludedTrashSpam) return [];
    const found = new Set(this.q.all<{ role: string }>(
      `SELECT DISTINCT xr.role FROM messages m
       JOIN threads t ON t.id = m.thread_id
       JOIN message_folders xf ON xf.message_id = m.id
       JOIN folders xr ON xr.id = xf.folder_id
       WHERE (${where.sql}) AND xr.role IN ('trash', 'spam')`,
      ...where.params,
    ).map((r) => r.role));
    return (["trash", "spam"] as const).filter((role) => found.has(role));
  }

  // ---- query building

  /** `keepTrashSpam` skips the search's default Trash/Spam exclusion; `excludedTrashSpam` says whether the search would apply it. */
  #buildWhere(query: ThreadQuery, now: number, opts: { keepTrashSpam?: boolean } = {}): (Where & { excludedTrashSpam?: boolean }) | null {
    const base = viewPredicate(query, now, query.view === "inbox" || query.view === "blocked" ? this.rulesRepo.blockedPatterns() : new Set());
    if (!base) return null;
    const parts: string[] = [base.sql];
    const params: Param[] = [...base.params];
    let excludedTrashSpam = false;
    if (query.view === "search") {
      const parsed = parseSearch(query.search ?? "", now);
      if (isEmptySearch(parsed)) return null;
      const s = buildStoreSearchWhere(parsed, now);
      parts.push(s.sql);
      params.push(...s.params);
      excludedTrashSpam = s.excludeTrashSpam;
      if (s.excludeTrashSpam && !opts.keepTrashSpam) parts.push(NOT_TRASH_OR_SPAM);
    }
    if (query.accountId) { parts.push("m.account_id = ?"); params.push(query.accountId); }
    else if (query.view !== "folder" && query.view !== "project" && query.view !== "blocked") parts.push(inUnified("m.account_id"));
    const cat = categoryClause(query);
    if (cat) { parts.push("t.category = ?"); params.push(cat.category); }
    return { sql: parts.map((p) => `(${p})`).join(" AND "), params, excludedTrashSpam };
  }

  /** One page of conversations, each with the ids of its messages that match, so they don't have to be searched for again. */
  #pageRows(where: Where, query: ThreadQuery, limit: number): PageRow[] {
    return this.#newestRows(where, query, limit) ?? this.#groupedRows(where, query, limit);
  }

  /**
   * The same page for a view most mail belongs to: reads conversations from the newest down and stops when the page is
   * full, where grouping would read every one. Null when that can't tell the page for sure, or wouldn't be faster.
   */
  #newestRows(where: Where, query: ThreadQuery, limit: number): PageRow[] | null {
    if (query.sort === "oldest" || query.cursor || query.unreadOnly || query.hasAttachments || !matchesMost(query)) return null;
    const scan = (limit + 1) * 2;
    const rows = this.q.all<{ id: number; bound: number; k: number; ids: string }>(
      `SELECT * FROM (
         SELECT t.id AS id, t.last_date AS bound,
           (SELECT ${KEY} FROM messages m WHERE m.thread_id = t.id AND ${where.sql}) AS k,
           (SELECT group_concat(m.id) FROM messages m WHERE m.thread_id = t.id AND ${where.sql}) AS ids
         FROM threads t ORDER BY t.last_date DESC LIMIT ${NEWEST_SCAN}
       ) WHERE ids IS NOT NULL LIMIT ?`, ...where.params, ...where.params, scan);
    if (rows.length < scan) return null;
    // Conversations further down rank below this, unless they came back from snooze or hold a server draft: neither counts in last_date.
    const bound = rows[rows.length - 1]!.bound;
    const odd = this.q.get(
      `SELECT 1 FROM threads WHERE resurfaced_at > ? AND last_date <= ? UNION ALL
       SELECT 1 FROM messages m JOIN threads t ON t.id = m.thread_id WHERE m.date > ? AND m.draft = 1 AND t.last_date <= ? LIMIT 1`, bound, bound, bound, bound);
    if (odd) return null;
    const sure = rows.filter((r) => r.k > bound).sort((a, b) => b.k - a.k || b.id - a.id);
    return sure.length > limit ? sure.slice(0, limit + 1) : null;
  }

  #groupedRows(where: Where, query: ThreadQuery, limit: number): PageRow[] {
    const asc = query.sort === "oldest";
    const having: string[] = [];
    const params: Param[] = [...where.params];
    if (query.unreadOnly) having.push("SUM(m.seen = 0 AND m.draft = 0) > 0");
    if (query.hasAttachments) having.push("SUM(m.has_attachments) > 0");
    if (query.cursor) {
      const [k, id] = decodeCursor(query.cursor);
      const [cmp] = asc ? [">"] : ["<"];
      having.push(`(${KEY} ${cmp} ? OR (${KEY} = ? AND t.id ${cmp} ?))`);
      params.push(k, k, id);
    }
    const dir = asc ? "ASC" : "DESC";
    return this.q.all<PageRow>(
      `SELECT t.id AS id, ${KEY} AS k, group_concat(m.id) AS ids FROM messages m JOIN threads t ON t.id = m.thread_id
       WHERE ${where.sql} GROUP BY t.id ${having.length ? `HAVING ${having.join(" AND ")}` : ""}
       ORDER BY k ${dir}, t.id ${dir} LIMIT ?`,
      ...params, limit + 1,
    );
  }

  // ---- hydration

  /** List items for conversations and the messages of each that belong to the view. */
  #hydrate(rows: { id: ThreadId; ids: string }[]): ThreadListItem[] {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const marks = Sql.marks(ids.length);
    const threads = new Map(this.q.all<ThreadRow>(`SELECT * FROM threads WHERE id IN (${marks})`, ...ids).map((t) => [t.id, t]));
    const msgs = this.q.all<MsgRow>(
      `SELECT m.id, m.thread_id, m.from_json, m.date, m.seen, m.draft, m.has_attachments, m.snippet
       FROM messages m WHERE m.id IN (SELECT value FROM json_each(?)) ORDER BY m.thread_id, m.date, m.id`,
      `[${rows.map((r) => r.ids).join(",")}]`,
    );
    const byThread = new Map<number, MsgRow[]>();
    for (const m of msgs) {
      const list = byThread.get(m.thread_id);
      if (list) list.push(m); else byThread.set(m.thread_id, [m]);
    }
    const drafts = new Set([
      ...this.q.all<{ thread_id: number }>(`SELECT DISTINCT thread_id FROM drafts WHERE thread_id IN (${marks}) AND ${NOT_QUEUED_DRAFT}`, ...ids).map((r) => r.thread_id),
      ...this.q.all<{ thread_id: number }>(`SELECT DISTINCT thread_id FROM messages WHERE thread_id IN (${marks}) AND draft = 1`, ...ids).map((r) => r.thread_id),
    ]);
    const own = this.accounts.ownAddresses();
    const receipts = this.receipts.summariesForThreads(ids, own);
    const items: ThreadListItem[] = [];
    for (const id of ids) {
      const t = threads.get(id);
      const all = byThread.get(id);
      if (!t || !all?.length) continue;
      // Server drafts are not part of the conversation: hide them unless the thread has nothing else in this view.
      const list = all.some((m) => m.draft === 0) ? all.filter((m) => m.draft === 0) : all;
      const latest = list[list.length - 1]!;
      items.push({
        id, accountId: t.account_id, subject: t.subject, snippet: latest.snippet, participants: participants(list, own),
        lastDate: Math.max(latest.date, t.resurfaced_at ?? 0), messageCount: list.length, unreadCount: list.filter((m) => m.seen === 0 && m.draft === 0).length,
        hasAttachments: list.some((m) => m.has_attachments === 1), pinned: bool(t.pinned), muted: bool(t.muted),
        snoozedUntil: t.snoozed_until, category: asCategory(t.category) ?? "people", hasDraft: drafts.has(id), receipt: receipts.get(id) ?? null,
      });
    }
    return items;
  }

  // ---- bundles

  #bundles(query: ThreadQuery, now: number): Bundle[] {
    const where = this.#buildWhere({ ...query, focused: false, category: undefined, cursor: undefined, unreadOnly: false }, now);
    if (!where) return [];
    const rows = this.q.all<{ id: number; category: string; k: number; unread: number }>(
      `SELECT t.id AS id, t.category AS category, ${KEY} AS k, SUM(m.seen = 0 AND m.draft = 0) AS unread
       FROM messages m JOIN threads t ON t.id = m.thread_id
       WHERE ${where.sql} AND t.category <> 'people' GROUP BY t.id`,
      ...where.params,
    );
    type Acc = { total: number; unread: number; top: { id: number; k: number }[] };
    const buckets: Record<"notifications" | "newsletters", Acc> = {
      notifications: { total: 0, unread: 0, top: [] },
      newsletters: { total: 0, unread: 0, top: [] },
    };
    for (const r of rows) {
      if (r.category !== "notifications" && r.category !== "newsletters") continue;
      const b = buckets[r.category];
      b.total += 1;
      if (r.unread > 0) b.unread += 1;
      if (b.top.length < 3) {
        b.top.push({ id: r.id, k: r.k });
        b.top.sort((a, c) => c.k - a.k || c.id - a.id);
      } else {
        const tail = b.top[2]!;
        if (r.k > tail.k || (r.k === tail.k && r.id > tail.id)) {
          b.top[2] = { id: r.id, k: r.k };
          b.top.sort((a, c) => c.k - a.k || c.id - a.id);
        }
      }
    }
    const topIds = [...buckets.notifications.top, ...buckets.newsletters.top].map((x) => x.id);
    if (topIds.length === 0) return [];
    const latestRows = this.q.all<{ thread_id: number; from_json: string; subject: string }>(
      `WITH ranked AS (
         SELECT m.thread_id, m.from_json, m.subject,
                ROW_NUMBER() OVER (PARTITION BY m.thread_id ORDER BY m.date DESC, m.id DESC) AS rn
         FROM messages m JOIN threads t ON t.id = m.thread_id
         WHERE m.thread_id IN (${Sql.marks(topIds.length)}) AND (${where.sql})
       )
       SELECT thread_id, from_json, subject FROM ranked WHERE rn = 1`,
      ...topIds, ...where.params,
    );
    const latestByThread = new Map<number, { from: Address; subject: string }>(
      latestRows.map((r) => [r.thread_id, { from: addresses(r.from_json)[0] ?? { name: "", address: "" }, subject: r.subject }]),
    );
    const out: Bundle[] = [];
    for (const category of ["notifications", "newsletters"] as const) {
      const b = buckets[category];
      if (b.total === 0) continue;
      out.push({
        category, unreadCount: b.unread, totalCount: b.total, lastDate: b.top[0]!.k,
        latest: b.top.map((r) => latestByThread.get(r.id) ?? { from: { name: "", address: "" }, subject: "" }),
      });
    }
    return out;
  }
}

/** Distinct senders in message order, most recent last. The user's own addresses show as "me". */
export function participants(list: Pick<MsgRow, "from_json">[], own: ReadonlySet<string>): Address[] {
  const seen = new Map<string, Address>();
  for (const m of list) {
    const a = addresses(m.from_json)[0];
    if (!a) continue;
    const key = lowerAddr(a);
    seen.delete(key);
    seen.set(key, own.has(key) ? { name: "me", address: a.address } : a);
  }
  return [...seen.values()];
}
