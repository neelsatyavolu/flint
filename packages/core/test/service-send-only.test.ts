import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { boot, header, mailbox, type Rig } from "./service-compose-kit";
import { TEST_DOMAIN, tryStartGreenMail, type GreenMail } from "./greenmail";
import { waitFor } from "./harness";

const gm: GreenMail | null = await tryStartGreenMail({ users: ["alice", "bob", "relay"] });
afterAll(async () => { await gm?.stop(); });

const RELAY = `relay@${TEST_DOMAIN}`;

describe.skipIf(!gm)("an account that only sends", () => {
  let rig: Rig;
  let relayId = "";
  // No incoming server at all, as with a newsletter or SMTP relay service.
  const server = () => ({ imapHost: "", imapPort: 993, imapSecure: true, smtpHost: gm!.host, smtpPort: gm!.smtpPort, smtpSecure: false, username: "relay" });
  const input = (extra: object = {}) => ({ email: RELAY, name: "Relay", password: "secret", server: server(), sendOnly: true, ...extra });
  const threads = (view: "sent" | "archive" | "trash") => rig.service.listThreads({ view, accountId: relayId });

  beforeAll(async () => { rig = await boot(gm!); });
  afterAll(async () => { await rig.service.stop(); });

  it("needs only an outgoing server, and still checks its password", async () => {
    await expect(rig.service.addAccount({ ...input(), sendOnly: false })).rejects.toMatchObject({ code: "invalid" });
    expect((await rig.service.testConnection(input({ password: "nope" }))).smtp).not.toBe("ok");
    await expect(rig.service.addAccount(input({ password: "nope" }))).rejects.toMatchObject({ code: "auth" });
    const account = await rig.service.addAccount(input());
    relayId = account.id;
    expect(account).toMatchObject({ sendOnly: true, imapHost: "", enabled: true });
  });

  it("never syncs and never reports a problem", async () => {
    await rig.service.syncNow(relayId);
    await rig.service.syncNow();
    expect((await rig.service.getSyncStatus()).find((s) => s.accountId === relayId)).toMatchObject({ state: "idle" });
    expect(await rig.service.searchServer("hello", relayId)).toEqual({ found: 0, added: 0 });
    expect(await rig.service.loadOlder({ view: "sent", accountId: relayId })).toEqual({ loaded: 0, hasMore: false });
  });

  it("is not the default From, sends, and keeps the copy with its attachment here", async () => {
    expect((await rig.service.createDraft({ mode: "new" })).accountId).toBe(rig.accountId);
    const file = join(mkdtempSync(join(tmpdir(), "flint-so-")), "notes.txt");
    writeFileSync(file, "attached words");
    const draft = await rig.service.createDraft({ mode: "new", accountId: relayId });
    await rig.service.addAttachment(draft.id, file);
    await rig.service.updateDraft(draft.id, { to: [{ name: "", address: `bob@${TEST_DOMAIN}` }], bcc: [{ name: "", address: `alice@${TEST_DOMAIN}` }], subject: "From the relay", html: "<p>Hello there</p>", track: false });
    await rig.service.sendDraft(draft.id);
    rig.clock.advance(10_000);
    await rig.nudge();

    const sent = await waitFor(async () => (await threads("sent")).items.find((t) => t.subject === "From the relay") ?? null);
    const detail = await rig.service.getThread(sent.id);
    const message = detail.messages[0]!;
    expect(message.from).toMatchObject([{ address: RELAY }]);
    expect(message.bcc.map((b) => b.address)).toEqual([`alice@${TEST_DOMAIN}`]);
    expect(message.html ?? message.text).toContain("Hello there");
    const attachment = message.attachments[0]!;
    expect(attachment.filename).toBe("notes.txt");
    await expect(rig.service.saveAttachment(attachment.id)).resolves.toContain("notes");
    // It really went out: the Bcc'd account receives it.
    await waitFor(async () => (await rig.service.listThreads({ view: "inbox", accountId: rig.accountId })).items.find((t) => t.subject === "From the relay") ?? null);
    expect((await rig.service.listThreads({ view: "drafts", accountId: relayId })).items).toEqual([]);
  });

  it("moves its mail without a server, and undoes it", async () => {
    const [item] = (await threads("sent")).items;
    const { undoToken } = await rig.service.trash([item!.id]);
    expect((await threads("trash")).items.map((t) => t.id)).toEqual([item!.id]);
    await rig.service.undo(undoToken);
    expect((await threads("sent")).items.map((t) => t.id)).toEqual([item!.id]);
  });

  it("sends nothing while it is turned off, not even mail that was already queued", async () => {
    const to = [{ name: "", address: `bob@${TEST_DOMAIN}` }];
    const queued = await rig.service.createDraft({ mode: "new", accountId: relayId });
    await rig.service.updateDraft(queued.id, { to, subject: "Queued before", html: "<p>x</p>", track: false });
    await rig.service.sendDraft(queued.id);
    await rig.service.updateAccount(relayId, { enabled: false });
    rig.clock.advance(10_000);
    await rig.nudge();
    await waitFor(async () => (await rig.service.listScheduled()).find((s) => s.draftId === queued.id && s.error?.includes("is off")) ?? null);
    const later = await rig.service.createDraft({ mode: "new", accountId: relayId });
    await rig.service.updateDraft(later.id, { to, subject: "After", html: "<p>x</p>" });
    await expect(rig.service.sendDraft(later.id)).rejects.toMatchObject({ code: "invalid" });
    await rig.service.updateAccount(relayId, { enabled: true });
    await rig.service.deleteDraft(queued.id);
    await rig.service.deleteDraft(later.id);
  });

  it("takes over a draft from another account without leaving the old copy on its server", async () => {
    const draft = await rig.service.createDraft({ mode: "new", accountId: rig.accountId });
    await rig.service.updateDraft(draft.id, { subject: "Moving house", html: "<p>words</p>" });
    const onServer = async () => (await mailbox(gm!, "alice", "Drafts")).filter((m) => header(m.source, "Subject") === "Moving house").length;
    await waitFor(async () => (await onServer()) === 1 || null, "draft on the first account's server", 25_000);
    await rig.service.updateDraft(draft.id, { accountId: relayId });
    await waitFor(async () => (await onServer()) === 0 || null, "old copy removed", 15_000);
    await rig.service.deleteDraft(draft.id);
  }, 50_000);

  it("stays send-only when signing in again, and won't change mode behind your back", async () => {
    const again = await rig.service.addAccount(input({ sendOnly: undefined }));
    expect(again).toMatchObject({ id: relayId, sendOnly: true });
    await expect(rig.service.addAccount(input({ sendOnly: false, server: { ...server(), imapHost: gm!.host } }))).rejects.toMatchObject({ code: "conflict" });
    await expect(rig.service.addAccount({ ...input(), email: `alice@${TEST_DOMAIN}` })).rejects.toMatchObject({ code: "conflict" });
    await expect(rig.service.updateAccount(relayId, { smtpPort: 1 })).rejects.toBeTruthy();
    expect((await rig.service.updateAccount(relayId, { name: "Relay two" })).name).toBe("Relay two");
  });
});
