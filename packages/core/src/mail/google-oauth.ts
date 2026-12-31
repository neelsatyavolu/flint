import { z } from "zod";
import { FlintError } from "../types";
import { browserSignIn, postToken, type FetchLike } from "./oauth-loopback";

export { createPkce, type FetchLike } from "./oauth-loopback";

export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.events";
/** Lists every calendar of the account. Without it Penfold only knows the main one. */
export const GOOGLE_CALENDAR_LIST_SCOPE = "https://www.googleapis.com/auth/calendar.calendarlist.readonly";
/** Scopes for a new Google sign-in: mail, who you are, calendar events, and the list of calendars. */
export const GOOGLE_SCOPES = `https://mail.google.com/ openid email profile ${GOOGLE_CALENDAR_SCOPE} ${GOOGLE_CALENDAR_LIST_SCOPE}`;
/** A calendar account added in Settings > Calendars: who you are and calendar events, no Gmail access. */
export const GOOGLE_CALENDAR_ONLY_SCOPES = `openid email profile ${GOOGLE_CALENDAR_SCOPE} ${GOOGLE_CALENDAR_LIST_SCOPE}`;
/** The scopes an account that signed in before calendar support has. */
export const GOOGLE_BASE_SCOPES = "https://mail.google.com/ openid email profile";
/** True when a granted-scope string (the token response's `scope`) includes the Calendar events scope. */
export const hasCalendarScope = (scope: string | undefined | null): boolean => (scope ?? "").split(/\s+/).includes(GOOGLE_CALENDAR_SCOPE);
/** Refresh this long before the access token expires. */
export const REFRESH_MARGIN_MS = 5 * 60 * 1000;

export type GoogleTokens = { accessToken: string; refreshToken: string; expiresAt: number };
export type GoogleSignIn = GoogleTokens & {
  email: string; name: string; /** Profile picture URL from the ID token, when Google sent one. */ picture?: string;
  /** Space-separated scopes Google actually granted (the user can untick some). Check with hasCalendarScope. */
  scope?: string;
};

export type GoogleAuthOptions = {
  clientId: string;
  clientSecret: string;
  openExternal: (url: string) => Promise<void>;
  fetch?: FetchLike;
  /** 0 = ephemeral. Tests pass a fixed port. */
  port?: number;
  timeoutMs?: number;
  now?: () => number;
  /** Scopes to ask for. Default GOOGLE_SCOPES. */
  scopes?: string;
  /** Incremental consent for an existing account: pre-selects it (login_hint) and adds to what it already granted (include_granted_scopes=true). */
  incremental?: { loginHint: string };
  /** Pre-selects an account in the consent window without adding what that account granted before (no include_granted_scopes). */
  loginHint?: string;
};

export function buildAuthUrl(p: { clientId: string; redirectUri: string; challenge: string; state: string; scopes?: string; loginHint?: string; hintOnly?: boolean }): string {
  const q = new URLSearchParams({
    client_id: p.clientId, redirect_uri: p.redirectUri, response_type: "code", scope: p.scopes ?? GOOGLE_SCOPES,
    code_challenge: p.challenge, code_challenge_method: "S256", access_type: "offline", prompt: "consent", state: p.state,
  });
  if (p.loginHint) {
    q.set("login_hint", p.loginHint);
    if (!p.hintOnly) q.set("include_granted_scopes", "true");
  }
  return `${GOOGLE_AUTH_URL}?${q.toString()}`;
}

/** Reads email, name and picture URL from the ID token payload. The token came straight from Google's token endpoint over TLS. */
export function parseIdToken(idToken: string): { email: string; name: string; picture?: string } {
  const payload = idToken.split(".")[1];
  if (!payload) throw new FlintError("auth", "Google did not return account details. Try signing in again.");
  try {
    const claims = z.object({ email: z.string(), name: z.string().optional(), picture: z.string().optional() }).parse(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
    return { email: claims.email.toLowerCase(), name: claims.name ?? "", ...(claims.picture ? { picture: claims.picture } : {}) };
  } catch {
    throw new FlintError("auth", "Google did not return account details. Try signing in again.");
  }
}

/** Loopback PKCE flow. Resolves with tokens plus the account's email and name. */
export async function startGoogleAuth(opts: GoogleAuthOptions): Promise<GoogleSignIn> {
  if (!opts.clientId || !opts.clientSecret) throw new FlintError("invalid", "Add a Google client ID and secret in Settings first.");
  const now = opts.now ?? Date.now;
  const { code, verifier, redirectUri } = await browserSignIn({
    who: "Google", host: "127.0.0.1", openExternal: opts.openExternal,
    authUrl: (p) => buildAuthUrl({
      clientId: opts.clientId, ...p,
      ...(opts.scopes ? { scopes: opts.scopes } : {}),
      ...(opts.incremental ? { loginHint: opts.incremental.loginHint } : opts.loginHint ? { loginHint: opts.loginHint, hintOnly: true } : {}),
    }),
    ...(opts.port === undefined ? {} : { port: opts.port }), ...(opts.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs }),
  });
  const t = await postToken("Google", GOOGLE_TOKEN_URL, {
    code, client_id: opts.clientId, client_secret: opts.clientSecret, redirect_uri: redirectUri,
    grant_type: "authorization_code", code_verifier: verifier,
  }, opts.fetch);
  if (!t.refresh_token) throw new FlintError("auth", "Google did not return a refresh token. Remove Penfold from your Google account permissions and try again.");
  if (!t.id_token) throw new FlintError("auth", "Google did not return account details. Try signing in again.");
  return { accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: now() + t.expires_in * 1000, ...parseIdToken(t.id_token), ...(t.scope ? { scope: t.scope } : {}) };
}

export type RefreshOptions = { clientId: string; clientSecret: string; refreshToken: string; fetch?: FetchLike; now?: () => number };

/** Exchanges a refresh token for a new access token. Google may rotate the refresh token; the new one is returned when it does. */
export async function refreshGoogleToken(opts: RefreshOptions): Promise<GoogleTokens> {
  const t = await postToken("Google", GOOGLE_TOKEN_URL, {
    client_id: opts.clientId, client_secret: opts.clientSecret, refresh_token: opts.refreshToken, grant_type: "refresh_token",
  }, opts.fetch);
  return { accessToken: t.access_token, refreshToken: t.refresh_token ?? opts.refreshToken, expiresAt: (opts.now ?? Date.now)() + t.expires_in * 1000 };
}
