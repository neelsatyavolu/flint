import type { ImapFlow } from "imapflow";
import { describe, expect, it, vi } from "vitest";
import type { MessageLocation, Store } from "../store";
import { ServerActions } from "./actions";

const loc = { accountId: "a", messageRowId: 1, folderId: 1, folderPath: "INBOX", folderRole: "inbox", uid: 7, uidValidity: null, provider: "imap" } as unknown as MessageLocation;

function actions(permanent: string[] | undefined, add: () => Promise<boolean>) {
  const client = {
    usable: true, mailbox: { permanentFlags: permanent && new Set(permanent) }, messageFlagsAdd: vi.fn(add),
    getMailboxLock: async () => ({ release: () => undefined }),
  };
  return { client, actions: new ServerActions({} as Store, "a", { run: (fn) => fn(client as unknown as ImapFlow) }) };
}

describe("flags on the server", () => {
  it("skips a flag the server doesn't keep, instead of failing every time", async () => {
    const { client, actions: a } = actions(["\\Seen", "\\Flagged"], async () => false);
    expect((await a.setAnswered([loc])).ok).toBe(true);
    expect(client.messageFlagsAdd).not.toHaveBeenCalled();
  });

  it("asks once more when the server says no", async () => {
    let n = 0;
    const { client, actions: a } = actions(["\\*"], async () => ++n > 1);
    expect((await a.setSeen([loc], true)).ok).toBe(true);
    expect(client.messageFlagsAdd).toHaveBeenCalledTimes(2);
  });

  it("still reports a real refusal", async () => {
    const { actions: a } = actions(["\\*"], async () => false);
    expect(await a.setSeen([loc], true)).toMatchObject({ ok: false, failedMessageIds: [1] });
  });
});
