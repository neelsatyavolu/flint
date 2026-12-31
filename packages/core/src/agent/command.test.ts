import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { nativeHostWrapperScript, refreshHostWrapper } from "../codes/helper/files";
import { commandTaken, refreshCommand, wrapperScript } from "./command";

const OLD = `#!/bin/sh\n# Installed by Flint. Run "Install flint command" in Settings to refresh it.\nELECTRON_RUN_AS_NODE=1 exec '/Applications/Flint.app/Contents/MacOS/Flint' '/Applications/Flint.app/Contents/Resources/cli/flint.js' "$@"\n`;
const NOW = wrapperScript("/Applications/Penfold.app/Contents/MacOS/Penfold", "/Applications/Penfold.app/Contents/Resources/cli/flint.js", true);
const dir = () => mkdtempSync(join(tmpdir(), "penfold-command-"));
const read = (d: string, name: string) => readFileSync(join(d, name), "utf8");

describe("refreshCommand", () => {
  it("points an old flint command at the renamed app and adds penfold beside it", () => {
    const d = dir();
    writeFileSync(join(d, "flint"), OLD, { mode: 0o755 });
    expect(refreshCommand([d], NOW)).toEqual([join(d, "penfold"), join(d, "flint")]);
    expect(read(d, "flint")).toBe(NOW);
    expect(read(d, "penfold")).toBe(NOW);
    expect(statSync(join(d, "penfold")).mode & 0o777).toBe(0o755);
    expect(refreshCommand([d], NOW)).toEqual([]);
  });

  it("installs nothing where nothing was installed, and touches no one else's command", () => {
    const d = dir();
    expect(refreshCommand([d], NOW)).toEqual([]);
    writeFileSync(join(d, "flint"), "#!/bin/sh\necho rocks\n");
    expect(refreshCommand([d], NOW)).toEqual([]);
    expect(existsSync(join(d, "penfold"))).toBe(false);
    writeFileSync(join(d, "flint"), OLD);
    writeFileSync(join(d, "penfold"), "#!/bin/sh\necho someone else\n");
    expect(refreshCommand([d], NOW)).toEqual([join(d, "flint")]);
    expect(read(d, "penfold")).toContain("someone else");
    expect(commandTaken([d])).toBe(true);
    writeFileSync(join(d, "penfold"), NOW);
    expect(commandTaken([d, dir()])).toBe(false);
  });
});

describe("refreshHostWrapper", () => {
  it("rewrites an installed wrapper only when the app's path changed", () => {
    const path = join(dir(), "flint-native-host");
    const now = nativeHostWrapperScript("/Applications/Penfold.app/x", "/cli.js", true);
    expect(refreshHostWrapper(path, now)).toBe(false);
    writeFileSync(path, nativeHostWrapperScript("/Applications/Flint.app/x", "/cli.js", true));
    expect(refreshHostWrapper(path, now)).toBe(true);
    expect(readFileSync(path, "utf8")).toBe(now);
    expect(refreshHostWrapper(path, now)).toBe(false);
  });
});
