import { sidebarFolders } from "./folderList";
import { roleMember } from "../search";
import type { Folder, HomeData, SidebarAccount, SidebarData } from "../types";
import type { AccountsRepo } from "./accounts";
import type { FoldersRepo } from "./folders";
import type { ReceiptsRepo } from "./receipts";
import type { RulesRepo } from "./rulesRepo";
import { NOT_QUEUED_DRAFT } from "./draftList";
import { inUnified, parseJson, Sql } from "./sql";
import type { ThreadListRepo } from "./threadList";
import { fastArchivePredicate, NOT_TRASH_OR_SPAM, viewPredicate } from "./threadViews";

/** The service adds sync status to each account. */
export type SidebarAccountData = Omit<SidebarAccount, "sync">;
/** The service adds how far its sorting is. */
export type SidebarProject = Omit<SidebarData["projects"][number], "sortState">;
export type SidebarCounts = SidebarData["counts"];

export class DashboardRepo {
  constructor(
    protected q: Sql,
    private accounts: AccountsRepo,
    private folders: FoldersRepo,
    private lists: ThreadListRepo,
    private receipts: ReceiptsRepo,
    private rulesRepo: RulesRepo,
  ) {}

  /**
   * Accounts with folder counts, plus badge counts. inbox and inboxUnread count threads with an unread message
   * in the inbox (snoozed and blocked excluded); spam counts threads with unread spam; pinned and snoozed count threads.
   */
  getSidebarData(now: number = Date.now()): { accounts: SidebarAccountData[]; projects: SidebarProject[]; counts: SidebarCounts } {
    const accounts = this.accounts.listAccounts();
    const inboxWhere = viewPredicate({ view: "inbox" }, now, this.rulesRepo.blockedPatterns())!;
    const unread = new Map(
      this.q.all<{ account_id: string; n: number }>(
        `SELECT m.account_id, COUNT(DISTINCT m.thread_id) AS n FROM messages m JOIN threads t ON t.id = m.thread_id
         WHERE (${inboxWhere.sql}) AND m.seen = 0 AND m.draft = 0 GROUP BY m.account_id`, ...inboxWhere.params,
      ).map((r) => [r.account_id, r.n]),
    );
    // All-accounts counts leave out disabled accounts and accounts hidden from the unified inbox.
    const enabled = new Set(accounts.filter((a) => a.enabled && a.showInUnified).map((a) => a.id));
    const foldersByAccount = new Map<string, Folder[]>();
    for (const f of this.folders.listAllFolders()) {
      const list = foldersByAccount.get(f.accountId);
      if (list) list.push(f); else foldersByAccount.set(f.accountId, [f]);
    }
    const sidebarAccounts = accounts.map((account) => ({
      account, inboxUnread: unread.get(account.id) ?? 0, folders: sidebarFolders(foldersByAccount.get(account.id) ?? []),
    }));
    const serverDrafts = viewPredicate({ view: "drafts" }, now, new Set())!;
    const one = (sql: string, ...p: (string | number)[]) => this.q.get<{ n: number }>(sql, ...p)?.n ?? 0;
    const onEnabled = (n: Iterable<[string, number]>) => [...n].reduce((s, [id, c]) => s + (enabled.has(id) ? c : 0), 0);
    const pinned = onEnabled(this.q.all<{ account_id: string; n: number }>(
      `SELECT t.account_id, COUNT(*) AS n FROM threads t WHERE t.pinned = 1 AND EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id AND ${NOT_TRASH_OR_SPAM}) GROUP BY t.account_id`,
    ).map((r) => [r.account_id, r.n]));
    const snoozed = onEnabled(this.q.all<{ account_id: string; n: number }>("SELECT account_id, COUNT(*) AS n FROM threads WHERE snoozed_until > ? GROUP BY account_id", now).map((r) => [r.account_id, r.n]));
    const spam = onEnabled(this.q.all<{ account_id: string; n: number }>(
      `SELECT m.account_id, COUNT(DISTINCT m.thread_id) AS n FROM messages m WHERE ${roleMember("spam")} AND m.seen = 0 GROUP BY m.account_id`,
    ).map((r) => [r.account_id, r.n]));
    return {
      accounts: sidebarAccounts,
      projects: this.#projects(),
      counts: {
        inbox: onEnabled(unread), pinned, drafts: one(`SELECT COUNT(*) AS n FROM drafts WHERE ${inUnified("account_id")} AND ${NOT_QUEUED_DRAFT}`)
          + one(`SELECT COUNT(DISTINCT m.thread_id) AS n FROM messages m JOIN threads t ON t.id = m.thread_id WHERE ${serverDrafts.sql} AND ${inUnified("m.account_id")}`, ...serverDrafts.params), snoozed,
        scheduled: one("SELECT COUNT(*) AS n FROM scheduled_sends WHERE status IN ('pending','sending')"),
        awaitingApproval: one("SELECT COUNT(*) AS n FROM scheduled_sends WHERE status = 'awaiting_approval'"), spam,
      },
    };
  }

  /** Count of unread threads in the focused unified inbox, matching listThreads({ view: "inbox", focused: true, unreadOnly: true }). */
  focusedInboxUnreadCount(now: number = Date.now()): number {
    const inboxWhere = viewPredicate({ view: "inbox" }, now, this.rulesRepo.blockedPatterns())!;
    return this.q.get<{ n: number }>(
      `SELECT COUNT(DISTINCT m.thread_id) AS n FROM messages m JOIN threads t ON t.id = m.thread_id
       WHERE (${inboxWhere.sql}) AND ${inUnified("m.account_id")} AND t.category = 'people' AND m.seen = 0 AND m.draft = 0`,
      ...inboxWhere.params,
    )?.n ?? 0;
  }

  #projects(): SidebarProject[] {
    return this.q.all<Omit<SidebarProject, "categories"> & { categories_json: string }>(
      `SELECT p.id, p.name, p.sort, p.instructions, p.categories_json, COALESCE(c.unread, 0) AS unread
       FROM projects p
       LEFT JOIN (
         SELECT t.project_id, COUNT(DISTINCT t.id) AS unread
         FROM threads t JOIN messages m ON m.thread_id = t.id
         WHERE t.project_id IS NOT NULL AND m.seen = 0 AND m.draft = 0 AND ${NOT_TRASH_OR_SPAM}
         GROUP BY t.project_id
       ) c ON c.project_id = p.id
       ORDER BY p.name COLLATE NOCASE, p.id`,
    ).map(({ categories_json, ...p }) => ({ ...p, categories: parseJson<string[]>(categories_json, []) }));
  }

  /** Home screen data: up to five of each list. */
  getHomeData(now: number = Date.now()): HomeData {
    const accounts = this.accounts.listAccounts();
    const first = accounts.find((a) => a.enabled);
    const name = first ? (first.name.trim().split(/\s+/)[0] || first.email.split("@")[0] || "") : "";
    const endOfDay = new Date(now);
    endOfDay.setHours(23, 59, 59, 999);
    const hidden = new Set(accounts.filter((a) => !a.showInUnified).map((a) => a.id));
    const awaitingIds = this.q.all<{ thread_id: number }>(
      "SELECT DISTINCT thread_id FROM reminders WHERE status = 'pending' AND thread_id IS NOT NULL ORDER BY remind_at LIMIT 5",
    ).map((r) => r.thread_id);
    const pinnedIds = this.q.all<{ id: number }>(
      `SELECT t.id AS id, MAX(MAX(m.date), COALESCE(t.resurfaced_at, 0)) AS k
       FROM threads t JOIN messages m ON m.thread_id = t.id
       WHERE t.pinned = 1 AND ${NOT_TRASH_OR_SPAM} AND ${inUnified("m.account_id")}
         AND (
           EXISTS (SELECT 1 FROM messages im JOIN message_folders imf ON imf.message_id = im.id JOIN folders ir ON ir.id = imf.folder_id
                   WHERE im.thread_id = t.id AND ir.role = 'inbox')
           OR NOT EXISTS (SELECT 1 FROM messages am WHERE am.thread_id = t.id AND ${fastArchivePredicate("am")})
         )
       GROUP BY t.id
       ORDER BY k DESC, t.id DESC
       LIMIT 5`,
    ).map((r) => r.id);
    return {
      greetingName: name,
      unreadPeople: this.lists.listThreads({ view: "inbox", focused: true, unreadOnly: true, limit: 5 }, now).items,
      pinned: this.lists.itemsForThreads(pinnedIds),
      awaitingReply: this.lists.itemsForThreads(awaitingIds).filter((i) => !hidden.has(i.accountId)),
      recentReceipts: this.receipts.listTracked({ limit: 5 }),
      snoozedToday: this.q.get<{ n: number }>(`SELECT COUNT(*) AS n FROM threads WHERE snoozed_until > ? AND snoozed_until <= ? AND ${inUnified("account_id")}`, now, endOfDay.getTime())?.n ?? 0,
      scheduledCount: this.q.get<{ n: number }>("SELECT COUNT(*) AS n FROM scheduled_sends WHERE status IN ('pending','awaiting_approval')")?.n ?? 0,
    };
  }
}
