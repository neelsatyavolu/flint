import type { ImapFlow, SearchObject } from "imapflow";
import { logger } from "../../log";
import type { Store } from "../../store";
import { FlintError, type Account, type AccountId, type Folder, type FlintEvent, type MailboxRole, type SyncStatus, type ThreadId } from "../../types";
import { ServerActions } from "../actions";
import { createImapClient, describeConnectError, isLoopback, type MailAuth } from "../connect";
import { withMailbox, type ImapRunner } from "../runner";
import { attachmentPath, downloadPart, readCached, writeCached } from "./attachments";
import { loadBody } from "./body";
import { captureInvite } from "./inviteCapture";
import { chunks, compressUidRanges, reconcileExpunges, syncFolder, type Batch, type FolderSyncDeps } from "./folderSync";
import { FETCH_HEADERS, parseHeaders } from "./headers";
import { classifyMailboxes, gmailLabelPaths } from "./folders";
import { backfillFolder, searchFolder, type BackfillResult } from "./history";
import { buildGmailRaw, buildImapCriteria, inTargets, type ParsedSearch } from "../../search";
import { applyOutcomeActions, newMailEvents } from "./outcomes";

const log = logger("mail.sync");
const DAY = 24 * 60 * 60 * 1000;

export type AccountSyncOptions = {
  store: Store;
  accountId: AccountId;
  getAuth: () => Promise<MailAuth>;
  emit: (event: FlintEvent) => void;
  dataDir: string;
  now?: () => number;
  /** Runs once connected, before each sync cycle reads the server. */
  beforeSync?: () => Promise<void>;
  createClient?: (account: Account, auth: MailAuth, opts?: { idle?: boolean }) => ImapFlow;
  /** Poll interval when IDLE is not available. */
  pollMs?: number;
  /** Poll interval as a safety net while IDLE is active. */
  idlePollMs?: number;
  /** Coalescing delay for IDLE notifications before syncing INBOX. */
  idleDebounceMs?: number;
  /** Close the on-demand interactive IMAP connection after this much idle time. */
  interactiveIdleMs?: number;
  backoff?: { minMs: number; maxMs: number };
  /** Read the Sent folder and nothing else (a send-only account). */
  sentOnly?: boolean;
};

export type FetchPriority = "interactive" | "background";

const ROLE_ORDER: MailboxRole[] = ["inbox", "drafts", "sent", "archive", "spam", "trash"];
const GENERIC_ROLES = new Set<MailboxRole>(ROLE_ORDER);
const GMAIL_SYNC_ROLES: MailboxRole[] = ["trash", "spam", "all"]; // All Mail last: label and location changes settle first

const isAuthError = (e: unknown): boolean => e instanceof FlintError && e.code === "auth";
const isNetworkError = (e: unknown): boolean => e instanceof FlintError && e.code === "network";

/**
 * Consecutive rejected logins before the account shows "Sign in again". Gmail refuses a valid app password for a while
 * when it sees many logins close together, so the first few count as temporary.
 */
const AUTH_RETRIES = 4;
/** Loopback bridges (Proton Mail Bridge) can briefly refuse auth while restarting or waking from sleep. */
const LOOPBACK_AUTH_RETRIES = 6;
/** First wait after a rejected login; it doubles up to the backoff maximum. */
const AUTH_BACKOFF_MS = 30_000;
const LOOPBACK_AUTH_BACKOFF_MS = 5_000;
/** Messages whose bodies are prefetched per mailbox lock. */
const PREFETCH_CHUNK = 5;
const IDLE_DEBOUNCE_MS = 400;
const INTERACTIVE_IDLE_MS = 60_000;
const FOLDER_LIST_TTL_MS = 10 * 60 * 1000;
const NORMAL_FULL_FLAG_CYCLES = 15;
const NORMAL_FULL_FLAG_MS = 30 * 60 * 1000;
const BULK_FULL_FLAG_CYCLES = 60;
const BULK_FULL_FLAG_MS = 120 * 60 * 1000;
const IDLE_FAST_EXIT_MS = 500;
const IDLE_MAX_BACKOFF_MS = 15_000;

/**
 * Keeps one account's local store in step with its IMAP server: initial and incremental sync, IDLE,
 * reconnect with backoff, on-demand bodies and attachments. Also the account's ImapRunner for server actions.
 */
export class AccountSync implements ImapRunner {
  readonly #o: AccountSyncOptions;
  readonly #now: () => number;
  #status: SyncStatus;
  #client: ImapFlow | null = null;
  #connecting: Promise<ImapFlow> | null = null;
  #interactiveClient: ImapFlow | null = null;
  #interactiveConnecting: Promise<ImapFlow> | null = null;
  #interactiveIdleTimer: ReturnType<typeof setTimeout> | null = null;
  #interactiveActive = 0;
  #idleClient: ImapFlow | null = null;
  #idleWakeTimer: ReturnType<typeof setTimeout> | null = null;
  #inboxFastPending = false;
  #cachedFolders: { client: ImapFlow; folders: Folder[]; at: number } | null = null;
  #lastFullFlagSync = new Map<number, number>();
  #lastFullSyncAt = 0;
  #connectGen = 0;
  #stopped = true;
  #suspended = false;
  #abort = new AbortController();
  #loop: Promise<void> | null = null;
  #wakeResolve: (() => void) | null = null;
  #stopResolve: (() => void) | null = null;
  #pendingWake = false;
  #resumed = false;
  #cycle: Promise<void> = Promise.resolve();
  /** EXISTS and UIDNEXT at each folder's last expunge check. */
  #lastSeen = new Map<number, string>();
  readonly #bodyFetches = new Map<number, Promise<void>>();
  readonly #attachmentFetches = new Map<number, Promise<Buffer>>();
  #cycles = 0;
  readonly actions: ServerActions;

  constructor(options: AccountSyncOptions) {
    this.#o = options;
    this.#now = options.now ?? Date.now;
    this.#status = { accountId: options.accountId, state: "idle" };
    const self = this;
    const interactiveRunner: ImapRunner = {
      run: (fn) => this.#runInteractive(fn),
      get signal() { return self.#abort.signal; },
    };
    this.actions = new ServerActions(options.store, options.accountId, interactiveRunner);
  }

  get signal(): AbortSignal {
    return this.#abort.signal;
  }

  status(): SyncStatus {
    return this.#status;
  }

  /** Starts the sync loop. Returns at once; progress arrives as sync events. */
  start(): void {
    if (!this.#stopped) return;
    this.#stopped = false;
    this.#suspended = false;
    if (this.#abort.signal.aborted) this.#abort = new AbortController();
    this.#loop = this.#runLoop();
  }

  /** The computer is going to sleep: cancel timers and drop sockets cleanly so half-open connections don't linger. */
  suspend(): void {
    if (this.#stopped || this.#suspended) return;
    this.#suspended = true;
    this.#clearIdleWakeTimer();
    this.#clearInteractiveIdleTimer();
    this.#closeClients(true);
    this.#stopResolve?.();
    this.#wake();
  }

  /** The computer woke or came back online: tear down stale sockets, reconnect now and reset retry backoff. */
  resume(): void {
    if (this.#stopped) return;
    this.#suspended = false;
    this.#resumed = true;
    this.#inboxFastPending = false;
    this.#clearIdleWakeTimer();
    this.#clearInteractiveIdleTimer();
    this.#closeClients(true);
    this.#stopResolve?.();
    this.#wake();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#suspended = false;
    this.#abort.abort();
    this.#clearIdleWakeTimer();
    this.#clearInteractiveIdleTimer();
    this.#stopResolve?.();
    this.#wake();
    this.#closeClients(false);
    await this.#loop?.catch(() => undefined);
    this.#loop = null;
  }

  /** Runs one full sync cycle now and resolves when it finishes. Rejects with the sync error. */
  syncNow(): Promise<void> {
    this.#inboxFastPending = false;
    return this.#runCycle({ inboxOnly: false, forceList: true });
  }

  #runCycle(opts: { inboxOnly: boolean; forceList: boolean }): Promise<void> {
    const next = this.#cycle.catch(() => undefined).then(() => this.#syncCycle(opts));
    this.#cycle = next;
    return next;
  }

  /** Syncs one folder on demand, such as a user folder opened for the first time. It stays in the sync set afterwards. */
  async syncFolderNow(folderId: number): Promise<void> {
    const folder = this.#o.store.requireFolder(folderId);
    const client = await this.#ensureClient();
    const gmail = this.#isGmail(client);
    await this.#syncOneFolder(client, folder, gmail);
  }

  /**
   * Fetches the next batch of older mail for these folders (history below what was synced). Resolves with how many
   * messages arrived and whether any folder still has older mail on the server.
   */
  async loadOlder(folderIds: number[], batch?: number): Promise<BackfillResult> {
    const client = await this.#ensureClient();
    const gmail = this.#gmailMode(client);
    const pending: Batch[] = [];
    const total: BackfillResult = { loaded: 0, hasMore: false };
    for (const id of folderIds) {
      const folder = this.#o.store.requireFolder(id);
      const r = await this.#withFolderLock(client, folder, gmail, pending, (d, f) => backfillFolder(d, f, batch));
      total.loaded += r.loaded;
      total.hasMore = total.hasMore || r.hasMore;
    }
    await this.#afterBatches(pending, gmail);
    return total;
  }

  /**
   * Asks the server to search for a parsed query and ingests matching messages that are not local yet. Gmail gets
   * X-GM-RAW; other servers get IMAP criteria in the folders the query points at.
   */
  async searchServer(parsed: ParsedSearch): Promise<{ found: number; added: number }> {
    const { store } = this.#o;
    const client = await this.#ensureClient();
    const gmail = this.#gmailMode(client);
    const pending: Batch[] = [];
    const total = { found: 0, added: 0 };
    const plan = gmail ? this.#gmailSearchPlan(parsed) : this.#imapSearchPlan(parsed);
    for (const { folder, criteria } of plan) {
      const r = await this.#withFolderLock(client, store.requireFolder(folder.id), gmail, pending, (d, f) => searchFolder(d, f, criteria));
      total.found += r.found;
      total.added += r.added;
    }
    await this.#afterBatches(pending, gmail);
    return total;
  }

  #gmailMode(client: ImapFlow): boolean {
    const { store, accountId } = this.#o;
    return this.#isGmail(client) && store.getFolderByRole(accountId, "all") !== null;
  }

  #gmailSearchPlan(parsed: ParsedSearch): { folder: Folder; criteria: SearchObject }[] {
    const { store, accountId } = this.#o;
    const raw = buildGmailRaw(parsed);
    if (!raw) return [];
    const wants = inTargets(parsed).roles;
    const role: MailboxRole = wants.includes("trash") ? "trash" : wants.includes("spam") ? "spam" : "all";
    const folder = store.getFolderByRole(accountId, role);
    return folder ? [{ folder, criteria: { gmraw: raw } }] : [];
  }

  #imapSearchPlan(parsed: ParsedSearch): { folder: Folder; criteria: SearchObject }[] {
    const { store, accountId } = this.#o;
    const criteria = buildImapCriteria(parsed);
    if (!criteria) return [];
    const { roles, names } = inTargets(parsed);
    const synced = store.listFolders(accountId).filter((f) => store.getFolderSyncState(f.id).uidNext !== null);
    const picked = roles.length || names.length
      ? synced.filter((f) => (f.role !== null && roles.includes(f.role)) || names.includes(f.name.toLowerCase()))
      : synced.filter((f) => f.role === "inbox" || f.role === "sent" || f.role === "archive" || f.role === null);
    return picked.map((folder) => ({ folder, criteria }));
  }

  async #withFolderLock<T>(client: ImapFlow, folder: Folder, gmail: boolean, pending: Batch[], fn: (d: FolderSyncDeps, f: Folder) => Promise<T>): Promise<T> {
    const { store, accountId } = this.#o;
    const deps: FolderSyncDeps = {
      store, accountId, client, gmail, now: this.#now,
      labelPaths: (labels) => gmailLabelPaths(labels, (role) => store.getFolderByRole(accountId, role)?.path ?? null),
      initialDays: () => store.getSettings().sync.initialDays,
      collect: (b) => pending.push(b),
      changed: (ids) => this.#emitChanged(ids),
      progress: () => undefined,
    };
    const lock = await client.getMailboxLock(folder.path, { readOnly: true });
    try {
      return await fn(deps, folder);
    } finally {
      lock.release();
    }
  }

  async run<T>(fn: (client: ImapFlow) => Promise<T>): Promise<T> {
    return fn(await this.#ensureClient());
  }

  /**
   * Re-fetches the categorization headers (FETCH_HEADERS) for stored messages and merges them in. Older syncs
   * stored fewer headers; this lets a newer categorizer see the same signals new mail has. Returns messages updated.
   */
  async refreshHeaders(targets: { folderId: number; folderPath: string; uids: number[] }[]): Promise<number> {
    let updated = 0;
    for (const t of targets) {
      for (const part of chunks(t.uids, 200)) {
        const range = compressUidRanges(part);
        if (!range) continue;
        const fetched = await this.run((c) => withMailbox(c, t.folderPath, () => c.fetchAll(range, { uid: true, headers: [...FETCH_HEADERS] }, { uid: true }), true));
        const items = fetched.map((m) => {
          const { references: _refs, ...selected } = parseHeaders(m.headers);
          return { uid: m.uid, headers: selected };
        });
        updated += this.#o.store.mergeHeaders(t.folderId, items);
      }
    }
    return updated;
  }

  // ---------- bodies and attachments ----------

  /**
   * Downloads and stores the text and html of a message. No-op when the body is already stored. Callers asking for a
   * body already on its way (the reader, the summary and quick replies all want the same thread) share one download.
   */
  fetchBody(messageRowId: number, opts?: { priority?: FetchPriority }): Promise<void> {
    const pending = this.#bodyFetches.get(messageRowId);
    if (pending) return pending;
    const priority = opts?.priority ?? "interactive";
    const fetching = this.#downloadBody(messageRowId, priority).finally(() => this.#bodyFetches.delete(messageRowId));
    this.#bodyFetches.set(messageRowId, fetching);
    return fetching;
  }

  async #downloadBody(messageRowId: number, priority: FetchPriority): Promise<void> {
    const { store } = this.#o;
    const msg = store.getMessage(messageRowId);
    if (!msg) throw new FlintError("not_found", "That message no longer exists.");
    if (msg.bodyLoaded) return;
    const loc = store.getMessageLocations([messageRowId])[0];
    if (!loc) throw new FlintError("not_found", "That message no longer exists.");
    const exec = <T>(fn: (c: ImapFlow) => Promise<T>): Promise<T> =>
      priority === "background" ? this.run(fn) : this.#runInteractive(fn);
    const body = await exec((c) => withMailbox(c, loc.folderPath, async () => {
      const loaded = await loadBody(c, loc.uid);
      if (loaded) await captureInvite(c, { store, accountId: loc.accountId, messageRowId, uid: loc.uid, now: this.#now() });
      return loaded;
    }, true));
    if (!body) throw new FlintError("not_found", "That message is no longer on the server.");
    store.setBody(messageRowId, { text: body.text, html: body.html });
    this.#emitChanged([loc.threadId]);
  }

  /** The attachment's bytes. Downloaded once, then served from dataDir/attachments. */
  fetchAttachment(attachmentId: number, opts?: { priority?: FetchPriority }): Promise<Buffer> {
    const pending = this.#attachmentFetches.get(attachmentId);
    if (pending) return pending;
    const priority = opts?.priority ?? "interactive";
    const work = this.#downloadAttachment(attachmentId, priority).finally(() => this.#attachmentFetches.delete(attachmentId));
    this.#attachmentFetches.set(attachmentId, work);
    return work;
  }

  async #downloadAttachment(attachmentId: number, priority: FetchPriority): Promise<Buffer> {
    const { store, dataDir } = this.#o;
    const att = store.getAttachment(attachmentId);
    if (!att) throw new FlintError("not_found", "That attachment no longer exists.");
    const cached = await readCached(att.cachedPath);
    if (cached) return cached;
    const loc = store.getMessageLocations([att.messageRowId])[0];
    if (!loc) throw new FlintError("not_found", "That message no longer exists.");
    const exec = <T>(fn: (c: ImapFlow) => Promise<T>): Promise<T> =>
      priority === "background" ? this.run(fn) : this.#runInteractive(fn);
    const data = await exec((c) => withMailbox(c, loc.folderPath, () => downloadPart(c, loc.uid, att.part), true));
    const path = attachmentPath(dataDir, loc.accountId, att.messageRowId, att.id, att.filename);
    await writeCached(path, data);
    store.setAttachmentCachedPath(att.id, path);
    return data;
  }

  // ---------- loop ----------

  #setStatus(patch: Partial<SyncStatus>): void {
    const next: SyncStatus = { ...this.#status, ...patch };
    if (patch.error === undefined && "error" in patch) delete next.error;
    if (patch.progress === undefined && "progress" in patch) delete next.progress;
    this.#status = next;
    this.#o.emit({ type: "sync", status: next });
  }

  #wake(): void {
    if (this.#wakeResolve) {
      const r = this.#wakeResolve;
      this.#wakeResolve = null;
      r();
    } else {
      this.#pendingWake = true;
    }
  }

  #clearIdleWakeTimer(): void {
    if (this.#idleWakeTimer) {
      clearTimeout(this.#idleWakeTimer);
      this.#idleWakeTimer = null;
    }
  }

  #clearInteractiveIdleTimer(): void {
    if (this.#interactiveIdleTimer) {
      clearTimeout(this.#interactiveIdleTimer);
      this.#interactiveIdleTimer = null;
    }
  }

  #scheduleIdleWake(): void {
    if (this.#stopped || this.#suspended) return;
    this.#inboxFastPending = true;
    const ms = this.#o.idleDebounceMs ?? IDLE_DEBOUNCE_MS;
    if (ms <= 0) { this.#wake(); return; }
    if (this.#idleWakeTimer) return;
    this.#idleWakeTimer = setTimeout(() => {
      this.#idleWakeTimer = null;
      if (!this.#stopped && !this.#suspended) this.#wake();
    }, ms);
    this.#idleWakeTimer.unref?.();
  }

  #sleepUntilWake(ms: number): Promise<void> {
    if (this.#pendingWake || this.#stopped) {
      this.#pendingWake = false;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.#wakeResolve = null; resolve(); }, ms);
      timer.unref?.();
      this.#wakeResolve = () => { clearTimeout(timer); resolve(); };
    });
  }

  /** Waits `ms`, ending early only when sync stops, suspends or resumes. Mail events don't cut it short. */
  #pause(ms: number): Promise<void> {
    if (this.#stopped || this.#suspended) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.#stopResolve = null; resolve(); }, ms);
      timer.unref?.();
      this.#stopResolve = () => { clearTimeout(timer); this.#stopResolve = null; resolve(); };
    });
  }

  #isBridgeLikeAccount(): boolean {
    const account = this.#o.store.getAccount(this.#o.accountId);
    if (!account || !isLoopback(account.imapHost)) return false;
    return account.imapPort === 1143 || this.#cycles > 0;
  }

  async #runLoop(): Promise<void> {
    const backoff = this.#o.backoff ?? { minMs: 5000, maxMs: 5 * 60 * 1000 };
    const authStartFor = (loopback: boolean) =>
      Math.max(backoff.minMs, Math.min(loopback ? LOOPBACK_AUTH_BACKOFF_MS : AUTH_BACKOFF_MS, backoff.maxMs));
    let delay = backoff.minMs;
    let authDelay = authStartFor(this.#isBridgeLikeAccount());
    let authFailures = 0;
    while (!this.#stopped) {
      if (this.#suspended) {
        await this.#sleepUntilWake(60 * 60 * 1000);
        continue;
      }
      try {
        const pollInterval = this.#idleClient ? (this.#o.idlePollMs ?? 10 * 60 * 1000) : (this.#o.pollMs ?? 2 * 60 * 1000);
        const fullDue = this.#cycles === 0 || (this.#now() - this.#lastFullSyncAt) >= pollInterval;
        const inboxOnly = this.#inboxFastPending && !fullDue;
        this.#inboxFastPending = false;
        await this.#runCycle({ inboxOnly, forceList: false });
        delay = backoff.minMs;
        authDelay = authStartFor(this.#isBridgeLikeAccount());
        authFailures = 0;
        if (!this.#stopped && !this.#suspended) await this.#startIdle();
        if (!this.#stopped && !this.#suspended) {
          await this.#sleepUntilWake(this.#idleClient ? (this.#o.idlePollMs ?? 10 * 60 * 1000) : (this.#o.pollMs ?? 2 * 60 * 1000));
        }
      } catch (error) {
        if (this.#stopped) break;
        if (this.#suspended) continue;
        this.#closeClients(false);
        const loopback = this.#isBridgeLikeAccount();
        if (this.#resumed) {
          this.#resumed = false;
          delay = backoff.minMs;
          authDelay = authStartFor(loopback);
          if (loopback) authFailures = 0;
        }
        // A rejected login is often temporary (Gmail refusing a burst of logins, Proton Bridge unlocking after wake/restart).
        // Say "Sign in again" only after several in a row, and keep retrying after that too, so a refusal that clears on its
        // own needs nothing from the user. Wakes don't shorten the wait, or a run of mail events would become a run of logins.
        if (isAuthError(error)) {
          authFailures += 1;
          const retryLimit = loopback ? LOOPBACK_AUTH_RETRIES : AUTH_RETRIES;
          const showSignIn = authFailures > retryLimit;
          log.warn("sign-in rejected", { account: this.#o.accountId, attempt: authFailures, reason: (error as Error).message });
          this.#setStatus(showSignIn
            ? { state: "auth_error", error: "Sign in again.", progress: undefined }
            : { state: "error", error: "The server refused the sign-in. Trying again shortly.", progress: undefined });
          await this.#pause(authDelay);
          authDelay = Math.min(authDelay * 2, backoff.maxMs);
          continue;
        }
        const offline = isNetworkError(error) || ["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "ECONNRESET", "EAI_AGAIN", "NoConnection"].includes((error as { code?: string }).code ?? "");
        this.#setStatus({ state: offline ? "offline" : "error", error: (error as Error).message, progress: undefined });
        log.warn("sync failed", { account: this.#o.accountId, reason: (error as Error).message });
        await this.#sleepUntilWake(delay);
        delay = Math.min(delay * 2, backoff.maxMs);
      }
    }
  }

  // ---------- connections ----------

  async #ensureClient(): Promise<ImapFlow> {
    if (this.#client?.usable) return this.#client;
    if (this.#connecting) return this.#connecting;
    this.#connecting = this.#connect().finally(() => { this.#connecting = null; });
    return this.#connecting;
  }

  async #ensureInteractiveClient(): Promise<ImapFlow> {
    if (this.#interactiveClient?.usable) return this.#interactiveClient;
    if (this.#interactiveConnecting) return this.#interactiveConnecting;
    this.#interactiveConnecting = this.#connectInteractive().finally(() => { this.#interactiveConnecting = null; });
    return this.#interactiveConnecting;
  }

  async #runInteractive<T>(fn: (client: ImapFlow) => Promise<T>): Promise<T> {
    this.#clearInteractiveIdleTimer();
    this.#interactiveActive += 1;
    try {
      return await fn(await this.#ensureInteractiveClient());
    } finally {
      this.#interactiveActive -= 1;
      this.#armInteractiveIdleTimer();
    }
  }

  #armInteractiveIdleTimer(): void {
    if (this.#interactiveActive > 0 || !this.#interactiveClient || this.#stopped || this.#suspended) return;
    this.#clearInteractiveIdleTimer();
    const idleMs = this.#o.interactiveIdleMs ?? INTERACTIVE_IDLE_MS;
    this.#interactiveIdleTimer = setTimeout(() => {
      this.#interactiveIdleTimer = null;
      if (this.#interactiveActive > 0) return;
      const c = this.#interactiveClient;
      this.#interactiveClient = null;
      if (c) {
        if (typeof c.logout === "function") c.logout().catch(() => c.close());
        else c.close();
      }
    }, idleMs);
    this.#interactiveIdleTimer.unref?.();
  }

  async #open(opts?: { idle?: boolean }): Promise<ImapFlow> {
    const account = this.#o.store.requireAccount(this.#o.accountId);
    const auth = await this.#o.getAuth();
    const client = (this.#o.createClient ?? ((a, au, o) => createImapClient(a, au, o)))(account, auth, opts);
    client.on("error", (e: Error) => log.warn("imap error", { account: account.id, reason: e.message }));
    try {
      await client.connect();
    } catch (error) {
      client.close();
      throw describeConnectError(error, "IMAP", account.imapHost);
    }
    this.#adoptGmailProvider(account, client);
    return client;
  }

  /**
   * A server that advertises X-GM-EXT-1 is Gmail (Workspace, a custom domain, an IMAP account added by hand). Mark the
   * account so label-aware sync is used. Only before any mail is stored: switching later would re-ingest everything.
   */
  #adoptGmailProvider(account: Account, client: ImapFlow): void {
    const { store, accountId } = this.#o;
    if (account.provider === "gmail" || !client.capabilities.has("X-GM-EXT-1") || store.accountHasMessages(accountId)) return;
    store.updateAccount(accountId, { provider: "gmail" });
    log.info("server is Gmail, using label-aware sync", { account: accountId });
  }

  async #connect(): Promise<ImapFlow> {
    const gen = this.#connectGen;
    const client = await this.#open({ idle: false });
    if (this.#suspended || gen !== this.#connectGen) {
      try { client.close(); } catch { /* ignore */ }
      throw new FlintError("network", "Sync stopped while connecting.");
    }
    client.on("close", () => {
      if (this.#client === client) {
        this.#client = null;
        this.#cachedFolders = null;
        if (!this.#stopped && !this.#suspended) this.#wake();
      }
    });
    this.#client = client;
    this.#cachedFolders = null;
    return client;
  }

  async #connectInteractive(): Promise<ImapFlow> {
    const gen = this.#connectGen;
    const client = await this.#open({ idle: false });
    if (this.#suspended || gen !== this.#connectGen) {
      try { client.close(); } catch { /* ignore */ }
      throw new FlintError("network", "Sync stopped while connecting.");
    }
    client.on("close", () => {
      if (this.#interactiveClient === client) {
        this.#interactiveClient = null;
        this.#clearInteractiveIdleTimer();
      }
    });
    this.#interactiveClient = client;
    return client;
  }

  async #startIdle(): Promise<void> {
    if (this.#idleClient?.usable) return;
    this.#idleClient = null;
    const gen = this.#connectGen;
    const box = this.#o.sentOnly ? this.#o.store.getFolderByRole(this.#o.accountId, "sent")?.path : "INBOX";
    if (!box) return;
    let client: ImapFlow;
    try {
      client = await this.#open({ idle: true });
    } catch (error) {
      log.warn("idle connection failed", { reason: (error as Error).message });
      return;
    }
    if (this.#stopped || this.#suspended || gen !== this.#connectGen) {
      try { client.close(); } catch { /* ignore */ }
      return;
    }
    if (!client.capabilities.has("IDLE")) {
      await client.logout().catch(() => client.close());
      return;
    }
    try {
      await client.mailboxOpen(box, { readOnly: true });
    } catch (error) {
      log.warn("idle could not open the mailbox", { reason: (error as Error).message });
      client.close();
      return;
    }
    if (this.#stopped || this.#suspended || gen !== this.#connectGen) {
      try { client.close(); } catch { /* ignore */ }
      return;
    }
    const wake = () => this.#scheduleIdleWake();
    client.on("exists", wake);
    client.on("expunge", wake);
    client.on("flags", wake);
    client.on("close", () => {
      if (this.#idleClient === client) {
        this.#idleClient = null;
        if (!this.#stopped && !this.#suspended) this.#wake();
      }
    });
    this.#idleClient = client;
    void (async () => {
      let fastReturns = 0;
      try {
        while (!this.#stopped && !this.#suspended && this.#idleClient === client && client.usable) {
          const startedAt = this.#now();
          await client.idle();
          if (this.#stopped || this.#suspended || this.#idleClient !== client || !client.usable) break;
          if (this.#now() - startedAt < IDLE_FAST_EXIT_MS) {
            fastReturns += 1;
            const backoffMs = Math.min(IDLE_FAST_EXIT_MS * 2 ** Math.min(fastReturns - 1, 5), IDLE_MAX_BACKOFF_MS);
            await this.#pause(backoffMs);
          } else {
            fastReturns = 0;
          }
        }
      } catch (error) {
        log.debug("idle ended", { reason: (error as Error).message });
      } finally {
        if (this.#idleClient === client) {
          this.#idleClient = null;
          try { client.close(); } catch { /* ignore */ }
          if (!this.#stopped && !this.#suspended) this.#wake();
        }
      }
    })();
  }

  #closeClients(force = false): void {
    this.#connectGen += 1;
    for (const c of [this.#client, this.#interactiveClient, this.#idleClient]) {
      if (!c) continue;
      if (force || typeof c.logout !== "function") {
        try { c.close(); } catch { /* ignore */ }
      } else {
        c.logout().catch(() => c.close());
      }
    }
    this.#client = null;
    this.#interactiveClient = null;
    this.#idleClient = null;
    this.#cachedFolders = null;
  }

  // ---------- cycle ----------

  #isGmail(client: ImapFlow): boolean {
    return !this.#o.sentOnly && this.#o.store.requireAccount(this.#o.accountId).provider === "gmail" && client.capabilities.has("X-GM-EXT-1");
  }

  #emitChanged(threadIds: ThreadId[]): void {
    if (threadIds.length) this.#o.emit({ type: "mail_changed", accountId: this.#o.accountId, threadIds: [...new Set(threadIds)] });
  }

  #discoverFolders(list: Awaited<ReturnType<ImapFlow["list"]>>): Folder[] {
    const { store, accountId, sentOnly } = this.#o;
    if (sentOnly) {
      const sent = classifyMailboxes(list).find((e) => e.role === "sent");
      return sent ? [store.adoptSentFolder(accountId, sent)] : [];
    }
    return classifyMailboxes(list).map((e) => store.upsertFolder(accountId, { path: e.path, name: e.name, delimiter: e.delimiter, role: e.role, specialUse: e.specialUse }));
  }

  #targets(folders: Folder[], gmail: boolean): Folder[] {
    if (gmail) {
      const byRole = new Map(folders.filter((f) => f.role).map((f) => [f.role!, f] as const));
      return GMAIL_SYNC_ROLES.map((r) => byRole.get(r)).filter((f): f is Folder => Boolean(f));
    }
    const picked = new Map<MailboxRole, Folder>();
    for (const f of folders) if (f.role && GENERIC_ROLES.has(f.role) && !picked.has(f.role)) picked.set(f.role, f);
    const ordered = ROLE_ORDER.map((r) => picked.get(r)).filter((f): f is Folder => Boolean(f));
    const extra = folders.filter((f) => !f.role && this.#o.store.getFolderSyncState(f.id).uidValidity !== null);
    return [...ordered, ...extra];
  }

  #shouldFullFlagSync(folder: Folder): boolean {
    const now = this.#now();
    const lastFull = this.#lastFullFlagSync.get(folder.id);
    if (lastFull === undefined) {
      // First cycle: keep startup fast on large non-CONDSTORE folders (folders <= RECENT_FLAG_WINDOW always sync all UIDs).
      this.#lastFullFlagSync.set(folder.id, now);
      return false;
    }
    const bulk = folder.role === "spam" || folder.role === "trash";
    const cycleMod = bulk ? BULK_FULL_FLAG_CYCLES : NORMAL_FULL_FLAG_CYCLES;
    const maxAge = bulk ? BULK_FULL_FLAG_MS : NORMAL_FULL_FLAG_MS;
    if (this.#cycles > 0 && (this.#cycles % cycleMod === 0 || now - lastFull >= maxAge)) {
      this.#lastFullFlagSync.set(folder.id, now);
      return true;
    }
    return false;
  }

  async #listFolders(client: ImapFlow, forceList: boolean): Promise<Folder[]> {
    const now = this.#now();
    if (!forceList && this.#cachedFolders && this.#cachedFolders.client === client && now - this.#cachedFolders.at < FOLDER_LIST_TTL_MS) {
      return this.#cachedFolders.folders;
    }
    const folders = this.#discoverFolders(await client.list());
    this.#cachedFolders = { client, folders, at: now };
    return folders;
  }

  async #syncCycle(opts: { inboxOnly: boolean; forceList: boolean } = { inboxOnly: false, forceList: false }): Promise<void> {
    const client = await this.#ensureClient();
    this.#setStatus({ state: "syncing", error: undefined });
    await this.#o.beforeSync?.().catch((e: Error) => log.warn("sending waiting changes failed", { reason: e.message }));
    const folders = await this.#listFolders(client, opts.forceList);
    // Gmail sync reads All Mail. When the user hides it from IMAP there is nothing to read the inbox from, so fall
    // back to the generic folder set (INBOX, Sent, ...) instead of syncing an empty mailbox without any error.
    const gmail = this.#isGmail(client) && folders.some((f) => f.role === "all");
    if (this.#isGmail(client) && !gmail) log.warn("Gmail hides All Mail from IMAP; syncing folders directly", { account: this.#o.accountId });
    const allTargets = this.#targets(folders, gmail);
    let targets = allTargets;
    if (opts.inboxOnly) {
      const fastRole: MailboxRole = gmail ? "all" : "inbox";
      const fast = allTargets.find((f) => f.role === fastRole);
      if (fast) targets = [fast];
    }
    const pending: Batch[] = [];
    try {
      for (const folder of targets) {
        const fullFlagSync = opts.inboxOnly ? false : this.#shouldFullFlagSync(folder);
        await this.#syncOneFolder(client, folder, gmail, pending, fullFlagSync);
      }
      if (!opts.inboxOnly) {
        this.#cycles += 1;
        this.#lastFullSyncAt = this.#now();
      }
      // On Gmail, destructive All Mail expunge reconciliation must wait until Trash and Spam have synced first
      // (a full cycle), otherwise moving a message to Trash in Gmail web would drop local thread state first.
      if (!(gmail && opts.inboxOnly)) {
        for (const folder of targets) await this.#reconcile(client, folder);
      }
    } catch (error) {
      // A dropped connection mid-sync must not lose the follow-up work for batches that were already ingested
      // (their rows exist, so a retry would not collect them again).
      await this.#afterBatches(pending, gmail).catch((e: Error) => log.warn("follow-up after interrupted sync failed", { reason: e.message }));
      throw error;
    }
    await this.#afterBatches(pending, gmail);
    this.#setStatus({ state: "idle", error: undefined, progress: undefined, lastSyncAt: this.#now() });
  }

  async #syncOneFolder(client: ImapFlow, folder: Folder, gmail: boolean, sink?: Batch[], fullFlagSync = true): Promise<void> {
    const { store, accountId } = this.#o;
    const pending: Batch[] = sink ?? [];
    const deps: FolderSyncDeps = {
      store, accountId, client, gmail, now: this.#now,
      labelPaths: (labels) => gmailLabelPaths(labels, (role) => store.getFolderByRole(accountId, role)?.path ?? null),
      initialDays: () => store.getSettings().sync.initialDays,
      collect: (b) => pending.push(b),
      changed: (ids) => this.#emitChanged(ids),
      progress: (progress) => this.#setStatus({ state: "syncing", progress }),
      fullFlagSync,
    };
    const lock = await client.getMailboxLock(folder.path);
    try {
      await syncFolder(deps, store.requireFolder(folder.id));
    } finally {
      lock.release();
    }
    if (!sink) await this.#afterBatches(pending, gmail);
  }

  async #reconcile(client: ImapFlow, folder: Folder): Promise<void> {
    const lock = await client.getMailboxLock(folder.path, { readOnly: true });
    try {
      // The count alone misses one message arriving while another is expunged (a late server Sent copy that
      // fileSentCopy then deletes); UIDNEXT moves on every arrival.
      const seen = client.mailbox ? `${client.mailbox.exists}:${client.mailbox.uidNext}` : "0:0";
      const periodic = this.#cycles % 15 === 0;
      if (!periodic && this.#lastSeen.get(folder.id) === seen) return;
      await reconcileExpunges({ store: this.#o.store, client, changed: (ids) => this.#emitChanged(ids) }, folder);
      this.#lastSeen.set(folder.id, seen);
    } finally {
      lock.release();
    }
  }

  /** Work that talks to the server again (rule actions, body prefetch) runs after the mailbox lock is released. */
  async #afterBatches(batches: Batch[], gmail: boolean): Promise<void> {
    const { store, accountId, emit } = this.#o;
    const inboxPath = store.getFolderByRole(accountId, "inbox")?.path ?? null;
    const windowMs = store.getSettings().sync.bodiesForRecentDays * DAY;
    for (const batch of batches) {
      await this.#prefetchBodies(batch, gmail, inboxPath, windowMs);
      if (batch.evaluated) {
        const touched = await applyOutcomeActions({ store, accountId, actions: this.actions, emit }, batch.outcomes);
        this.#emitChanged(touched);
        for (const event of newMailEvents({ store, accountId }, batch, inboxPath, this.#now())) emit(event);
      }
    }
  }

  async #prefetchBodies(batch: Batch, gmail: boolean, inboxPath: string | null, windowMs: number): Promise<void> {
    const cutoff = this.#now() - windowMs;
    const byUid = new Map(batch.items.map((i) => [i.uid, i]));
    const wanted = batch.outcomes.filter((o) => {
      const item = byUid.get(o.uid);
      if (!item || item.date < cutoff) return false;
      return gmail ? Boolean(item.gmLabels && inboxPath && item.gmLabels.includes(inboxPath)) : batch.folder.role === (this.#o.sentOnly ? "sent" : "inbox");
    });
    if (wanted.length === 0) return;
    // Small chunks, each under its own mailbox lock, so thread opens, attachment downloads and server actions
    // queued on the same connection are served between chunks instead of waiting for the whole batch.
    for (let i = 0; i < wanted.length; i += PREFETCH_CHUNK) {
      const chunk = wanted.slice(i, i + PREFETCH_CHUNK);
      try {
        await this.run((c) => withMailbox(c, batch.folder.path, async () => {
          const changed: ThreadId[] = [];
          for (const o of chunk) {
            try {
              const body = await loadBody(c, o.uid, batch.structures.get(o.uid));
              if (!body) continue;
              this.#o.store.setBody(o.messageRowId, { text: body.text, html: body.html });
              await captureInvite(c, { store: this.#o.store, accountId: this.#o.accountId, messageRowId: o.messageRowId, uid: o.uid, now: this.#now() });
              changed.push(o.threadId);
            } catch (error) {
              log.debug("body prefetch skipped a message", { reason: (error as Error).message });
            }
          }
          this.#emitChanged(changed);
        }, true));
      } catch (error) {
        log.warn("body prefetch failed", { reason: (error as Error).message });
        return;
      }
    }
  }
}
