import { ImapFlow } from "imapflow";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { boot, mailbox, type Rig } from "./service-compose-kit";
import { TEST_DOMAIN, tryStartGreenMail, type GreenMail } from "./greenmail";
import { waitFor } from "./harness";

const gm: GreenMail | null = await tryStartGreenMail({ users: ["alice", "bob", "gmail"] });
afterAll(async () => { await gm?.stop(); });

const GMAIL = `gmail@${TEST_DOMAIN}`;
const BOB = `bob@${TEST_DOMAIN}`;

/** Bob writes to the Gmail address, which forwards to alice, the account read in Penfold. */
describe.skipIf(!gm)("a send-only Gmail account whose mail is forwarded", () => {
  let rig: Rig;
  let gmailId = "";
  let threadId = 0;

  const append = async (user: string, box: string, headers: string[], body: string, flags: string[] = []) => {
    const c = new ImapFlow({ host: gm!.host, port: gm!.imapPort, secure: false, auth: { user, pass: "secret" }, logger: false });
    await c.connect();
    await c.mailboxCreate(box).catch(() => undefined);
    await c.append(box, [...headers, "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "", body].join("\r\n"), flags);
    await c.logout();
  };
  const sentOnServer = () => mailbox(gm!, "gmail", "Sent");
  const texts = async () => (await rig.service.getThread(threadId)).messages.map((m) => (m.text ?? "").trim() || "(html)");

  beforeAll(async () => {
    rig = await boot(gm!);
    await append("gmail", "Sent", [`From: Me <${GMAIL}>`, `To: ${BOB}`, "Subject: Tour", "Message-ID: <ask@gmail>", `Date: ${new Date(Date.now() - 9e5).toUTCString()}`], "Is there a guide?", ["\\Seen"]);
    await append("alice", "INBOX", [`From: Bob <${BOB}>`, `To: ${GMAIL}`, "Subject: Re: Tour", "Message-ID: <offer@tours>", "In-Reply-To: <ask@gmail>", "References: <ask@gmail>", `Date: ${new Date(Date.now() - 6e5).toUTCString()}`], "We have one on hold.");
    await rig.service.syncNow(rig.accountId);
    gmailId = (await rig.service.addAccount({
      email: GMAIL, name: "Me", password: "secret", provider: "gmail", sendOnly: true,
      server: { imapHost: gm!.host, imapPort: gm!.imapPort, imapSecure: false, smtpHost: gm!.host, smtpPort: gm!.smtpPort, smtpSecure: false, username: "gmail" },
    })).id;
    threadId = (await rig.service.listThreads({ view: "inbox" })).items.find((t) => t.subject.includes("Tour"))!.id;
  });
  afterAll(async () => { await rig.service.stop(); });

  it("shows what was sent from Gmail itself in the conversation, and nothing but Sent", async () => {
    await append("gmail", "INBOX", [`From: Bob <${BOB}>`, `To: ${GMAIL}`, "Subject: Private", "Message-ID: <inbox@gmail>"], "Not for Penfold");
    await waitFor(async () => (await rig.service.getThread(threadId)).messages.length === 2 || null);
    await append("gmail", "Sent", [`From: Me <${GMAIL}>`, `To: ${BOB}`, "Subject: Re: Tour", "Message-ID: <book@gmail>", "In-Reply-To: <offer@tours>", "References: <ask@gmail> <offer@tours>"], "Please book it.", ["\\Seen"]);
    await rig.service.syncNow(gmailId);
    expect(await texts()).toEqual(["Is there a guide?", "We have one on hold.", "Please book it."]);
    expect((await rig.service.listFolders(gmailId)).map((f) => f.role)).toEqual(["sent"]);
    expect((await rig.service.listThreads({ view: "search", search: "Private" })).items).toEqual([]);
    expect((await rig.service.getSyncStatus()).find((s) => s.accountId === gmailId)).toMatchObject({ state: "idle" });
  });

  it("answers from the address the mail was sent to, in the same conversation, once", async () => {
    const thread = await rig.service.getThread(threadId);
    const offer = thread.messages.find((m) => m.from[0]?.address === BOB)!;
    const draft = await rig.service.createDraft({ mode: "reply", messageId: offer.id });
    expect(draft).toMatchObject({ accountId: gmailId, from: GMAIL });
    await rig.service.updateDraft(draft.id, { html: "<p>And lunch?</p>", track: false });
    await rig.service.sendDraft(draft.id);
    rig.clock.advance(10_000);
    await rig.nudge();
    const after = await waitFor(async () => { const t = await rig.service.getThread(threadId); return t.messages.length === 4 ? t : null; });
    const mine = after.messages.at(-1)!;
    expect(mine.from[0]!.address).toBe(GMAIL);
    // Gmail files its own copy of what goes out over SMTP.
    await append("gmail", "Sent", [`From: Me <${GMAIL}>`, `To: ${BOB}`, "Subject: Re: Tour", `Message-ID: <${mine.messageId}>`, "In-Reply-To: <offer@tours>"], "And lunch?", ["\\Seen"]);
    await rig.service.syncNow(gmailId);
    await rig.service.syncNow(gmailId);
    expect((await rig.service.getThread(threadId)).messages.map((m) => m.id)).toEqual(after.messages.map((m) => m.id));
  });

  it("deletes the conversation here and leaves Gmail's Sent alone", async () => {
    const before = (await sentOnServer()).length;
    const { undoToken } = await rig.service.trash([threadId]);
    await rig.service.syncNow();
    expect((await rig.service.listThreads({ view: "sent" })).items).toEqual([]);
    await rig.service.undo(undoToken);
    expect((await rig.service.listThreads({ view: "inbox" })).items.map((t) => t.id)).toContain(threadId);
    expect((await rig.service.listThreads({ view: "sent" })).items.map((t) => t.id)).toContain(threadId);
    await rig.service.trash([threadId]);
    await waitFor(async () => (await rig.service.emptyFolder("trash").then(() => true, () => null)));
    await rig.service.syncNow();
    expect((await rig.service.listThreads({ view: "trash" })).items).toEqual([]);
    expect((await rig.service.listThreads({ view: "sent" })).items).toEqual([]);
    // Looking for it on the server doesn't bring it back either.
    await rig.service.searchServer("lunch", gmailId);
    expect((await rig.service.listThreads({ view: "sent" })).items).toEqual([]);
    expect(await sentOnServer()).toHaveLength(before);
  });
});
