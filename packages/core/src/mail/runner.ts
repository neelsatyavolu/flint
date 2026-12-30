import type { ImapFlow } from "imapflow";
import { FlintError, type Account } from "../types";
import { createImapClient, describeConnectError, type MailAuth } from "./connect";

/** Runs IMAP work on a connected client. AccountSync implements it with its long-lived command client. */
export interface ImapRunner {
  run<T>(fn: (client: ImapFlow) => Promise<T>): Promise<T>;
  /** Aborted when the owning sync stops, so background follow-up loops can cancel cleanly. */
  readonly signal?: AbortSignal;
}

/** Opens a fresh connection per call and logs out afterwards. For one-off work such as send and tests. */
export function oneShotRunner(account: Account, getAuth: () => Promise<MailAuth>): ImapRunner {
  return {
    async run(fn) {
      const client = createImapClient(account, await getAuth());
      client.on("error", () => undefined);
      try {
        await client.connect();
      } catch (error) {
        client.close();
        throw describeConnectError(error, "IMAP", account.imapHost);
      }
      try {
        return await fn(client);
      } finally {
        await client.logout().catch(() => client.close());
      }
    },
  };
}

const LOST = new Set(["NoConnection", "EConnectionClosed", "ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "ECONNRESET", "EAI_AGAIN", "EPIPE"]);

/** True when the server was never reached or the connection dropped, as opposed to a server that answered no. */
export function isUnreachable(error: unknown): boolean {
  if (error instanceof FlintError) return error.code === "network" || error.code === "auth";
  return LOST.has((error as { code?: string } | null)?.code ?? "");
}

/** ImapFlow answers `false` both when the server refuses and when the connection dies under a command. Turns either into an error. */
export function refusedBy(client: ImapFlow, message = "The server refused the change."): Error {
  return client.usable === false ? new FlintError("network", "The connection to the server was lost.") : new Error(message);
}

/** Runs fn with the mailbox locked, always releasing the lock. */
export async function withMailbox<T>(client: ImapFlow, path: string, fn: () => Promise<T>, readOnly = false): Promise<T> {
  const lock = await client.getMailboxLock(path, { readOnly });
  try {
    return await fn();
  } finally {
    lock.release();
  }
}

/** Throws when the open mailbox was rebuilt since `uidValidity` was read: its UIDs mean other messages now. */
export function assertSameMailbox(client: ImapFlow, uidValidity: number | null | undefined): void {
  const open = client.mailbox ? client.mailbox.uidValidity : undefined;
  if (open !== undefined && typeof uidValidity === "number" && Number(open) !== uidValidity) throw new Error("The folder was rebuilt on the server.");
}
