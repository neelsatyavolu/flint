import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { memorySecrets, type Platform } from "../src/platform";
import { createFlintService, type FlintService, type ServiceOptions } from "../src/service";

const services: FlintService[] = [];
afterEach(async () => { await Promise.all(services.splice(0).map((s) => s.stop())); }, 30_000);

async function boot(opts: ServiceOptions) {
  const secrets = memorySecrets();
  const platform: Platform = {
    dataDir: mkdtempSync(join(tmpdir(), "flint-ms-")), downloadsDir: tmpdir(), secrets, appVersion: "0.0.0-test",
    openExternal: async () => undefined, openPath: async () => undefined, notify: () => undefined,
  };
  const service = await createFlintService(platform, { dbPath: ":memory:", ...opts });
  services.push(service);
  return { service, secrets };
}

const signIn = { email: "me@outlook.com", username: "me@outlook.com", name: "Me", personal: true, accessToken: "AT", refreshToken: "RT", expiresAt: Date.now() + 3_600_000 };
const ok = async () => ({ imap: "ok", smtp: "ok" });

describe("Microsoft accounts", () => {
  it("adds the account after both servers accept the token, and locks its servers", async () => {
    const connectionCheck = vi.fn(ok);
    const { service, secrets } = await boot({ microsoftClientId: "cid", microsoftAuth: async () => signIn, connectionCheck });
    expect((await service.getSettings()).microsoftSignIn).toBe(true);
    const account = await service.addMicrosoftAccount({ sendOnly: true });
    expect(account).toMatchObject({ email: "me@outlook.com", provider: "imap", authKind: "oauth_microsoft", smtpHost: "smtp-mail.outlook.com", sendOnly: true });
    expect(connectionCheck).toHaveBeenCalledWith(expect.objectContaining({ imapHost: "outlook.office365.com" }), { user: "me@outlook.com", accessToken: "AT" }, true);
    expect(JSON.parse((await secrets.get(`account:${account.id}`))!)).toMatchObject({ refreshToken: "RT" });
    await expect(service.updateAccount(account.id, { smtpHost: "smtp.evil.test" })).rejects.toMatchObject({ code: "invalid" });
    // Signing in again reuses the account.
    expect((await service.addMicrosoftAccount()).id).toBe(account.id);
    expect(await service.listAccounts()).toHaveLength(1);
  });

  it("refuses another account when signing in again", async () => {
    let who = signIn;
    const { service } = await boot({ microsoftClientId: "cid", microsoftAuth: async () => who, connectionCheck: ok });
    const account = await service.addMicrosoftAccount({ sendOnly: true });
    who = { ...signIn, email: "other@outlook.com", username: "other@outlook.com" };
    await expect(service.addMicrosoftAccount({ accountId: account.id })).rejects.toMatchObject({ message: "You signed in as other@outlook.com. Try again and pick me@outlook.com." });
    expect(await service.listAccounts()).toHaveLength(1);
  });

  it("saves nothing when the mailbox refuses", async () => {
    const { service } = await boot({ microsoftClientId: "cid", microsoftAuth: async () => signIn, connectionCheck: async () => ({ imap: "Turn on IMAP.", smtp: "ok" }) });
    await expect(service.addMicrosoftAccount()).rejects.toMatchObject({ code: "auth", message: "Turn on IMAP." });
    expect(await service.listAccounts()).toEqual([]);
  });

  it("is off in a build without a client ID", async () => {
    const { service } = await boot({ microsoftClientId: "" });
    expect((await service.getSettings()).microsoftSignIn).toBeUndefined();
    await expect(service.addMicrosoftAccount()).rejects.toMatchObject({ code: "invalid" });
  });
});
