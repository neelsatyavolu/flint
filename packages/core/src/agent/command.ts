import { lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { shellQuote, writeFileAtomic } from "../codes/helper/files";

export const COMMAND_NAME = "penfold";
/** The command's name until 1.5.0. A copy the app installed keeps working, so scripts and agents that call it don't break. */
export const OLD_COMMAND_NAME = "flint";
const WRITTEN_BY_US = /^#!\/bin\/sh\n# Installed by (?:Flint|Penfold)\. /;

export const commandDirs = (home: string = homedir()): string[] => [join(home, ".local", "bin"), "/usr/local/bin"];

/**
 * The command line wrapper. The desktop app is Electron, so it runs the bundled CLI script with the
 * app's own binary in node mode (ELECTRON_RUN_AS_NODE=1) and needs no system Node. Outside Electron
 * (dev, tests) process.execPath is a plain node binary and runs the script directly.
 */
export function wrapperScript(executable: string, cliPath: string, electron: boolean): string {
  const prefix = electron ? "ELECTRON_RUN_AS_NODE=1 " : "";
  return `#!/bin/sh\n# Installed by Penfold. Run "Install penfold command" in Settings to refresh it.\n${prefix}exec ${shellQuote(executable)} ${shellQuote(cliPath)} "$@"\n`;
}

/** What the wrapper at `path` holds, or null when there is none or it isn't ours. */
function ours(path: string): string | null {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return null;
  const body = readFileSync(path, "utf8");
  return WRITTEN_BY_US.test(body) ? body : null;
}

/** True when running `penfold` would start someone else's program: the old name is then the safe one to use. */
export function commandTaken(dirs: readonly string[]): boolean {
  return dirs.some((dir) => {
    const path = join(dir, COMMAND_NAME);
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined && ours(path) === null;
  });
}

/**
 * Points commands installed earlier at the app's current path, which changes when the app is renamed or moved, and adds
 * `penfold` beside an old `flint`. Installs nothing where nothing was installed. Returns the paths it wrote.
 */
export function refreshCommand(dirs: readonly string[], body: string): string[] {
  const written: string[] = [];
  for (const dir of dirs) {
    const path = join(dir, COMMAND_NAME);
    const oldPath = join(dir, OLD_COMMAND_NAME);
    const old = ours(oldPath);
    const taken = lstatSync(path, { throwIfNoEntry: false }) !== undefined;
    const current = ours(path);
    if (current !== null ? current !== body : old !== null && !taken) {
      writeFileAtomic(path, body, 0o755);
      written.push(path);
    }
    if (old !== null && old !== body) {
      writeFileAtomic(oldPath, body, 0o755);
      written.push(oldPath);
    }
  }
  return written;
}
