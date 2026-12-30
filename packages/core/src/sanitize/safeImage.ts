/**
 * Decides whether a remote image looks the same for every recipient, so loading it does not tell the sender
 * which person opened the mail. Used under the "safe" remote images setting for senders the user has not trusted.
 * It is a heuristic: a sender can still hide a per-recipient id in an ordinary-looking file name.
 */

/** Query parameters that name the reader or the send. Any value under these makes the image personal. */
const IDENTITY_PARAMS: Record<string, true> = {
  u: true, uid: true, user: true, userid: true, user_id: true, rid: true, recipient: true, recipient_id: true, sub: true, subscriber: true, subscriber_id: true, sid: true,
  e: true, em: true, email: true, mail: true, addr: true, contact: true, contact_id: true, cid: true, mid: true, msgid: true, message_id: true, eid: true, tid: true, lid: true,
  token: true, t: true, hash: true, h: true, key: true, k: true, jwt: true, sig: true, signature: true, track: true, tracking: true, trk: true, open: true, upn: true, p: true, d: true, c: true, r: true,
};

/** Query parameters image services use for size, format and cache busting. Their values are ignored. */
const LAYOUT_PARAMS: Record<string, true> = {
  w: true, h: true, width: true, height: true, fit: true, crop: true, auto: true, fm: true, format: true, q: true, quality: true, dpr: true, v: true, ver: true, version: true,
  size: true, s: true, resize: true, bg: true, border: true, rect: true, fl: true, f: true, ar: true, gravity: true, scale: true, mode: true, rev: true, ts: true, cb: true, cache: true,
};

const IMAGE_FILE = /\.(?:png|jpe?g|gif|webp|avif|svg|bmp|ico)$/i;
const ANY_EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
const utf8 = new TextEncoder();

/** Unbroken runs of letters and digits long enough to be an id or encoded payload. */
function tokenRuns(text: string, minLength: number): string[] {
  return (text.match(/[a-z0-9]+/gi) ?? []).filter((run) => run.length >= minLength && /[a-z]/i.test(run) && /\d/.test(run));
}

/** Image CDNs file content under a hex hash (md5 to sha256), which is the same for every recipient. */
const CONTENT_HASH = /^[0-9a-f]{16,64}$/i;

/** The forms a recipient address takes when a sender embeds it in a URL. */
function addressForms(address: string): string[] {
  const a = address.trim().toLowerCase();
  if (!a.includes("@")) return [];
  const b64 = btoa(String.fromCharCode(...utf8.encode(a))).replace(/=+$/, "");
  const lower = b64.toLowerCase();
  const urlSafe = lower.replace(/\+/g, "-").replace(/\//g, "_");
  return urlSafe === lower ? [a, lower] : [a, lower, urlSafe];
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function checkSafeImageUrl(url: string, forms: readonly string[], parsed?: URL): boolean {
  let u: URL;
  if (parsed) {
    u = parsed;
  } else {
    try {
      u = new URL(url);
    } catch {
      return false;
    }
  }
  if (u.protocol !== "https:" || u.username || u.password) return false;
  const whole = decoded(url).toLowerCase();
  for (const form of forms) if (whole.includes(form)) return false;
  // Any address at all in the URL (not only the reader's) is almost always a mailing list id.
  if (ANY_EMAIL_RE.test(whole)) return false;

  const segments = u.pathname.split("/").filter(Boolean).map(decoded);
  const endsInImage = IMAGE_FILE.test(segments.at(-1) ?? "");
  for (const [i, segment] of segments.entries()) {
    const isFile = endsInImage && i === segments.length - 1;
    const stem = isFile ? segment.replace(IMAGE_FILE, "") : segment;
    // A file name may carry a content hash; a run longer than a sha1 is an encoded payload.
    if (isFile ? tokenRuns(stem, 41).length > 0 : tokenRuns(stem, 16).some((run) => !endsInImage || !CONTENT_HASH.test(run))) return false;
  }

  for (const [name, value] of u.searchParams) {
    const key = name.toLowerCase();
    if (LAYOUT_PARAMS[key]) continue;
    if (IDENTITY_PARAMS[key] && value) return false;
    if (value.length >= 12 && /\d/.test(value)) return false;
  }
  return true;
}

/** Precomputes recipient address forms once per message so multi-image messages don't re-encode per <img>. */
export function createSafeImageMatcher(recipients?: readonly string[]): (url: string, parsed?: URL) => boolean {
  const forms: string[] = [];
  for (const r of recipients ?? []) {
    if (typeof r === "string") forms.push(...addressForms(r));
  }
  return (url, parsed) => checkSafeImageUrl(url, forms, parsed);
}

/** True when the remote https image URL carries nothing that identifies the reader. */
export function isSafeImageUrl(url: string, recipients: readonly string[] = []): boolean {
  const forms: string[] = [];
  for (const r of recipients ?? []) {
    if (typeof r === "string") forms.push(...addressForms(r));
  }
  return checkSafeImageUrl(url, forms);
}
