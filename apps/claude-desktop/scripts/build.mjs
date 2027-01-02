/** Builds dist/penfold.mcpb (the extension) and dist/penfold-skill.zip (the skill to upload), both for this version of Penfold. */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { skillMarkdown } from "../../../packages/core/src/agent/skill.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = join(root, "dist");
const { version } = JSON.parse(readFileSync(join(root, "../desktop/package.json"), "utf8"));
const zip = (cwd, out, ...entries) => execFileSync("/usr/bin/zip", ["-q", "-r", "-X", out, ...entries], { cwd });

rmSync(dist, { recursive: true, force: true });
const stage = join(dist, "stage");
mkdirSync(join(stage, "extension/server"), { recursive: true });
mkdirSync(join(stage, "skill/penfold"), { recursive: true });

const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
writeFileSync(join(stage, "extension/manifest.json"), `${JSON.stringify({ ...manifest, version }, null, 2)}\n`);
copyFileSync(join(root, "server/index.mjs"), join(stage, "extension/server/index.mjs"));
execFileSync("/usr/bin/sips", ["-z", "512", "512", join(root, "../desktop/build/icon.png"), "--out", join(stage, "extension/icon.png")], { stdio: "ignore" });
zip(join(stage, "extension"), join(dist, "penfold.mcpb"), "manifest.json", "icon.png", "server");

// Claude wants the skill's folder at the top of the zip, not SKILL.md by itself.
writeFileSync(join(stage, "skill/penfold/SKILL.md"), skillMarkdown(version));
zip(join(stage, "skill"), join(dist, "penfold-skill.zip"), "penfold");
rmSync(stage, { recursive: true });
