import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Where Penfold puts a copy of the extension for "Load unpacked": the folder inside the app bundle is hard to reach from a file picker. */
export const extensionCopyDir = (home: string): string => join(home, "Documents", "Penfold Browser Extension");
/** The folder's name until 1.5.0. Browsers load the extension from this path, so a copy made there stays there. */
export const oldExtensionCopyDir = (home: string): string => join(home, "Documents", "Flint Browser Extension");

const FAMILIES = ["chromium", "firefox"] as const;
/** Marks a folder Penfold made, so Penfold never replaces files it doesn't own. */
const MARKER = ".flint-extension";

/** True when `dir` holds a loadable Chromium build. */
export const hasExtension = (dir: string): boolean => existsSync(join(dir, "chromium", "manifest.json"));

/** Penfold may write into `dest` when it doesn't exist yet, is an empty real folder, or carries Penfold's marker. Symlinks never qualify. */
function ownedOrFree(dest: string): boolean {
  const stat = lstatSync(dest, { throwIfNoEntry: false });
  if (!stat) return true;
  if (!stat.isDirectory()) return false;
  return existsSync(join(dest, MARKER)) || readdirSync(dest).length === 0;
}

/**
 * Replaces each family folder in `dest` with the one from `source`. The new folder is staged next to the old one and
 * swapped in by two renames; if the second fails the old folder is put back. Returns false, touching nothing, when
 * `dest` is not Penfold's.
 */
export function copyExtension(source: string, dest: string): boolean {
  if (!ownedOrFree(dest)) return false;
  mkdirSync(dest, { recursive: true });
  writeFileSync(join(dest, MARKER), "Made by Penfold. Penfold replaces the folders here when it updates.\n");
  for (const family of FAMILIES) {
    const from = join(source, family);
    if (!existsSync(join(from, "manifest.json"))) continue;
    const target = join(dest, family);
    const staging = join(dest, `.${family}-new`);
    const old = join(dest, `.${family}-old`);
    rmSync(staging, { recursive: true, force: true });
    rmSync(old, { recursive: true, force: true });
    cpSync(from, staging, { recursive: true });
    const hadTarget = existsSync(target);
    if (hadTarget) renameSync(target, old);
    try {
      renameSync(staging, target);
    } catch (error) {
      if (hadTarget) renameSync(old, target);
      throw error;
    }
    rmSync(old, { recursive: true, force: true });
  }
  return true;
}
