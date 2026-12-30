import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { logger } from "@flint/core/log";
import type { FlintApi } from "@flint/core/api";
import { protocol } from "electron";
import { parseAttachmentUrl, sniffImageType } from "./attachment-url";

const log = logger("attachment-protocol");

/** Scheme core's mail sanitizer writes into inline images: flint-attachment://<attachmentId>. */
export const ATTACHMENT_SCHEME = "flint-attachment";

export const attachmentSchemeRegistration = {
  scheme: ATTACHMENT_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true },
} as const;

type AttachmentApi = Pick<FlintApi, "saveAttachment"> & {
  readAttachment?: (id: number) => Promise<Buffer>;
};

/** Serves inline mail images directly from memory when supported, falling back to a unique temp file. */
export function serveAttachments(getApi: () => AttachmentApi | null, dataDir: string): void {
  const dir = join(dataDir, "attachment-tmp");
  protocol.handle(ATTACHMENT_SCHEME, async (request) => {
    const id = parseAttachmentUrl(request.url);
    const api = getApi();
    if (id === null || !api) return new Response("Not found", { status: 404 });
    try {
      let bytes: Buffer;
      if (typeof api.readAttachment === "function") {
        bytes = await api.readAttachment(id);
      } else {
        const path = join(dir, `${id}-${randomUUID()}.bin`);
        await mkdir(dir, { recursive: true, mode: 0o700 });
        try {
          await api.saveAttachment(id, path);
          bytes = await readFile(path);
        } finally {
          await rm(path, { force: true }).catch(() => undefined);
        }
      }
      return new Response(new Uint8Array(bytes), {
        headers: { "content-type": sniffImageType(bytes), "x-content-type-options": "nosniff", "cache-control": "private, max-age=3600" },
      });
    } catch (err) {
      log.warn("inline attachment failed", { id, reason: err instanceof Error ? err.message : String(err) });
      return new Response("Not found", { status: 404 });
    }
  });
}
