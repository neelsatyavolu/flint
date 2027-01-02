import { FLINT_METHODS, type FlintMethod } from "@flint/core/api";
import type { AccountId, FlintEvent, ThreadId } from "@flint/core/types";
import { join } from "node:path";

const METHOD_SET: ReadonlySet<string> = new Set(FLINT_METHODS);

export type ParsedCall = { method: FlintMethod; args: unknown[] };
export type SerializedError = { code: string; message: string };
export type CallResult = { ok: true; value: unknown } | { ok: false; error: SerializedError };

/** The folder of the built extension for one browser family inside the bundled extension folder, or null for anything else. */
export function extensionFolder(extensionDir: string | null, family: unknown): string | null {
  if (!extensionDir || (family !== "chromium" && family !== "firefox")) return null;
  return join(extensionDir, family);
}

/** The file to hand to Claude Desktop, or null for anything else. */
export function claudeDesktopFile(dir: string, what: unknown): string | null {
  if (what === "extension") return join(dir, "penfold.mcpb");
  return what === "skill" ? join(dir, "penfold-skill.zip") : null;
}

/** Validates the raw arguments of a 'flint:call' invocation. Throws on anything unexpected. */
export function parseCall(method: unknown, args: unknown): ParsedCall {
  if (typeof method !== "string" || !METHOD_SET.has(method) || !Array.isArray(args)) {
    throw Object.assign(new Error("Invalid call"), { code: "invalid" });
  }
  return { method: method as FlintMethod, args };
}

export function serializeError(err: unknown): SerializedError {
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code;
    return { code: typeof code === "string" ? code : "internal", message: err.message };
  }
  return { code: "internal", message: typeof err === "string" ? err : "Something went wrong" };
}

/** Runs a validated call against the service and wraps the outcome in a result envelope. */
export async function dispatchCall(
  api: Partial<Record<string, (...a: unknown[]) => unknown>>,
  method: unknown,
  args: unknown,
): Promise<CallResult> {
  try {
    const call = parseCall(method, args);
    const fn = api[call.method];
    if (typeof fn !== "function") {
      return { ok: false, error: { code: "invalid", message: "Unknown method" } };
    }
    const value = await fn.apply(api, call.args);
    return { ok: true, value: value === undefined ? null : value };
  } catch (err) {
    return { ok: false, error: serializeError(err) };
  }
}

/**
 * True when the URL belongs to the app origin. Compares protocol and host
 * because Node reports an opaque origin ("null") for custom schemes.
 */
/** Pre-parses an app origin once so frame checks don't construct two URLs per IPC call. */
export function createOriginMatcher(origin: string): (url: string | undefined | null) => boolean {
  let expectedProtocol: string;
  let expectedHost: string;
  try {
    const parsed = new URL(origin);
    expectedProtocol = parsed.protocol;
    expectedHost = parsed.host;
  } catch {
    return () => false;
  }
  return (url) => {
    if (!url) return false;
    try {
      const a = new URL(url);
      return a.protocol === expectedProtocol && a.host === expectedHost;
    } catch {
      return false;
    }
  };
}

export function isSameOrigin(url: string | undefined | null, origin: string): boolean {
  return createOriginMatcher(origin)(url);
}

export const isTrustedFrameUrl = isSameOrigin;

/**
 * Coalesces high-frequency sync and mail_changed events over a short window while passing
 * latency-sensitive events (ai, toast, code, settings, new_mail, etc.) straight through.
 */
export function createEventCoalescer(emit: (event: FlintEvent) => void, windowMs = 60) {
  const pendingMail = new Map<AccountId, Set<ThreadId> | null>();
  const pendingSync = new Map<AccountId, Extract<FlintEvent, { type: "sync" }>>();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = (): void => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (pendingSync.size > 0) {
      const syncs = [...pendingSync.values()];
      pendingSync.clear();
      for (const ev of syncs) emit(ev);
    }
    if (pendingMail.size > 0) {
      const mails = [...pendingMail.entries()];
      pendingMail.clear();
      for (const [accountId, ids] of mails) {
        emit({ type: "mail_changed", accountId, threadIds: ids === null ? [] : [...ids] });
      }
    }
  };

  const schedule = (): void => {
    if (!timer) timer = setTimeout(flush, windowMs);
  };

  return {
    push(event: FlintEvent): void {
      if (event.type === "sync") {
        pendingSync.set(event.status.accountId, event);
        schedule();
        return;
      }
      if (event.type === "mail_changed") {
        if (event.threadIds.length === 0) {
          pendingMail.set(event.accountId, null);
        } else {
          const existing = pendingMail.get(event.accountId);
          if (existing === undefined) {
            pendingMail.set(event.accountId, new Set(event.threadIds));
          } else if (existing !== null) {
            for (const id of event.threadIds) existing.add(id);
          }
        }
        schedule();
        return;
      }
      emit(event);
    },
    dispose(): void {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      pendingMail.clear();
      pendingSync.clear();
    },
  };
}

const EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

export function isSafeExternalUrl(url: unknown): url is string {
  if (typeof url !== "string" || url.length > 8192) return false;
  try {
    return EXTERNAL_PROTOCOLS.has(new URL(url).protocol);
  } catch {
    return false;
  }
}
