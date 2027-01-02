import { execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { ACT, findCommand, handle, READ, refusal, runTool } from "../server/index.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const temp = () => mkdtempSync(join(tmpdir(), "penfold-claude-"));

/** A stand-in `penfold` that prints its arguments one per line. */
function fakeCommand(dir, body = 'printf "%s\\n" "$@"') {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "penfold");
  writeFileSync(path, `#!/bin/sh\n# Installed by Penfold. Test.\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

describe("what Claude may run", () => {
  it("covers every penfold command once, except watch, which never ends", () => {
    const source = readFileSync(join(root, "../cli/src/program.ts"), "utf8");
    const verbs = /VERB_HELP[^{]*\{([^}]*)\}/.exec(source)[1];
    const names = [...source.matchAll(/command\("([a-z-]+)"/g), ...verbs.matchAll(/"?([a-z-]+)"?: "/g)].map((m) => m[1]);
    expect([...READ, ...ACT].sort()).toEqual([...new Set(names)].filter((n) => n !== "watch").sort());
  });

  it("keeps commands that change mail out of the read-only tool", () => {
    expect(refusal("penfold_read", ["list", "--unread"])).toBeNull();
    expect(refusal("penfold_read", ["send", "12"])).toMatch(/penfold_act/);
    expect(refusal("penfold_read", ["--json", "send", "12"])).toMatch(/isn't a command/);
    expect(refusal("penfold_act", ["watch"])).toMatch(/isn't a command/);
    expect(refusal("penfold_act", [])).toMatch(/list of words/);
  });

  it("won't let Claude pose as another agent or read a file into a message", () => {
    expect(refusal("penfold_act", ["send", "12", "--as", "codex"])).toMatch(/--as/);
    expect(refusal("penfold_act", ["send", "12", "--as=codex"])).toMatch(/--as/);
    expect(refusal("penfold_act", ["draft", "--body-file=/etc/hosts"])).toMatch(/--body/);
  });
});

describe("running penfold", () => {
  it("passes arguments as they are, with no shell, under Claude Desktop's name", async () => {
    const r = await runTool("penfold_act", ["reply", "1", "--body", "$(whoami); it's `fine`"], fakeCommand(temp()));
    expect(r.isError).toBeUndefined();
    expect(r.content[0].text.split("\n")).toEqual(["--as", "claude-desktop", "reply", "1", "--body", "$(whoami); it's `fine`"]);
  });

  it("explains a Penfold that isn't running and a command that isn't installed", async () => {
    const closed = await runTool("penfold_read", ["list"], fakeCommand(temp(), "exit 2"));
    expect(closed).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/isn't running/) }] });
    expect(await runTool("penfold_read", ["list"], null)).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/Settings → Agents/) }] });
  });

  it("skips someone else's penfold", () => {
    const other = temp();
    const ours = temp();
    writeFileSync(join(other, "penfold"), "#!/bin/sh\necho rocks\n");
    const path = fakeCommand(ours);
    expect(findCommand([other])).toBeNull();
    expect(findCommand([other, ours])).toBe(path);
  });
});

describe("messages", () => {
  it("answers requests, stays quiet on notifications and rejects what it doesn't know", async () => {
    expect((await handle({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })).result.protocolVersion).toBe("2025-06-18");
    expect(await handle({ method: "notifications/initialized" })).toBeNull();
    expect((await handle({ id: 2, method: "tools/list" })).result.tools.map((t) => t.annotations.readOnlyHint)).toEqual([true, false]);
    expect((await handle({ id: 3, method: "tools/call", params: { name: "rm" } })).error.code).toBe(-32602);
    expect((await handle({ id: 4, method: "resources/list" })).error.code).toBe(-32601);
  });
});

describe("the built files", () => {
  const out = temp();
  beforeAll(() => {
    execFileSync(process.execPath, [join(root, "scripts/build.mjs")]);
    execFileSync("/usr/bin/unzip", ["-q", join(root, "dist/penfold.mcpb"), "-d", join(out, "ext")]);
    execFileSync("/usr/bin/unzip", ["-q", join(root, "dist/penfold-skill.zip"), "-d", join(out, "skill")]);
  }, 30_000);

  it("carry this Penfold's version, with the skill in its own folder", () => {
    const { version } = JSON.parse(readFileSync(join(root, "../desktop/package.json"), "utf8"));
    expect(JSON.parse(readFileSync(join(out, "ext/manifest.json"), "utf8")).version).toBe(version);
    const skill = readFileSync(join(out, "skill/penfold/SKILL.md"), "utf8");
    expect(skill).toContain(`penfold-version: "${version}"`);
    expect(skill).toContain("penfold_read");
    expect(/^description: (.*)$/m.exec(skill)[1].length).toBeLessThanOrEqual(1024);
  });

  it("start from the unpacked extension and run the command", async () => {
    const home = temp();
    fakeCommand(join(home, ".local/bin"));
    const child = spawn(process.execPath, [join(out, "ext/server/index.mjs")], { env: { ...process.env, HOME: home } });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const ask = async (message) => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
      return JSON.parse((await lines.next()).value);
    };
    expect((await ask({ id: 1, method: "initialize", params: {} })).result.serverInfo.name).toBe("penfold");
    const called = await ask({ id: 2, method: "tools/call", params: { name: "penfold_read", arguments: { args: ["status"] } } });
    expect(called.result.content[0].text).toBe("--as\nclaude-desktop\nstatus");
    child.kill();
  });
});
