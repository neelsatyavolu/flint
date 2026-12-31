import { z } from "zod";
import { FlintError, type ServerConfig } from "../types";
import { browserSignIn, postToken, type FetchLike } from "./oauth-loopback";

// Outlook.com, Hotmail and Microsoft 365 no longer take passwords from mail apps. Penfold is a public client: its ID is
// not a secret and there is no client secret. The app registration's return address is http://localhost/oauth2callback.

const AUTHORITY = "https://login.microsoftonline.com/common/oauth2/v2.0";
export const MICROSOFT_AUTH_URL = `${AUTHORITY}/authorize`;
export const MICROSOFT_TOKEN_URL = `${AUTHORITY}/token`;
export const MICROSOFT_SCOPES = "https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send offline_access openid email profile";
/** The tenant every personal Microsoft account signs in to. */
const PERSONAL_TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad";

export type MicrosoftTokens = { accessToken: string; refreshToken: string; expiresAt: number };
export type MicrosoftSignIn = MicrosoftTokens & {
  email: string; name: string;
  /** What the mail servers want as the user name. At work it can differ from the address. */
  username: string;
  /** Outlook.com, Hotmail and the like, as opposed to work or school. */
  personal: boolean;
};

export type MicrosoftAuthOptions = {
  clientId: string;
  openExternal: (url: string) => Promise<void>;
  fetch?: FetchLike;
  port?: number;
  timeoutMs?: number;
  now?: () => number;
};

const NO_DETAILS = "Microsoft did not return account details. Try signing in again.";
const claimsSchema = z.object({ email: z.string().optional(), preferred_username: z.string().optional(), name: z.string().optional(), tid: z.string().optional() });

export function buildMicrosoftAuthUrl(p: { clientId: string; redirectUri: string; challenge: string; state: string }): string {
  const q = new URLSearchParams({
    client_id: p.clientId, redirect_uri: p.redirectUri, response_type: "code", response_mode: "query", scope: MICROSOFT_SCOPES,
    code_challenge: p.challenge, code_challenge_method: "S256", prompt: "select_account", state: p.state,
  });
  return `${MICROSOFT_AUTH_URL}?${q.toString()}`;
}

/** Who signed in, from the ID token. It came straight from Microsoft's token endpoint over TLS. */
export function parseMicrosoftIdToken(idToken: string): Pick<MicrosoftSignIn, "email" | "name" | "username" | "personal"> {
  let claims: z.infer<typeof claimsSchema>;
  try {
    claims = claimsSchema.parse(JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString("utf8")));
  } catch {
    throw new FlintError("auth", NO_DETAILS);
  }
  const username = claims.preferred_username || claims.email || "";
  const email = [claims.email, username].find((v) => v?.includes("@"))?.toLowerCase();
  if (!email) throw new FlintError("auth", NO_DETAILS);
  return { email, username, name: claims.name ?? "", personal: claims.tid === PERSONAL_TENANT };
}

export function microsoftServer(who: Pick<MicrosoftSignIn, "username" | "personal">): ServerConfig {
  return {
    imapHost: "outlook.office365.com", imapPort: 993, imapSecure: true,
    smtpHost: who.personal ? "smtp-mail.outlook.com" : "smtp.office365.com", smtpPort: 587, smtpSecure: false,
    username: who.username,
  };
}

export async function startMicrosoftAuth(opts: MicrosoftAuthOptions): Promise<MicrosoftSignIn> {
  const now = opts.now ?? Date.now;
  const { code, verifier, redirectUri } = await browserSignIn({
    who: "Microsoft", host: "localhost", openExternal: opts.openExternal,
    authUrl: (p) => buildMicrosoftAuthUrl({ clientId: opts.clientId, ...p }),
    ...(opts.port === undefined ? {} : { port: opts.port }), ...(opts.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs }),
  });
  const t = await postToken("Microsoft", MICROSOFT_TOKEN_URL, {
    client_id: opts.clientId, scope: MICROSOFT_SCOPES, code, redirect_uri: redirectUri, grant_type: "authorization_code", code_verifier: verifier,
  }, opts.fetch);
  if (!t.refresh_token || !t.id_token) throw new FlintError("auth", NO_DETAILS);
  return { accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: now() + t.expires_in * 1000, ...parseMicrosoftIdToken(t.id_token) };
}

/** Microsoft hands out a new refresh token each time; the old one stops working after a while, so the new one must be saved. */
export async function refreshMicrosoftToken(opts: { clientId: string; refreshToken: string; fetch?: FetchLike; now?: () => number }): Promise<MicrosoftTokens> {
  const t = await postToken("Microsoft", MICROSOFT_TOKEN_URL, {
    client_id: opts.clientId, scope: MICROSOFT_SCOPES, refresh_token: opts.refreshToken, grant_type: "refresh_token",
  }, opts.fetch);
  return { accessToken: t.access_token, refreshToken: t.refresh_token ?? opts.refreshToken, expiresAt: (opts.now ?? Date.now)() + t.expires_in * 1000 };
}
