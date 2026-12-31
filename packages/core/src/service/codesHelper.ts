import { existsSync, lstatSync, readFileSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { FlintApi } from "../api";
import { CODES_EXTENSION_ID, CODES_FIREFOX_ID, CODES_HOST_NAME, codesPaths } from "../codes/contract";
import { browserStatuses, installManifests, removeManifests, type BrowserEnv } from "../codes/helper/browsers";
import { copyExtension, extensionCopyDir, hasExtension, oldExtensionCopyDir } from "../codes/helper/extensionCopy";
import { nativeHostWrapperScript, writeFileAtomic } from "../codes/helper/files";
import { logger } from "../log";
import { FlintError, type BrowserHelperStatus } from "../types";
import type { ServiceContext } from "./context";

const log = logger("service.codesHelper");

/** Installs/removes the host wrapper and the per-browser host manifests. Home and data dir are injectable via ServiceOptions.browserHome and platform.dataDir. */
export type CodesHelperApi = Pick<FlintApi, "browserHelperStatus" | "installBrowserHelper" | "removeBrowserHelper">;

export function codesHelperApi(ctx: ServiceContext): CodesHelperApi {
  const wrapperPath = codesPaths(ctx.platform.dataDir).wrapperPath;
  const home = ctx.options.browserHome ?? homedir();
  const env: BrowserEnv = {
    home, wrapperPath,
    applicationsDirs: ctx.options.browserHome ? [join(home, "Applications")] : ["/Applications", join(home, "Applications")],
  };
  const cliPath = (): string | null => (ctx.options.cliPath && existsSync(ctx.options.cliPath) ? ctx.options.cliPath : null);
  const wrapperInstalled = (): boolean => lstatSync(wrapperPath, { throwIfNoEntry: false })?.isFile() ?? false;
  const bundledDir = (): string | null => (ctx.options.extensionDir && existsSync(ctx.options.extensionDir) ? ctx.options.extensionDir : null);
  /**
   * Install records the Documents copy in Penfold's own data folder. Documents is looked at only when that record exists,
   * because the first look makes macOS ask for access, and nobody who hasn't clicked Install should see that.
   */
  const copyRecord = join(ctx.platform.dataDir, "extension-copy");
  const recorded = (): boolean => existsSync(copyRecord);
  const recordedDir = (): string | null => {
    try {
      return readFileSync(copyRecord, "utf8").trim();
    } catch (error) {
      log.warn("couldn't read where the extension was copied", { reason: (error as Error).message });
      return null;
    }
  };
  const copyDir = recorded() && recordedDir() === oldExtensionCopyDir(home) ? oldExtensionCopyDir(home) : extensionCopyDir(home);
  /** The Documents copy once Install made it, else the folder in the app. */
  const extensionDir = (): string | null => (recorded() && hasExtension(copyDir) ? copyDir : bundledDir());
  /** Copies the bundled extension to Documents. Failure is logged, not thrown: the steps then show the folder in the app. */
  const refreshCopy = (): void => {
    const source = bundledDir();
    if (!source || !hasExtension(source)) return;
    try {
      if (copyExtension(source, copyDir)) writeFileAtomic(copyRecord, `${copyDir}\n`, 0o600);
      else log.warn("left the extension folder in Documents alone: Penfold didn't make it", {});
    } catch (error) {
      log.warn("couldn't copy the extension to Documents", { reason: (error as Error).message });
    }
  };

  // An unpacked extension runs from its folder, so keep the Documents copy in step with this version of Penfold.
  if (recorded()) refreshCopy();

  const status = (): BrowserHelperStatus => ({
    hostName: CODES_HOST_NAME, extensionId: CODES_EXTENSION_ID, firefoxId: CODES_FIREFOX_ID,
    wrapperPath, wrapperInstalled: wrapperInstalled(), cliAvailable: cliPath() !== null, extensionDir: extensionDir(),
    browsers: browserStatuses(env),
  });
  const fail = (what: string, error: unknown): never => {
    log.warn(what, { reason: (error as Error).message });
    throw new FlintError("permission", `${what}. ${(error as Error).message}`);
  };

  return {
    async browserHelperStatus() {
      return status();
    },

    async installBrowserHelper() {
      const script = cliPath();
      if (!script) throw new FlintError("not_found", "This build of Penfold doesn't include the penfold command, which the browser helper needs.");
      try {
        writeFileAtomic(wrapperPath, nativeHostWrapperScript(process.execPath, script, Boolean(process.versions.electron)), 0o755);
        installManifests(env);
      } catch (error) {
        return fail("Penfold couldn't set up the browser helper", error);
      }
      refreshCopy();
      log.info("installed the browser helper", { wrapperPath });
      return status();
    },

    async removeBrowserHelper() {
      try {
        removeManifests(env);
        if (lstatSync(wrapperPath, { throwIfNoEntry: false })?.isFile()) unlinkSync(wrapperPath);
        if (recorded()) unlinkSync(copyRecord);
      } catch (error) {
        return fail("Penfold couldn't remove the browser helper", error);
      }
      return status();
    },
  };
}
