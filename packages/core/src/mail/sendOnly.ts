import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { simpleParser, type AddressObject } from "mailparser";
import { logger } from "../log";
import type { Store } from "../store";
import type { MessageLocation } from "../store/types";
import { FlintError, type Account, type AccountId, type Address } from "../types";
import { ServerActions, type ActionReport } from "./actions";
import type { ImapRunner } from "./runner";
import { AccountSync, type AccountSyncOptions } from "./sync/accountSync";
import { readCached, safeFilename, writeCached } from "./sync/attachments";
import { parseHeaders } from "./sync/headers";

const log = logger("mail.sendOnly");

const DONE: ActionReport = { ok: true, errors: [], failedMessageIds: [] };

const noIncoming = (): FlintError => new FlintError("invalid", "This account only sends mail.");

/** Turning a send-only account off is how the user stops mail leaving from it. */
export function assertMaySend(account: Pick<Account, "sendOnly" | "enabled" | "email">): void {
  if (account.sendOnly && !account.enabled) throw new FlintError("invalid", `Sending from ${account.email} is off. Turn it on in Settings, Accounts.`);
}

const noServer: ImapRunner = { run: () => Promise.reject(noIncoming()) };

/** Archive, trash, pin and the rest for mail that exists only on this computer: the store change is the whole action. */
class LocalActions extends ServerActions {
  override async setSeen(): Promise<ActionReport> { return DONE; }
  override async setFlagged(): Promise<ActionReport> { return DONE; }
  override async setAnswered(): Promise<ActionReport> { return DONE; }
  override async archive(_locs: MessageLocation[]): Promise<ActionReport> { return DONE; }
  override async trash(): Promise<ActionReport> { return DONE; }
  override async spam(): Promise<ActionReport> { return DONE; }
  override async moveToInbox(): Promise<ActionReport> { return DONE; }
  override async moveToFolder(): Promise<ActionReport> { return DONE; }
}

/** The sync of an account that only sends: it never connects, and its mail is the Sent copies kept on this computer. */
export class SendOnlySync extends AccountSync {
  readonly #store: Store;
  override readonly actions: ServerActions;

  constructor(options: AccountSyncOptions) {
    super(options);
    this.#store = options.store;
    this.actions = new LocalActions(options.store, options.accountId, noServer);
  }

  override start(): void {}
  override async syncNow(): Promise<void> {}
  override async syncFolderNow(): Promise<void> {}
  override async loadOlder(): Promise<{ loaded: number; hasMore: boolean }> { return { loaded: 0, hasMore: false }; }
  override async searchServer(): Promise<{ found: number; added: number }> { return { found: 0, added: 0 }; }
  override async refreshHeaders(): Promise<number> { return 0; }
  override async fetchBody(): Promise<void> {}
  override run<T>(): Promise<T> { return Promise.reject(noIncoming()); }

  override async fetchAttachment(attachmentId: number): Promise<Buffer> {
    const data = await readCached(this.#store.getAttachment(attachmentId)?.cachedPath ?? null);
    if (!data) throw new FlintError("not_found", "That attachment is no longer on this computer.");
    return data;
  }
}

const addressesIn = (value: AddressObject | AddressObject[] | undefined): Address[] =>
  (value ? [value].flat() : []).flatMap((group) => group.value).flatMap((a) => (a.address ? [{ name: a.name ?? "", address: a.address }] : []));

/** Files a sent message in the account's Sent folder on this computer, attachments included. */
export async function storeSentCopy(store: Store, dataDir: string, accountId: AccountId, mime: Buffer, now: number): Promise<void> {
  const parsed = await simpleParser(mime, { keepCidLinks: true });
  const { references: _refs, ...headers } = parseHeaders(mime.subarray(0, Math.max(0, mime.indexOf("\r\n\r\n"))));
  const folder = store.ensureFolderByRole(accountId, "sent");
  const uid = store.maxLocalUid(folder.id) + 1;
  const files = parsed.attachments.map((a, i) => ({
    part: `local-${i + 1}`, filename: a.filename ?? `attachment-${i + 1}`, contentType: a.contentType, size: a.size,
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
