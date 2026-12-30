import { sanitizeForDisplay, type SanitizeResult } from "../sanitize";
import type { Store } from "../store";
import type { StoredThreadMessage } from "../store/types";
import type { MessageRowId, MessageView, Settings } from "../types";
import { imagePolicy, type ImagePolicy } from "./imagePolicy";

/**
 * Inline (cid:) images are rewritten to this scheme: `flint-attachment://<attachmentId>`.
 * The desktop main process serves it by reading the attachment through saveAttachment/fetchAttachment.
 */
export const ATTACHMENT_URL_PREFIX = "flint-attachment://";

export const SANITIZE_CACHE_MAX = 200;
const SANITIZE_CACHE_MAX_BYTES = 16 * 1024 * 1024;

type SanitizeCacheEntry = { rawHtml: string; result: SanitizeResult; bytes: number };
const sanitizeCache = new Map<string, SanitizeCacheEntry>();
let sanitizeCacheBytes = 0;

/** Fast 64-bit FNV-1a-style pair hash over a string (sampled for very large bodies so cache hits stay sub-millisecond). */
function fastHash(s: string): string {
  let h1 = 0x811c9dc5 ^ s.length;
  let h2 = 0x01000193 ^ s.length;
  const feed = (start: number, end: number) => {
    for (let i = start; i < end; i++) {
      const c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193);
      h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
    }
  };
  if (s.length <= 65_536) {
    feed(0, s.length);
  } else {
    const chunk = 16_384;
    const mid = (s.length - chunk) >>> 1;
    feed(0, chunk);
    feed(mid, mid + chunk);
    feed(s.length - chunk, s.length);
  }
  return `${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

/** Clears cached sanitized HTML (all entries, or just those belonging to one message). */
function deleteCacheKey(key: string): void {
  const prev = sanitizeCache.get(key);
  if (!prev) return;
  sanitizeCache.delete(key);
  sanitizeCacheBytes = Math.max(0, sanitizeCacheBytes - prev.bytes);
}

export function clearSanitizeCache(messageId?: MessageRowId): void {
  if (messageId === undefined) {
    sanitizeCache.clear();
    sanitizeCacheBytes = 0;
    return;
  }
  const prefix = `${messageId}|`;
  for (const key of [...sanitizeCache.keys()]) {
    if (key.startsWith(prefix)) deleteCacheKey(key);
  }
}

function getCachedSanitize(key: string, rawHtml: string): SanitizeResult | undefined {
  const hit = sanitizeCache.get(key);
  if (!hit || hit.rawHtml !== rawHtml) return undefined;
  sanitizeCache.delete(key);
  sanitizeCache.set(key, hit);
  return hit.result;
}

function setCachedSanitize(key: string, rawHtml: string, result: SanitizeResult): void {
  const bytes = (rawHtml.length + result.html.length) * 2;
  if (bytes > SANITIZE_CACHE_MAX_BYTES) return;
  deleteCacheKey(key);
  while (sanitizeCache.size >= SANITIZE_CACHE_MAX || sanitizeCacheBytes + bytes > SANITIZE_CACHE_MAX_BYTES) {
    const oldest = sanitizeCache.keys().next().value;
    if (oldest === undefined) break;
    deleteCacheKey(oldest);
  }
  sanitizeCache.set(key, { rawHtml, result, bytes });
  sanitizeCacheBytes += bytes;
}

export function receiptsHostOf(endpoint: string): string | undefined {
  if (!endpoint.trim()) return undefined;
  try {
    return new URL(/^https?:\/\//i.test(endpoint) ? endpoint : `https://${endpoint}`).host;
  } catch {
    return undefined;
  }
}

export type ViewEnv = { store: Store; settings: Settings; policy: ImagePolicy; receiptsHost: string | undefined };

export function viewEnv(store: Store, settings: Settings): ViewEnv {
  return { store, settings, policy: imagePolicy(store, settings), receiptsHost: receiptsHostOf(settings.receipts.endpoint) };
}

const stripCid = (cid: string): string => cid.trim().replace(/^<|>$/g, "").trim().toLowerCase();

/** Builds the renderer's MessageView: sanitized HTML with the image policy applied, trackers removed, receipt attached. */
export function toMessageView(env: ViewEnv, m: StoredThreadMessage, pinned = m.flagged): MessageView {
  const level = env.policy.level(m.id, m.from, { isFromMe: m.isFromMe, inSent: m.inSent, headers: m.headers });
  const allow = level === "all";
  const recipients = [...m.to, ...m.cc, ...m.bcc].map((a) => a.address);
  const cidPairs = m.attachments.filter((a) => a.contentId).map((a) => [stripCid(a.contentId!), a.id] as const);
  const cids = new Map(cidPairs);
  let clean: SanitizeResult | null = null;
  if (m.rawHtml) {
    const cidKey = cidPairs.length ? cidPairs.map(([k, id]) => `${k}=${id}`).join(",") : "";
    const recipientsKey = level === "safe" ? recipients.join(",") : "";
    const cacheKey = `${m.id}|${m.rawHtml.length}|${fastHash(m.rawHtml)}|${level}|${env.settings.inbox.blockTrackers ? 1 : 0}|${env.receiptsHost ?? ""}|${recipientsKey}|${cidKey}`;
    clean = getCachedSanitize(cacheKey, m.rawHtml) ?? null;
    if (!clean) {
      clean = sanitizeForDisplay(m.rawHtml, {
        allowRemoteImages: allow,
        blockTrackers: env.settings.inbox.blockTrackers,
        ...(level === "safe" ? { safeImages: { recipients } } : {}),
        ...(env.receiptsHost ? { receiptsHost: env.receiptsHost } : {}),
        cidResolver: (cid) => {
          let id = cids.get(stripCid(cid));
          if (id === undefined && cid.includes("%")) {
            try { id = cids.get(stripCid(decodeURIComponent(cid))); } catch { /* malformed percent-encoding */ }
          }
          return id === undefined ? null : `${ATTACHMENT_URL_PREFIX}${id}`;
        },
      });
      setCachedSanitize(cacheKey, m.rawHtml, clean);
    }
  }
  return {
    id: m.id,
    accountId: m.accountId,
    threadId: m.threadId,
    messageId: m.messageId,
    from: m.from, to: m.to, cc: m.cc, bcc: m.bcc, replyTo: m.replyTo,
    subject: m.subject,
    date: m.date,
    seen: m.seen,
    pinned,
    isFromMe: m.isFromMe,
    snippet: m.snippet,
    html: clean?.html ?? null,
    text: m.text,
    bodyLoaded: m.bodyLoaded,
    remoteImages: clean?.blockedImages ? "blocked" : "allowed",
    ...(level === "safe" && clean?.hasRemoteImages ? { safeImages: true } : {}),
    hasTrackers: clean?.hasTrackers ?? false,
    attachments: m.attachments,
    unsubscribe: m.unsubscribe,
    receipt: m.messageId ? env.store.getReceiptDetailForMessage(m.accountId, m.messageId) : null,
  };
}
