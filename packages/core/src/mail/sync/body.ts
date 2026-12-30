import type { FetchMessageObject, ImapFlow, MessageStructureObject } from "imapflow";
import { simpleParser } from "mailparser";
import type { MessageBody } from "../../store/types";
import { walkStructure, type TextPart } from "./bodystructure";

/** Largest slice of one text part we download. */
export const MAX_PART_BYTES = 4 * 1024 * 1024;

const utf8FatalDecoder = new TextDecoder("utf-8", { fatal: true });
const win1252Decoder = new TextDecoder("windows-1252");

const UTF8_CHARSETS: Record<string, true> = { "utf-8": true, utf8: true };
const ASCII_OR_EMPTY_CHARSETS: Record<string, true> = { "": true, "us-ascii": true, ascii: true, "ansi_x3.4-1968": true };
const LATIN1_CHARSETS: Record<string, true> = {
  "iso-8859-1": true, "iso8859-1": true, iso_8859_1: true, "iso_8859-1": true, latin1: true, "latin-1": true, l1: true, cp1252: true, "windows-1252": true, "x-cp1252": true,
};
const HTML_META_CHARSET_RE = /<meta\b[^>]*charset\s*=\s*["']?\s*([a-z0-9._-]+)/i;

/**
 * False when `=` padding appears mid-stream (e.g. two concatenated base64 blocks from a mailing-list footer),
 * where Node's `Buffer.from(..., "base64")` would stop at the first `=`. Those fall back to mailparser.
 */
function isSingleBase64Stream(raw: Buffer): boolean {
  const firstEq = raw.indexOf(0x3d /* '=' */);
  if (firstEq < 0) return true;
  let eqCount = 0;
  for (let i = firstEq; i < raw.length; i++) {
    const b = raw[i]!;
    if (b === 0x3d) {
      eqCount += 1;
      if (eqCount > 2) return false;
    } else if (b !== 0x0d && b !== 0x0a && b !== 0x20 && b !== 0x09) {
      return false;
    }
  }
  return true;
}

async function fallbackSimpleParser(raw: Buffer, part: TextPart, charsetOverride?: string | null): Promise<string> {
  const cs = charsetOverride !== undefined ? charsetOverride : part.charset;
  const charset = cs ? `; charset="${cs.replace(/"/g, "")}"` : "";
  const format = part.format ? `; format="${part.format.replace(/"/g, "")}"` : "";
  const delsp = part.delsp ? `; delsp="${part.delsp.replace(/"/g, "")}"` : "";
  const head = `MIME-Version: 1.0\r\nContent-Type: ${part.type}${charset}${format}${delsp}\r\nContent-Transfer-Encoding: ${part.encoding}\r\n\r\n`;
  const parsed = await simpleParser(Buffer.concat([Buffer.from(head, "latin1"), raw]));
  return part.type === "text/html" ? (typeof parsed.html === "string" ? parsed.html : "") : (parsed.text ?? "");
}

function hexValue(b: number): number {
  if (b >= 0x30 && b <= 0x39) return b - 0x30;
  if (b >= 0x41 && b <= 0x46) return b - 0x37;
  if (b >= 0x61 && b <= 0x66) return b - 0x57;
  return -1;
}

/** Linear single-pass RFC 2045 quoted-printable decoder. */
function decodeQuotedPrintable(raw: Buffer): Buffer {
  const len = raw.length;
  const out = Buffer.allocUnsafe(len);
  let pos = 0;
  for (let i = 0; i < len; i++) {
    const b = raw[i]!;
    if (b === 0x3d /* '=' */) {
      // Soft line break: =\r\n, =\n, or =[ \t]+\r?\n
      let j = i + 1;
      while (j < len && (raw[j] === 0x20 || raw[j] === 0x09)) j++;
      if (j < len && raw[j] === 0x0d && j + 1 < len && raw[j + 1] === 0x0a) {
        i = j + 1;
        continue;
      }
      if (j < len && raw[j] === 0x0a) {
        i = j;
        continue;
      }
      if (i + 2 < len) {
        const hi = hexValue(raw[i + 1]!);
        const lo = hexValue(raw[i + 2]!);
        if (hi >= 0 && lo >= 0) {
          out[pos++] = (hi << 4) | lo;
          i += 2;
          continue;
        }
      }
    }
    out[pos++] = b;
  }
  return out.subarray(0, pos);
}

/**
 * Decodes one raw body part (transfer encoding and charset). Handles base64, quoted-printable and 7bit/8bit/binary
 * with UTF-8/ASCII/Latin1/Windows-1252 in a single linear pass, falling back to mailparser for format=flowed,
 * concatenated base64 streams, malformed UTF-8, or uncommon charsets/encodings.
 */
export async function decodeTextPart(raw: Buffer, part: TextPart): Promise<string> {
  if (part.format === "flowed") return fallbackSimpleParser(raw, part);

  const enc = (part.encoding ?? "7bit").trim().toLowerCase();
  const cs = (part.charset ?? "").trim().toLowerCase().replace(/^["']|["']$/g, "");
  const isUtf8 = Boolean(UTF8_CHARSETS[cs]);
  const isAsciiOrEmpty = Boolean(ASCII_OR_EMPTY_CHARSETS[cs]);
  const isLatin1 = Boolean(LATIN1_CHARSETS[cs]);
  const fastEncoding = enc === "" || enc === "7bit" || enc === "8bit" || enc === "binary" || enc === "quoted-printable"
    || (enc === "base64" && isSingleBase64Stream(raw));

  if (fastEncoding && (isUtf8 || isAsciiOrEmpty || isLatin1)) {
    let bytes: Buffer;
    if (enc === "base64") {
      bytes = Buffer.from(raw.toString("latin1"), "base64");
    } else if (enc === "quoted-printable") {
      bytes = decodeQuotedPrintable(raw);
    } else {
      bytes = raw;
    }

    let text: string | null = null;
    if (isLatin1) {
      text = win1252Decoder.decode(bytes);
    } else if (isUtf8) {
      try {
        text = utf8FatalDecoder.decode(bytes);
      } catch {
        // Declared UTF-8 contained invalid byte sequences: let mailparser handle recovery.
        return fallbackSimpleParser(raw, part);
      }
    } else {
      // Missing charset or us-ascii: prefer strict UTF-8, else honor HTML <meta charset> or fall back to windows-1252.
      try {
        text = utf8FatalDecoder.decode(bytes);
      } catch {
        if (part.type === "text/html") {
          const headSample = bytes.subarray(0, 4096).toString("latin1");
          const metaCs = HTML_META_CHARSET_RE.exec(headSample)?.[1]?.trim().toLowerCase();
          if (metaCs && !LATIN1_CHARSETS[metaCs] && !UTF8_CHARSETS[metaCs] && !ASCII_OR_EMPTY_CHARSETS[metaCs]) {
            return fallbackSimpleParser(raw, part, metaCs);
          }
        }
        text = win1252Decoder.decode(bytes);
      }
    }
    return part.type === "text/plain" ? text.replace(/\r\n/g, "\n") : text;
  }

  return fallbackSimpleParser(raw, part);
}

/**
 * Downloads the text and html bodies of one message. The mailbox must be selected (hold a lock).
 * Pass the BODYSTRUCTURE when it is already known to save a round trip.
 */
export async function loadBody(client: ImapFlow, uid: number, structure?: MessageStructureObject): Promise<MessageBody | null> {
  let tree = structure;
  if (!tree) {
    const s = await client.fetchOne(String(uid), { bodyStructure: true }, { uid: true });
    if (!s) return null;
    tree = s.bodyStructure;
  }
  const info = walkStructure(tree);
  if (info.text.length === 0) return { text: null, html: null };
  const msg: FetchMessageObject | false = await client.fetchOne(
    String(uid),
    { bodyParts: info.text.map((p) => ({ key: p.part, maxLength: MAX_PART_BYTES })) },
    { uid: true },
  );
  if (!msg) return null;
  const texts: string[] = [];
  const htmls: string[] = [];
  for (const part of info.text) {
    const raw = msg.bodyParts?.get(part.part) ?? msg.bodyParts?.get(part.part.toLowerCase());
    if (!raw) continue;
    const decoded = await decodeTextPart(raw, part);
    (part.type === "text/html" ? htmls : texts).push(decoded);
  }
  return { text: texts.length ? texts.join("\n\n") : null, html: htmls.length ? htmls.join("\n") : null };
}
