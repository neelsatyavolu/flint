import { describe, expect, it } from "vitest";
import { memorySecrets } from "../platform";
import type { Account } from "../types";
import { describeConnectError, resolveAuth } from "./connect";
import { MICROSOFT_SCOPES, MICROSOFT_TOKEN_URL, microsoftServer, parseMicrosoftIdToken, startMicrosoftAuth } from "./microsoft-oauth";
import type { FetchLike } from "./oauth-loopback";

const PERSONAL = "9188040d-6c67-4c5b-b112-36a304b66dad";
const idToken = (claims: object): string => `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;

function fakeMicrosoft(status: number, body: unknown) {
  const calls: { url: string; form: URLSearchParams }[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, form: new URLSearchParams(init?.body ?? "") });
    return { ok: status < 400, status, json: async () => body };
  };
  return { calls, fetch };
}

/** Stands in for the browser: follows the sign-in page's return address with a code. */
const approve = async (url: string): Promise<void> => {
  const u = new URL(url);
  const back = new URL(u.searchParams.get("redirect_uri")!);
  back.hostname = "127.0.0.1";
  back.search = new URLSearchParams({ code: "CODE", state: u.searchParams.get("state")! }).toString();
  void fetch(back);
};

describe("startMicrosoftAuth", () => {
  it("signs in with PKCE and no client secret, returning to localhost", async () => {
    const m = fakeMicrosoft(200, { access_token: "AT", refresh_token: "RT", expires_in: 3600, id_token: idToken({ preferred_username: "Me@Outlook.com", name: "Me", tid: PERSONAL }) });
    let page = "";
    const result = await startMicrosoftAuth({ clientId: "cid", fetch: m.fetch, now: () => 1000, openExternal: async (url) => { page = url; await approve(url); } });
    expect(result).toEqual({ accessToken: "AT", refreshToken: "RT", expiresAt: 3_601_000, email: "me@outlook.com", username: "Me@Outlook.com", name: "Me", personal: true });
    const q = new URL(page).searchParams;
    expect(q.get("scope")).toBe(MICROSOFT_SCOPES);
    expect(q.get("code_challenge_method")).toBe("S256");
    const form = m.calls[0]!.form;
    expect(m.calls[0]!.url).toBe(MICROSOFT_TOKEN_URL);
    expect(form.get("redirect_uri")).toMatch(/^http:\/\/localhost:\d+\/oauth2callback$/);
    expect(form.get("code_verifier")).toBeTruthy();
    expect(form.has("client_secret")).toBe(false);
  });

  it("names Microsoft when it goes wrong", async () => {
    const m = fakeMicrosoft(400, { error: "invalid_client" });
    await expect(startMicrosoftAuth({ clientId: "cid", fetch: m.fetch, openExternal: approve })).rejects.toMatchObject({ code: "auth", message: "Microsoft rejected the sign-in (invalid_client)." });
  });
});

describe("who signed in", () => {
  it("keeps a work account's user name apart from its address", () => {
    const who = parseMicrosoftIdToken(idToken({ email: "jo.day@contoso.com", preferred_username: "jday@corp.contoso.com", tid: "other" }));
    expect(who).toEqual({ email: "jo.day@contoso.com", username: "jday@corp.contoso.com", name: "", personal: false });
    expect(microsoftServer(who)).toMatchObject({ username: "jday@corp.contoso.com", smtpHost: "smtp.office365.com" });
    expect(microsoftServer({ ...who, personal: true }).smtpHost).toBe("smtp-mail.outlook.com");
  });
  it("refuses a token without an address", () => {
    expect(() => parseMicrosoftIdToken(idToken({ preferred_username: "+15550100" }))).toThrow("account details");
    expect(() => parseMicrosoftIdToken("junk")).toThrow("account details");
  });
});

describe("a Microsoft account's token", () => {
  const account = { id: "acc1", authKind: "oauth_microsoft", username: "me@outlook.com" } as Account;
  const saved = () => memorySecrets({ "account:acc1": JSON.stringify({ accessToken: "OLD", refreshToken: "RT", expiresAt: 0 }) });

  it("is refreshed at Microsoft, never Google, and the new refresh token is kept", async () => {
    const secrets = saved();
    const m = fakeMicrosoft(200, { access_token: "NEW", refresh_token: "RT2", expires_in: 60 });
    const auth = await resolveAuth(account, { secrets, fetch: m.fetch, now: () => 1, microsoft: () => "cid", google: () => ({ clientId: "g", clientSecret: "s" }) });
    expect(auth).toEqual({ user: "me@outlook.com", accessToken: "NEW" });
    expect(m.calls.map((c) => c.url)).toEqual([MICROSOFT_TOKEN_URL]);
    expect(JSON.parse((await secrets.get("account:acc1"))!)).toMatchObject({ refreshToken: "RT2" });
  });
  it("never replaces a sign-in made while it was refreshing", async () => {
    const secrets = saved();
    const fetch: FetchLike = async () => {
      await secrets.set("account:acc1", JSON.stringify({ password: "new" }));
      return { ok: true, status: 200, json: async () => ({ access_token: "NEW", refresh_token: "RT2", expires_in: 60 }) };
    };
    await expect(resolveAuth(account, { secrets, fetch, now: () => 1, microsoft: () => "cid" })).rejects.toMatchObject({ code: "network" });
    expect(JSON.parse((await secrets.get("account:acc1"))!)).toEqual({ password: "new" });
  });
  it("is never handed to a password account's servers", async () => {
    await expect(resolveAuth({ ...account, authKind: "password" }, { secrets: saved(), now: () => 1 })).rejects.toMatchObject({ code: "auth" });
  });
  it("needs a build that knows Microsoft", async () => {
    await expect(resolveAuth(account, { secrets: saved(), now: () => 1, google: () => ({ clientId: "g", clientSecret: "s" }) })).rejects.toMatchObject({ code: "auth", message: expect.stringContaining("Microsoft") });
  });
});

it("says what to switch on when Outlook refuses, not that the password is wrong", () => {
  const refused = { authenticationFailed: true, responseText: "AUTHENTICATE failed." };
  expect(describeConnectError(refused, "IMAP", "outlook.office365.com").message).toContain("turn on IMAP");
  expect(describeConnectError({ code: "EAUTH", responseCode: 535, message: "SmtpClientAuthentication is disabled for the Mailbox" }, "SMTP", "smtp-mail.outlook.com").message).toContain("authenticated SMTP");
});
