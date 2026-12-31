import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { ImapFlow } from "imapflow";
import { simpleParser, type AddressObject } from "mailparser";
import { logger } from "../log";
import type { ParsedSearch } from "../search";
import type { Store } from "../store";
import type { MessageLocation } from "../store/types";
import { FlintError, type Account, type AccountId, type Address, type SyncStatus } from "../types";
import { ServerActions, type ActionReport } from "./actions";
import type { ImapRunner } from "./runner";
import { AccountSync, type AccountSyncOptions, type FetchPriority } from "./sync/accountSync";
import { readCached, safeFilename, writeCached } from "./sync/attachments";
import { parseHeaders } from "./sync/headers";

const log = logger("mail.sendOnly");

/** Attachment parts saved here rather than on a server. */
const LOCAL_PART = "local-";

const DONE: ActionReport = { ok: true, errors: [], failedMessageIds: [] };

const noIncoming = (): FlintError => new FlintError("invalid", "This account only sends mail.");

/** Turning a send-only account off is how the user stops mail leaving from it. */
export function assertMaySend(account: Pick<Account, "sendOnly" | "enabled" | "email">): void {
  if (account.sendOnly && !account.enabled) throw new FlintError("invalid", `Sending from ${account.email} is off. Turn it on in Settings, Accounts.`);
}

const noServer: ImapRunner = { run: () => Promise.reject(noIncoming()) };

/** Archive, trash, pin and the rest for sent copies: the store change is the whole action. */
class LocalActions extends ServerActions {
  override async setSeen(): Promise<ActionReport> { return DONE; }
  override async setFlagged(): Promise<ActionReport> { return DONE; }
  override async setAnswered(): Promise<ActionReport> { return DONE; }
  override async archive(_locs: MessageLocation[]): Promise<ActionReport> { return DONE; }
  override async trash(): Promise<ActionReport> { return DONE; }
  override async spam(): Promise<ActionReport> { return DONE; }
  override async moveToInbox(): Promise<ActionReport> { return DONE; }
  override async moveToFolder(): Promise<ActionReport> { return DONE; }
  override async deleteForever(): Promise<ActionReport> { return DONE; }
}

/** Gmail keeps mail sent from its website and other apps in Sent, where replies to forwarded mail end up too. */
const readsSent = (account: Pick<Account, "provider" | "imapHost"> | null): boolean => account?.provider === "gmail" && account.imapHost !== "";

/**
 * The sync of an account that only sends. Its mail is the Sent copies kept on this computer and, on Gmail, what the Sent
 * folder there holds. That folder is only read: nothing done in Penfold changes it. Problems reading it are logged, not shown.
 */
export class SendOnlySync extends AccountSync {
  readonly #store: Store;
  readonly #accountId: AccountId;
  readonly #reads: boolean;
  readonly #emit: AccountSyncOptions["emit"];
  override readonly actions: ServerActions;

  constructor(options: AccountSyncOptions) {
    super({ ...options, sentOnly: true, emit: (event) => { if (event.type !== "sync") options.emit(event); } });
    this.#store = options.store;
    this.#accountId = options.accountId;
    this.#emit = options.emit;
    this.#reads = readsSent(options.store.getAccount(options.accountId));
    this.actions = new LocalActions(options.store, options.accountId, noServer);
  }

  override status(): SyncStatus { return { accountId: this.#accountId, state: "idle" }; }

  override start(): void {
    const threadIds = this.#store.joinSentReplies(this.#accountId);
    if (threadIds.length) this.#emit({ type: "mail_changed", accountId: this.#accountId, threadIds });
    if (this.#reads) super.start();
  }

  override async syncNow(): Promise<void> {
    if (!this.#reads) return;
    await super.syncNow().catch((e: Error) => log.warn("could not read Sent", { reason: e.message }));
  }
  /** The folder may not be matched to the server's yet, which a whole sync does first. */
  override syncFolderNow(): Promise<void> { return this.syncNow(); }
  override async loadOlder(folderIds: number[], batch?: number): Promise<{ loaded: number; hasMore: boolean }> {
    return this.#reads ? super.loadOlder(folderIds, batch) : { loaded: 0, hasMore: false };
  }
  override async searchServer(parsed: ParsedSearch): Promise<{ found: number; added: number }> {
    return this.#reads ? super.searchServer(parsed) : { found: 0, added: 0 };
  }
  override async refreshHeaders(): Promise<number> { return 0; }
  override async fetchBody(messageRowId: number, opts?: { priority?: FetchPriority }): Promise<void> { if (this.#reads) await super.fetchBody(messageRowId, opts); }
  override run<T>(fn: (client: ImapFlow) => Promise<T>): Promise<T> { return this.#reads ? super.run(fn) : Promise.reject(noIncoming()); }

  override async fetchAttachment(attachmentId: number, opts?: { priority?: FetchPriority }): Promise<Buffer> {
    const attachment = this.#store.getAttachment(attachmentId);
    const data = await readCached(attachment?.cachedPath ?? null);
    if (data) return data;
    if (this.#reads && attachment && !attachment.part.startsWith(LOCAL_PART)) return super.fetchAttachment(attachmentId, opts);
    throw new FlintError("not_found", "That attachment is no longer on this computer.");
  }
}

const addressesIn = (value: AddressObject | AddressObject[] | undefined): Address[] =>
  (value ? [value].flat() : []).flatMap((group) => group.value).flatMap((a) => (a.address ? [{ name: a.name ?? "", address: a.address }] : []));

/** Files a sent message in the account's Sent folder on this computer, attachments included. */
export async function storeSentCopy(store: Store, dataDir: string, accountId: AccountId, mime: Buffer, now: number): Promise<void> {
  const parsed = await simpleParser(mime, { keepCidLinks: true });
  const { references: _refs, ...headers } = parseHeaders(mime.subarray(0, Math.max(0, mime.indexOf("\r\n\r\n"))));
  const folder = store.ensureFolderByRole(accountId, "sent");
  const uid = store.sentCopyUid(folder.id, parsed.messageId ?? null);
  const files = parsed.attachments.map((a, i) => ({
    part: `${LOCAL_PART}${i + 1}`, filename: a.filename ?? `attachment-${i + 1}`, contentType: a.contentType, size: a.size,
    contentId: a.cid ?? null, inline: a.contentDisposition === "inline", content: a.content,
  }));
  // The files go to disk first: once the message shows in Sent, its attachments have to open.
  const dir = join(dataDir, "attachments", safeFilename(accountId, "account"), `sent-${randomUUID()}`);
  const saved = new Map<string, string>();
  for (const f of files) {
    const path = join(dir, `${f.part}-${safeFilename(f.filename)}`);
    try {
      await writeCached(path, f.content);
      saved.set(f.part, path);
    } catch (error) {
      // The mail has left; keep the copy of its text even when a file can't be saved.
      log.warn("could not keep a sent attachment", { reason: (error as Error).message });
    }
  }
  const [outcome] = store.ingestMessages(accountId, folder.id, [{
    uid,
    messageId: parsed.messageId ?? null, inReplyTo: parsed.inReplyTo ?? null, references: [parsed.references ?? []].flat(),
    subject: parsed.subject ?? "",
    from: addressesIn(parsed.from), to: addressesIn(parsed.to), cc: addressesIn(parsed.cc), bcc: addressesIn(parsed.bcc), replyTo: addressesIn(parsed.replyTo),
    date: parsed.date?.getTime() ?? now,
    flags: { seen: true, flagged: false, answered: false, draft: false },
    size: mime.length,
    hasAttachments: files.some((f) => !f.inline),
    headers,
    textBody: parsed.text ?? null, htmlBody: typeof parsed.html === "string" ? parsed.html : null,
    attachments: files.map(({ content: _content, ...info }) => info),
  }], { now, evaluate: false });
  if (!outcome) return;
  for (const info of store.listAttachments(outcome.messageRowId)) {
    const file = saved.get(info.part);
    if (file) store.setAttachmentCachedPath(info.id, file);
  }
}
