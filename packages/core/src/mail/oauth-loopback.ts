import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { z } from "zod";
import { FlintError } from "../types";

// What Google and Microsoft sign-in share: PKCE, the page on this computer the browser returns to, and the token request.

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const tokenResponse = z.object({
  access_token: z.string(),
  refresh_token: z.string().optional(),
  expires_in: z.number().default(3600),
  id_token: z.string().optional(),
  scope: z.string().optional(),
});
export type TokenResponse = z.infer<typeof tokenResponse>;
const errorResponse = z.object({ error: z.string().optional(), error_description: z.string().optional() });

const defaultFetch: FetchLike = (url, init) => fetch(url, init);
const b64url = (buf: Buffer): string => buf.toString("base64url");

export function createPkce(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(32));
  return { verifier, challenge: b64url(createHash("sha256").update(verifier).digest()) };
}

/** `who` ("Google", "Microsoft") names the provider in every message. */
export async function postToken(who: string, url: string, params: Record<string, string>, f: FetchLike = defaultFetch): Promise<TokenResponse> {
  let res;
  try {
    res = await f(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params).toString(),
    });
  } catch {
    throw new FlintError("network", `Could not reach ${who}. Check your connection and try again.`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = errorResponse.safeParse(data);
    const code = err.success ? err.data.error : undefined;
    if (res.status >= 500 || res.status === 429) throw new FlintError("network", `${who} is temporarily unavailable. Penfold will try again.`);
    if (code === "invalid_grant") throw new FlintError("auth", `${who} sign-in expired. Sign in again.`);
    throw new FlintError("auth", `${who} rejected the sign-in${code ? ` (${code})` : ""}.`);
  }
  return tokenResponse.parse(data);
}

const escapeHtml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const PAGE = (msg: string): string =>
  `<!doctype html><meta charset="utf-8"><title>Penfold</title><body style="font:16px system-ui;margin:4rem auto;max-width:28rem;color:#222"><p>${escapeHtml(msg)}</p></body>`;

function waitForCode(who: string, server: Server, state: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new FlintError("auth", `${who} sign-in timed out. Try again.`)), timeoutMs);
    server.on("request", (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== "/oauth2callback") {
        res.writeHead(404).end();
        return;
      }
      const error = url.searchParams.get("error");
      const code = url.searchParams.get("code");
      // A request without our state is not the provider's redirect (a stray page or a port scan): answer it and keep waiting.
      if (url.searchParams.get("state") !== state) {
        res.writeHead(400, { "content-type": "text/html" }).end(PAGE("This request could not be verified."));
        return;
      }
      const fail = (message: string) => {
        res.writeHead(400, { "content-type": "text/html" }).end(PAGE(message));
        clearTimeout(timer);
        reject(new FlintError("auth", message));
      };
      if (error) return fail(error === "access_denied" ? `${who} sign-in was cancelled.` : `${who} sign-in failed.`);
      if (!code) return fail(`${who} sign-in could not be verified. Try again.`);
      res.writeHead(200, { "content-type": "text/html" }).end(PAGE("Signed in. You can close this tab and return to Penfold."));
      clearTimeout(timer);
      resolve(code);
    });
  });
}

export type BrowserSignIn = {
  who: string;
  /** The host in the return address. Both providers ignore the port; Microsoft only does so for "localhost". */
  host: "127.0.0.1" | "localhost";
  authUrl: (p: { redirectUri: string; challenge: string; state: string }) => string;
  openExternal: (url: string) => Promise<void>;
  /** 0 = ephemeral. Tests pass a fixed port. */
  port?: number;
  timeoutMs?: number;
};

/** Opens the provider's page in the browser and waits for it to come back with a code. */
export async function browserSignIn(o: BrowserSignIn): Promise<{ code: string; verifier: string; redirectUri: string }> {
  const { verifier, challenge } = createPkce();
  const state = b64url(randomBytes(16));
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(o.port ?? 0, "127.0.0.1", resolve);
  });
  try {
    const redirectUri = `http://${o.host}:${(server.address() as AddressInfo).port}/oauth2callback`;
    const codePromise = waitForCode(o.who, server, state, o.timeoutMs ?? 5 * 60 * 1000);
    codePromise.catch(() => undefined);
    await o.openExternal(o.authUrl({ redirectUri, challenge, state }));
    return { code: await codePromise, verifier, redirectUri };
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
