import { rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { FlintApi } from "../api";
import { logger } from "../log";
import { autoconfig as detectServers, KNOWN_PROVIDERS } from "../mail/autoconfig";
import { resolveAuth, secretKey } from "../mail/connect";
import { hasCalendarScope, startGoogleAuth } from "../mail/google-oauth";
import { microsoftServer, startMicrosoftAuth } from "../mail/microsoft-oauth";
import { safeFilename } from "../mail/sync/attachments";
import { FlintError, type Account, type AddAccountInput, type AutoconfigResult, type Provider, type ServerConfig } from "../types";
import { checkConnection, checkGoogleMailbox } from "./connectionCheck";
import type { ServiceContext } from "./context";
import { applyRememberedSparkDefaults } from "./importSpark";
import { avatarStoreFor, fetchGoogleAccountPhoto } from "./avatars";

const log = logger("service.accounts");

export type AccountsApi = Pick<FlintApi,
  "listAccounts" | "autoconfig" | "testConnection" | "addAccount" | "addGoogleAccount" | "addMicrosoftAccount" | "updateAccount" | "removeAccount">;

const serverSchema = z.object({
  imapHost: z.string().trim(), imapPort: z.number().int().min(1).max(65535), imapSecure: z.boolean(),
  smtpHost: z.string().trim().min(1), smtpPort: z.number().int().min(1).max(65535), smtpSecure: z.boolean(),
  username: z.string().trim().min(1),
});
const emailSchema = z.string().trim().toLowerCase().email("Enter a full email address.");
const addInput = z.object({
  email: emailSchema,
  name: z.string().trim().max(200),
  password: z.string().min(1, "Enter the password."),
  provider: z.enum(["gmail", "imap"]).optional(),
  server: serverSchema.optional(),
  sendOnly: z.boolean().optional(),
});
const signInOptions = z.object({ sendOnly: z.boolean().optional() });
const microsoftOptions = signInOptions.extend({ accountId: z.string().optional() });
const patchSchema = z.object({
  name: z.string().trim().max(200),
  color: z.string().max(40).nullable(),
  sortOrder: z.number().int(),
  enabled: z.boolean(),
  showInUnified: z.boolean(),
  aliases: z.array(emailSchema).max(50),
  ...serverSchema.shape,
}).partial().strict();

const SERVER_FIELDS = ["imapHost", "imapPort", "imapSecure", "smtpHost", "smtpPort", "smtpSecure", "username"] as const;

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new FlintError("invalid", result.error.issues[0]?.message ?? "That input is not valid.");
  return result.data;
}

const serverOf = (s: ServerConfig): ServerConfig => ({
  imapHost: s.imapHost, imapPort: s.imapPort, imapSecure: s.imapSecure,
  smtpHost: s.smtpHost, smtpPort: s.smtpPort, smtpSecure: s.smtpSecure, username: s.username,
});

type Resolved = { server: ServerConfig; provider: Provider };

async function resolveServer(input: z.infer<typeof addInput>, sendOnly: boolean): Promise<Resolved> {
  if (input.server && !sendOnly && input.server.imapHost === "") throw new FlintError("invalid", "Enter the incoming mail server.");
  if (input.server) return { server: input.server, provider: input.provider ?? "imap" };
  const found = await detectServers(input.email);
  return { server: serverOf(found), provider: input.provider ?? found.provider };
}

export function accountsApi(ctx: ServiceContext): AccountsApi {
  const { store, platform } = ctx;
  const changed = (accountId: string) => ctx.emit({ type: "mail_changed", accountId, threadIds: [] });

  async function saveCredentials(accountId: string, secret: object): Promise<void> {
    await platform.secrets.set(secretKey(accountId), JSON.stringify(secret));
  }

  /** Adding an account in the other mode would silently start or stop its incoming mail, so that takes removing it first. */
  function requireSameMode(existing: Account | null, sendOnly: boolean | undefined): void {
    if (!existing || sendOnly === undefined || sendOnly === existing.sendOnly) return;
    throw new FlintError("conflict", existing.sendOnly
      ? `${existing.email} is already added for sending only. Remove it first to receive its mail too.`
      : `${existing.email} is already added, and you can send from it.`);
  }

  /** Logs in to the new servers with the saved credentials; throws unless both answer. Returns the patch to save. */
  async function checkNewServer(before: Account, patch: z.infer<typeof patchSchema>): Promise<z.infer<typeof patchSchema>> {
    const server = serverOf({ ...before, ...patch });
    if (!before.sendOnly && server.imapHost === "") throw new FlintError("invalid", "Enter the incoming mail server.");
    const auth = await resolveAuth({ ...before, username: server.username }, {
      secrets: platform.secrets,
      google: () => ctx.googleClient() ?? { clientId: "", clientSecret: "" },
      microsoft: ctx.microsoftClientId,
      fetch: (url, init) => ctx.fetch(url, init),
      now: ctx.now,
    });
    const result = await checkConnection(server, auth, before.sendOnly);
    if (result.imap !== "ok") throw new FlintError("auth", result.imap);
    if (result.smtp !== "ok") throw new FlintError("auth", result.smtp);
    // Signing in through the browser while the check ran fixes the servers to that provider's own.
    if (store.requireAccount(before.id).authKind !== before.authKind) throw new FlintError("conflict", "This account just signed in another way, so its servers weren't changed.");
    return result.smtpSecure === undefined ? patch : { ...patch, smtpSecure: result.smtpSecure };
  }

  return {
    async listAccounts() {
      return store.listAccounts();
    },

    async autoconfig(email) {
      try {
        const found = await detectServers(parse(emailSchema, email));
        const result: AutoconfigResult = { ...serverOf(found), hint: found.hint ?? null };
        return result;
      } catch (error) {
        log.info("autoconfig found nothing", { reason: (error as Error).message });
        return null;
      }
    },

    async testConnection(raw) {
      const input = parse(addInput, raw);
      const sendOnly = input.sendOnly ?? store.getAccountByEmail(input.email)?.sendOnly ?? false;
      const { server } = await resolveServer(input, sendOnly);
      return checkConnection(server, { user: server.username, pass: input.password }, sendOnly);
    },

    async addAccount(raw) {
      const input = parse(addInput, raw);
      const existing = store.getAccountByEmail(input.email);
      requireSameMode(existing, input.sendOnly);
      const sendOnly = existing?.sendOnly ?? input.sendOnly ?? false;
      const { server, provider } = await resolveServer(input, sendOnly);
      const password = provider === "gmail" ? input.password.replace(/\s+/g, "") : input.password;
      const result = await checkConnection(server, { user: server.username, pass: password }, sendOnly);
      if (result.imap !== "ok") throw new FlintError("auth", result.imap);
      if (result.smtp !== "ok") throw new FlintError("auth", result.smtp);

      // Bridge: the SMTP mode that worked (STARTTLS instead of implicit SSL) is what gets saved.
      const working = result.smtpSecure === undefined ? server : { ...server, smtpSecure: result.smtpSecure };
      let account: Account;
      if (existing) {
        // Signing in again: keep the mail, replace the credentials and server settings, reconnect.
        account = store.updateAccount(existing.id, { ...working, provider, authKind: "password", enabled: true });
        await saveCredentials(account.id, { password });
      } else {
        account = store.createAccount({ email: input.email, name: input.name, provider, authKind: "password", ...working, sendOnly });
        applyRememberedSparkDefaults(ctx, account);
        await saveCredentials(account.id, { password });
      }
      await ctx.syncs.restart(account.id);
      changed(account.id);
      return account;
    },

    async addGoogleAccount(rawOptions) {
      const { sendOnly } = parse(signInOptions, rawOptions ?? {});
      const client = ctx.googleClient();
      if (!client) throw new FlintError("invalid", "Add a Google client ID and secret in Settings, then try again.");
      const signIn = await (ctx.options.googleAuth ?? startGoogleAuth)({ ...client, openExternal: platform.openExternal, now: ctx.now });
      const secret = { accessToken: signIn.accessToken, refreshToken: signIn.refreshToken, expiresAt: signIn.expiresAt, ...(signIn.scope ? { scope: signIn.scope } : {}) };
      const calendarScope = hasCalendarScope(signIn.scope);
      const email = signIn.email.toLowerCase();
      const existing = store.getAccountByEmail(email);
      requireSameMode(existing, sendOnly);
      const server = serverOf({ ...KNOWN_PROVIDERS["gmail.com"]!, username: email });
      if (existing?.sendOnly ?? sendOnly) {
        const result = await (ctx.options.connectionCheck ?? checkConnection)(server, { user: email, accessToken: signIn.accessToken }, true);
        if (result.smtp !== "ok") throw new FlintError("auth", result.smtp);
      } else {
        // A Google account can exist without Gmail (mail hosted elsewhere). Find out before saving anything.
        await (ctx.options.googleMailboxCheck ?? checkGoogleMailbox)(server, email, signIn.accessToken, ctx.options.resolveMx);
      }
      let account: Account;
      if (existing) {
        // Google's own servers replace whatever was saved, so its token never goes to another host.
        account = store.updateAccount(existing.id, { ...server, provider: "gmail", authKind: "oauth_google", enabled: true, calendarScope });
        await saveCredentials(account.id, secret);
      } else {
        account = store.createAccount({
          email, name: signIn.name, provider: "gmail", authKind: "oauth_google", ...server,
          sendOnly: sendOnly ?? false,
        });
        if (calendarScope) account = store.updateAccount(account.id, { calendarScope });
        applyRememberedSparkDefaults(ctx, account);
        await saveCredentials(account.id, secret);
      }
      // Best effort: the picture is nice to have and must never fail a sign-in.
      account = await fetchGoogleAccountPhoto(ctx, account, signIn.picture).catch((e: Error) => { log.warn("profile picture failed", { reason: e.message }); return account; });
      await ctx.syncs.restart(account.id);
      changed(account.id);
      return account;
    },

    async addMicrosoftAccount(rawOptions) {
      const { sendOnly, accountId } = parse(microsoftOptions, rawOptions ?? {});
      const clientId = ctx.microsoftClientId();
      if (!clientId) throw new FlintError("invalid", "This copy of Penfold can't sign in with Microsoft. Install the latest version from penfoldmail.com.");
      const signIn = await (ctx.options.microsoftAuth ?? startMicrosoftAuth)({ clientId, openExternal: platform.openExternal, now: ctx.now, fetch: (url, init) => ctx.fetch(url, init) });
      const existing = store.getAccountByEmail(signIn.email);
      if (accountId !== undefined && existing?.id !== accountId) {
        throw new FlintError("invalid", `You signed in as ${signIn.email}. Try again and pick ${store.requireAccount(accountId).email}.`);
      }
      requireSameMode(existing, sendOnly);
      const mode = existing?.sendOnly ?? sendOnly ?? false;
      const server = microsoftServer(signIn);
      const result = await (ctx.options.connectionCheck ?? checkConnection)(server, { user: server.username, accessToken: signIn.accessToken }, mode);
      if (result.imap !== "ok") throw new FlintError("auth", result.imap);
      if (result.smtp !== "ok") throw new FlintError("auth", result.smtp);
      // Microsoft's own servers replace whatever was saved, so its token never goes to another host.
      const account = existing
        ? store.updateAccount(existing.id, { ...server, provider: "imap", authKind: "oauth_microsoft", enabled: true })
        : store.createAccount({ email: signIn.email, name: signIn.name, provider: "imap", authKind: "oauth_microsoft", ...server, sendOnly: mode });
      if (!existing) applyRememberedSparkDefaults(ctx, account);
      await saveCredentials(account.id, { accessToken: signIn.accessToken, refreshToken: signIn.refreshToken, expiresAt: signIn.expiresAt });
      await ctx.syncs.restart(account.id);
      changed(account.id);
      return account;
    },

    async updateAccount(id, rawPatch) {
      const patch = parse(patchSchema, rawPatch);
      const before = store.requireAccount(id);
      const serverChanged = SERVER_FIELDS.some((key) => patch[key] !== undefined && patch[key] !== before[key]);
      // Checking a server signs in to it, and a Google token must only ever reach Google.
      if (serverChanged && before.authKind === "oauth_microsoft") throw new FlintError("invalid", "This account signs in with Microsoft, so its servers can't be changed.");
      if (serverChanged && before.authKind === "oauth_google") throw new FlintError("invalid", "This account signs in with Google, so its servers can't be changed.");
      const checked = serverChanged ? await checkNewServer(before, patch) : patch;
      const account = store.updateAccount(id, checked);
      if (serverChanged || (patch.enabled !== undefined && patch.enabled !== before.enabled)) await ctx.syncs.restart(id);
      changed(id);
      return account;
    },

    async removeAccount(id) {
      store.requireAccount(id);
      await ctx.syncs.forget(id);
      await platform.secrets.delete(secretKey(id));
      store.deleteAccount(id);
      await avatarStoreFor(ctx).removeAccount(id).catch(() => undefined);
      await rm(join(platform.dataDir, "attachments", safeFilename(id, "account")), { recursive: true, force: true });
      ctx.scheduler.poke();
      changed(id);
    },
  };
}
