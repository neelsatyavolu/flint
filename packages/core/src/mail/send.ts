import type { ImapFlow, MailboxLockObject } from "imapflow";
import { createTransport, type Transporter } from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport";
import { logger } from "../log";
import { FlintError, type Account, type Provider } from "../types";
import { buildMime, newMessageId, type MimeInput } from "./compose";
import { smtpOptions, describeConnectError, type MailAuth } from "./connect";
import type { DraftCopy } from "../store/pendingOps";
import { assertSameMailbox, isUnreachable, refusedBy, withMailbox, type ImapRunner } from "./runner";

const log = logger("mail.send");

export type Smtp = Transporter<SMTPTransport.SentMessageInfo>;

export function createSmtp(account: Account, auth: MailAuth): Smtp {
  return createTransport(smtpOptions(account, auth));
}

export type Envelope = { from: string; to: string[] };

/** Sends a finished message over SMTP to exactly the envelope recipients. Returns the ones the server refused while it took the others. */
export async function sendMessage(transport: Smtp, mime: Buffer, envelope: Envelope): Promise<string[]> {
  if (envelope.to.length === 0) throw new FlintError("invalid", "Add at least one recipient.");
  try {
    const info = await transport.sendMail({ envelope: { from: envelope.from, to: envelope.to }, raw: mime });
    return (info?.rejected ?? []).map(String);
  } catch (error) {
    throw describeSendError(error);
  }
}

function describeSendError(error: unknown): FlintError {
  const e = error as { responseCode?: number; response?: string };
  if (e.responseCode && e.responseCode >= 500 && e.responseCode < 600 && e.responseCode !== 535) {
    return new FlintError("invalid", `The server refused the message${e.response ? `: ${e.response.slice(0, 120)}` : "."}`);
  }
  return describeConnectError(error, "SMTP");
}

// ---------- Sent folder fix-up ----------

export type SentFolders = {
  provider: Provider;
  /** Path of the Sent folder. When null the server's \Sent special-use folder is used. */
  sentPath: string | null;
  /** Gmail only: Trash path, used to really delete a server-saved copy. */
  trashPath?: string | null;
  /** Wait times between searches for a server-saved copy (Gmail files its own copy a moment after SMTP). */
  delaysMs?: number[];
  /** Waits between searches, after the APPEND, for copies the server files late. Given, the searches run before fileSentCopy returns. */
  recheckMs?: number[];
  sleep?: (ms: number) => Promise<void>;
  /** Aborted on shutdown so background recheck loops stop promptly without dangling timers. */
  signal?: AbortSignal;
};

/** Proton Bridge files its own copy, one per SMTP send, 5 to 15 seconds after the send; Exchange a few seconds after. */
const RECHECK_MS = [2500, 5000, 10_000, 20_000, 30_000];

const sleepReal = (ms: number, signal?: AbortSignal): Promise<void> => {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, ms);
    timer.unref?.();
    signal?.addEventListener("abort", onAbort, { once: true });
  });
};

/** APPEND. When the server refuses, create the folder (it may not exist yet) and try once more. */
async function appendCreating(c: ImapFlow, path: string, mime: Buffer, flags: string[]): Promise<Exclude<Awaited<ReturnType<ImapFlow["append"]>>, false>> {
  const attempt = async () => c.append(path, mime, flags).catch(() => false as const);
  const first = await attempt();
  if (first) return first;
  await c.mailboxCreate(path).catch(() => undefined);
  const second = await attempt();
  if (second) return second;
  throw new FlintError("network", "The server would not save the message.");
}

async function specialUsePath(runner: ImapRunner, use: string): Promise<string | null> {
  return runner.run(async (c) => (await c.list()).find((m) => m.specialUse === use)?.path ?? null);
}

/** How many of the newest messages to read envelopes of when the server's header search comes back empty. */
const ENVELOPE_SCAN = 50;

const bareId = (id: string | undefined): string => (id ?? "").trim().replace(/^<|>$/g, "").toLowerCase();

async function findUids(runner: ImapRunner, path: string, messageId: string): Promise<number[]> {
  return runner.run(async (c) => {
    let lock: MailboxLockObject;
    try {
      lock = await c.getMailboxLock(path, { readOnly: true });
    } catch (error) {
      if (isUnreachable(error)) throw error; // not "there is none"
      if (c.usable === false) throw refusedBy(c);
      return [];
    }
    try {
      const found = await c.search({ header: { "message-id": `<${messageId}>` } }, { uid: true });
      if (found && found.length > 0) return found;
      // Some servers (Proton Bridge) answer SEARCH HEADER with nothing: match the newest envelopes instead.
      const exists = c.mailbox ? c.mailbox.exists : 0;
      if (exists === 0) return [];
      const rows = await c.fetchAll(`${Math.max(1, exists - ENVELOPE_SCAN + 1)}:*`, { uid: true, envelope: true });
      const want = bareId(messageId);
      return (rows || []).filter((r) => bareId(r.envelope?.messageId) === want).map((r) => r.uid);
    } finally {
      lock.release();
    }
  });
}

async function deleteUids(runner: ImapRunner, path: string, uids: number[], uidValidity: number | null = null): Promise<void> {
  if (uids.length === 0) return;
  await runner.run((c) => withMailbox(c, path, async () => {
    assertSameMailbox(c, uidValidity);
    if ((await c.messageDelete(uids.join(","), { uid: true })) === false) throw refusedBy(c, "The server refused to delete the message.");
  }));
}

/** Deletes messages for good. Gmail keeps expunged mail in All Mail, so there they go through Trash (`gmailTrash`) and are deleted in it. */
async function purgeUids(runner: ImapRunner, path: string, uids: number[], gmailTrash: string | null, messageId: string | null, uidValidity: number | null = null): Promise<void> {
  if (uids.length === 0) return;
  if (gmailTrash === null || gmailTrash === path) return deleteUids(runner, path, uids, uidValidity);
  const moved = await runner.run((c) => withMailbox(c, path, async () => {
    assertSameMailbox(c, uidValidity);
    const res = await c.messageMove(uids.join(","), gmailTrash, { uid: true });
    if (res === false) throw refusedBy(c, "The server refused to delete the message.");
    return res;
  }));
  const trashed = moved?.uidMap ? [...moved.uidMap.values()] : messageId ? await findUids(runner, gmailTrash, messageId) : [];
  await deleteUids(runner, gmailTrash, trashed);
}

/** True when a Gmail message also carries the Inbox label, i.e. it is the copy the user received (self or Bcc-self sends). */
async function gmailInboxCopies(runner: ImapRunner, path: string, uids: number[]): Promise<Set<number>> {
  const out = new Set<number>();
  if (uids.length === 0) return out;
  const rows = await runner.run((c) => withMailbox(c, path, () => c.fetchAll(uids.join(","), { uid: true, labels: true }, { uid: true }), true));
  for (const r of rows || []) {
    if ([...(r.labels ?? [])].some((l) => /^\\?inbox$/i.test(String(l)))) out.add(r.uid);
  }
  return out;
}

/**
 * Takes server-saved copies out of Sent. On Gmail, mail that also has the Inbox label is the user's received copy and stays (`kept`).
 * Nothing is gone for good until `purge` runs, so the clean copy can be saved first.
 */
async function removeServerCopies(runner: ImapRunner, folders: SentFolders, sentPath: string, found: number[], messageId: string): Promise<{ kept: number[]; purge: () => Promise<void> }> {
  if (found.length === 0) return { kept: [], purge: async () => undefined };
  const gmail = folders.provider === "gmail";
  const trash = gmail ? (folders.trashPath ?? (await specialUsePath(runner, "\\Trash"))) : null;
  if (!(gmail && trash)) {
    return { kept: [], purge: () => deleteUids(runner, sentPath, found) };
  }
  const keep = await gmailInboxCopies(runner, sentPath, found);
  const doomed = found.filter((u) => !keep.has(u));
  if (doomed.length === 0) return { kept: [...keep], purge: async () => undefined };
  // Gmail keeps expunged mail in All Mail; moving to Trash and deleting there removes it for good.
  const moved = await runner.run((c) => withMailbox(c, sentPath, async () => c.messageMove(doomed.join(","), trash, { uid: true })));
  const trashed = moved && moved.uidMap ? [...moved.uidMap.values()] : await findUids(runner, trash, messageId);
  return { kept: [...keep], purge: () => deleteUids(runner, trash, trashed) };
}

/**
 * Leaves exactly one clean copy of a sent message in Sent: finds copies by Message-ID (the server may have saved
 * one with a tracking pixel), deletes them, then APPENDs the clean copy with \Seen. A second search after the APPEND
 * removes a copy the server filed late. When serverCopyIsClean (nothing was tracked) the server's own copy is kept.
 * On Gmail a copy that is also in the Inbox (the user was a recipient) is never deleted and no second copy is appended.
 * Returns the UID of the copy that remains in Sent when known.
 */
export async function fileSentCopy(
  runner: ImapRunner, folders: SentFolders, messageId: string, cleanMime: Buffer, opts: { serverCopyIsClean?: boolean; serverCopies?: number } = {},
): Promise<{ path: string; uid: number | null }> {
  const sentPath = folders.sentPath ?? (await specialUsePath(runner, "\\Sent"));
  if (!sentPath) throw new FlintError("not_found", "This account has no Sent folder to save the message in.");
  const gmail = folders.provider === "gmail";
  const delays = folders.delaysMs ?? (gmail ? [0, 1500, 4000] : [0]);
  const signal = folders.signal ?? runner.signal;
  const sleep = folders.sleep ?? ((ms: number) => sleepReal(ms, signal));

  let found: number[] = [];
  for (const wait of delays) {
    if (signal?.aborted) break;
    if (wait > 0) await sleep(wait);
    if (signal?.aborted) break;
    found = await findUids(runner, sentPath, messageId);
    if (found.length > 0) break;
  }
  if (opts.serverCopyIsClean && found.length > 0) return { path: sentPath, uid: found[0] ?? null };

  const { kept, purge } = await removeServerCopies(runner, folders, sentPath, found, messageId);
  if (kept.length > 0) {
    await purge();
    return { path: sentPath, uid: kept[0] ?? null };
  }
  const appended = await runner.run((c) => appendCreating(c, sentPath, cleanMime, ["\\Seen"]));
  // Only now that the clean copy is safe. A copy left behind is a duplicate, not a loss.
  await purge().catch((e) => log.warn("server's sent copy not removed", { reason: (e as Error).message }));
  const ours = appended.uid ?? null;

  // Servers such as Exchange and Proton Bridge file their own copies seconds after SMTP, one per send. Keep looking until
  // as many copies as sends have been dropped, or the schedule runs out. Only copies that are not ours are dropped.
  // With the default schedule this runs in the background so sending does not wait for it; an explicit schedule runs inline.
  const expected = opts.serverCopies ?? 1;
  const schedule = folders.recheckMs ?? (folders.delaysMs ? [0] : RECHECK_MS);
  const recheck = async (): Promise<void> => {
    let removed = found.length;
    try {
      for (const wait of schedule) {
        if (signal?.aborted || ours === null || removed >= expected) return;
        if (wait > 0) await sleep(wait);
        if (signal?.aborted) return;
        const late = (await findUids(runner, sentPath, messageId)).filter((u) => u !== ours);
        if (late.length === 0) continue;
        await (await removeServerCopies(runner, folders, sentPath, late, messageId)).purge();
        removed += late.length;
      }
    } catch (error) {
      if (!signal?.aborted) log.warn("sent copy re-check failed", { reason: (error as Error).message });
    }
  };
  if (folders.delaysMs || folders.recheckMs) await recheck();
  else void recheck();
  return { path: sentPath, uid: ours };
}

// ---------- Tracked and untracked sends ----------

export type TrackedRecipient = { address: string; token: string };

export type SendInput = {
  message: MimeInput;
  folders: SentFolders;
  /** Runs the Sent fix-up. Without it the message is sent and nothing is filed. */
  runner?: ImapRunner;
  /** Keeps the clean copy on this computer instead of filing it on the server (accounts that only send). */
  saveCopy?: (mime: Buffer) => Promise<void>;
};

export type SendTrackedInput = SendInput & {
  /** One copy each, with a pixel for the token. */
  tracked: TrackedRecipient[];
  /** Addresses that get the clean message together in one envelope (the user's own addresses, recipients without tracking). */
  untracked: string[];
  injectPixel: (html: string, token: string) => string;
};

export type SendOutcome = {
  messageId: string;
  /** SMTP transactions that succeeded. */
  copies: number;
  failed: { address: string; error: string }[];
  sent: { path: string; uid: number | null } | null;
};

async function fileCopy(input: SendInput, messageId: string, serverCopies: number, serverCopyIsClean = false): Promise<SendOutcome["sent"]> {
  if (!input.runner && !input.saveCopy) return null;
  try {
    const clean = await buildMime({ ...input.message, messageId, keepBcc: true });
    if (input.saveCopy) {
      await input.saveCopy(clean);
      return null;
    }
    return await fileSentCopy(input.runner!, input.folders, messageId, clean, { serverCopyIsClean, serverCopies });
  } catch (error) {
    log.warn("could not file the sent copy", { reason: (error as Error).message });
    return null;
  }
}

export function allRecipients(m: Pick<MimeInput, "to" | "cc" | "bcc">): string[] {
  return [...new Set([...m.to, ...(m.cc ?? []), ...(m.bcc ?? [])].map((a) => a.address.trim()).filter(Boolean))];
}

const refusedRecipient = (address: string): SendOutcome["failed"][number] => ({ address, error: "The server refused this address." });

/** One message to everyone in a single envelope, then the Sent fix-up. */
export async function sendUntracked(transport: Smtp, input: SendInput): Promise<SendOutcome> {
  const messageId = input.message.messageId ?? newMessageId(input.message.from.address);
  const mime = await buildMime({ ...input.message, messageId, keepBcc: false });
  const rejected = await sendMessage(transport, mime, { from: input.message.from.address, to: allRecipients(input.message) });
  return { messageId, copies: 1, failed: rejected.map(refusedRecipient), sent: await fileCopy(input, messageId, 1, true) };
}

/**
 * Per-recipient copies for read receipts. Every copy has the same headers and Message-ID and no Bcc header;
 * only the envelope recipient and the pixel differ. The user's own and untracked recipients share one clean copy.
 */
export async function sendTracked(transport: Smtp, input: SendTrackedInput): Promise<SendOutcome> {
  if (input.tracked.length === 0 && input.untracked.length === 0) throw new FlintError("invalid", "Add at least one recipient.");
  const messageId = input.message.messageId ?? newMessageId(input.message.from.address);
  const from = input.message.from.address;
  const failed: SendOutcome["failed"] = [];
  let copies = 0;

  for (const r of input.tracked) {
    try {
      const mime = await buildMime({ ...input.message, messageId, html: input.injectPixel(input.message.html, r.token), text: input.message.text, keepBcc: false });
      await sendMessage(transport, mime, { from, to: [r.address] });
      copies += 1;
    } catch (error) {
      failed.push({ address: r.address, error: (error as Error).message });
    }
  }
  if (input.untracked.length > 0) {
    try {
      const mime = await buildMime({ ...input.message, messageId, keepBcc: false });
      failed.push(...(await sendMessage(transport, mime, { from, to: input.untracked })).map(refusedRecipient));
      copies += 1;
    } catch (error) {
      for (const address of input.untracked) failed.push({ address, error: (error as Error).message });
    }
  }
  if (copies === 0) throw new FlintError("network", failed[0]?.error ?? "The message could not be sent.");
  return { messageId, copies, failed, sent: await fileCopy(input, messageId, copies, input.tracked.length === 0) };
}

// ---------- Server drafts ----------

/** Saves a draft to the server Drafts folder. Returns the new UID when the server reports it. */
export async function appendDraft(runner: ImapRunner, draftsPath: string, mime: Buffer): Promise<number | null> {
  const res = await runner.run((c) => appendCreating(c, draftsPath, mime, ["\\Draft", "\\Seen"]));
  return res.uid ?? null;
}

export type DraftFolders = { draftsPath: string | null; /** Set on Gmail only, where deleting for good goes through Trash. */ gmailTrash: string | null };

/** Removes a draft's server copy for good: every copy with its Message-ID in Drafts, or else the message at its folder and UID. */
export async function purgeDraft(runner: ImapRunner, folders: DraftFolders, copy: DraftCopy): Promise<void> {
  const found = copy.messageId && folders.draftsPath ? await findUids(runner, folders.draftsPath, copy.messageId) : [];
  if (found.length > 0) return purgeUids(runner, folders.draftsPath!, found, folders.gmailTrash, copy.messageId);
  if (copy.path === null || copy.uid === null) return;
  // A UID alone says nothing without the UIDVALIDITY it belongs to.
  if (typeof copy.uidValidity === "number") return purgeUids(runner, copy.path, [copy.uid], folders.gmailTrash, copy.messageId, copy.uidValidity);
  if (copy.messageId === null || copy.path !== folders.draftsPath) throw new Error("The draft can't be told apart from other mail on the server.");
}

/** Removes the copy an autosave replaced. Another app keeps the Message-ID when it edits a draft, so its newer copy stays. */
async function dropReplaced(runner: ImapRunner, folders: DraftFolders, copy: DraftCopy): Promise<void> {
  if (copy.uid === null) return; // can't tell which one was ours
  if (!copy.messageId || !folders.draftsPath) return purgeDraft(runner, folders, copy);
  const found = await findUids(runner, folders.draftsPath, copy.messageId);
  if (found.length === 0) return purgeDraft(runner, folders, copy);
  if (!found.includes(copy.uid)) return;
  // On Gmail a Message-ID search in Trash could find more than this copy, so only the reported one goes.
  return purgeUids(runner, folders.draftsPath, [copy.uid], folders.gmailTrash, null, copy.uidValidity ?? null);
}

/** UID of the copy of a draft in the server Drafts folder, found by Message-ID (null when the server has none). */
export async function findDraftUid(runner: ImapRunner, draftsPath: string, messageId: string): Promise<number | null> {
  return (await findUids(runner, draftsPath, messageId))[0] ?? null;
}

/** UID of a copy of a sent message in the Sent folder, found by Message-ID (null when there is none). */
export async function findSentUid(runner: ImapRunner, sentPath: string, messageId: string): Promise<number | null> {
  return (await findUids(runner, sentPath, messageId))[0] ?? null;
}

/** True when the folder still holds a message with this UID. */
export async function uidExists(runner: ImapRunner, path: string, uid: number): Promise<boolean> {
  return runner.run((c) => withMailbox(c, path, async () => {
    const found = await c.search({ uid: String(uid) }, { uid: true });
    if (!found) throw refusedBy(c);
    return found.includes(uid);
  }, true));
}

/**
 * Appends the new copy first, then removes the previous one, so a failure never leaves the server with no draft.
 * `onLeftover` hears about a previous copy that could not be removed.
 */
export async function replaceDraft(
  runner: ImapRunner, draftsPath: string, previous: DraftCopy | null, mime: Buffer, gmailTrash: string | null = null, onLeftover?: (copy: DraftCopy) => void,
): Promise<number | null> {
  const res = await runner.run((c) => appendCreating(c, draftsPath, mime, ["\\Draft", "\\Seen"]));
  if (previous) await dropReplaced(runner, { draftsPath, gmailTrash }, previous).catch((e) => {
    log.warn("old draft copy not removed", { reason: (e as Error).message });
    // Gmail's Drafts folder is not synced, so this answer is the only place that names the mailbox the UID belongs to.
    onLeftover?.({ ...previous, uidValidity: previous.uidValidity ?? (res.uidValidity === undefined ? null : Number(res.uidValidity)) });
  });
  return res.uid ?? null;
}
