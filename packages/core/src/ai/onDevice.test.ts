import { TOKENS_KEY } from "./auth";
import { makeContext } from "./testing";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { createAiEngine, ON_DEVICE_KEY } from "./engine";
import { createOnDeviceModel, OnDeviceError, promptFrom, type OnDeviceModel, type OnDeviceRequest } from "./onDevice";
import { smallDigest, smallReply, smallSort, smallSummary } from "./small";
import { translateHere } from "./translateHere";

/** A stand-in for the helper: `answer` gets each request and writes replies. */
function helper(answer: (req: Record<string, unknown>, reply: (r: object) => void) => void) {
  const spawned: { kill: ReturnType<typeof vi.fn>; exit: () => void }[] = [];
  const spawnHelper = () => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill: vi.fn() });
    child.stdin.on("data", (d: Buffer) => String(d).split("\n").filter(Boolean).forEach((l) => {
      const req = JSON.parse(l) as Record<string, unknown>;
      answer(req, (r) => child.stdout.write(`${JSON.stringify({ id: req.id, ...r })}\n`));
    }));
    spawned.push({ kill: child.kill, exit: () => child.emit("exit", 1) });
    return child as never;
  };
  return { spawnHelper, spawned };
}

describe("the on-device helper", () => {
  const ask = { system: "s", messages: [{ role: "user" as const, content: "hi" }] };

  it("streams an answer, then leaves once it is idle", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const h = helper((_r, reply) => { reply({ delta: "Hel" }); reply({ delta: "lo" }); reply({ done: true, text: "Hello" }); });
      const model = createOnDeviceModel({ helperPath: "/x", spawnHelper: h.spawnHelper, idleExitMs: 1000 });
      const seen: string[] = [];
      expect(await model.generate({ ...ask, onText: (t) => seen.push(t) })).toBe("Hello");
      expect(seen).toEqual(["Hel", "lo"]);
      expect(h.spawned[0]!.kill).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1000);
      expect(h.spawned[0]!.kill).toHaveBeenCalled();
      await model.generate({ ...ask, onText: () => undefined });
      expect(h.spawned).toHaveLength(2);
    } finally { vi.useRealTimers(); }
  });

  it("cancels, and says what went wrong", async () => {
    const ops: unknown[] = [];
    const h = helper((r, reply) => { ops.push(r.op); if (r.prompt === "long") reply({ error: "too_long", message: "x" }); });
    const model = createOnDeviceModel({ helperPath: "/x", spawnHelper: h.spawnHelper });
    await expect(model.generate({ ...ask, messages: [{ role: "user", content: "long" }], onText: () => undefined })).rejects.toMatchObject({ kind: "too_long" });
    const stop = new AbortController();
    const waiting = model.generate({ ...ask, signal: stop.signal, onText: () => undefined });
    stop.abort();
    await expect(waiting).rejects.toMatchObject({ kind: "cancelled" });
    await vi.waitFor(() => expect(ops).toContain("cancel"));
    model.dispose();
  });

  it("fails what was waiting when the helper dies, and starts a new one", async () => {
    let silent = true;
    const h = helper((_r, reply) => { if (!silent) reply({ done: true, text: "ok" }); });
    const model = createOnDeviceModel({ helperPath: "/x", spawnHelper: h.spawnHelper });
    const waiting = model.generate({ ...ask, onText: () => undefined });
    h.spawned[0]!.exit();
    await expect(waiting).rejects.toBeInstanceOf(OnDeviceError);
    silent = false;
    expect(await model.generate({ ...ask, onText: () => undefined })).toBe("ok");
    model.dispose();
  });

  it("is unsupported without a helper, and keeps earlier turns in the prompt", async () => {
    expect((await createOnDeviceModel({ helperPath: null }).status()).state).toBe("unsupported");
    expect(promptFrom([{ role: "user", content: "a" }, { role: "assistant", content: "b" }, { role: "user", content: "c" }])).toMatch(/User: a[\s\S]*You: b[\s\S]*Now:\nc$/);
  });
});

function engineWith(generate: (r: OnDeviceRequest) => Promise<string>, messages = 1, state: "ready" | "off" = "ready") {
  const secrets = new Map<string, string>();
  const model: OnDeviceModel = { status: async () => ({ state, contextTokens: 4096 }), generate: vi.fn(generate), dispose: () => undefined };
  const fetch = vi.fn(async () => { throw new Error("nothing may leave the Mac"); });
  const engine = createAiEngine({
    getSettings: () => ({ ai: { enabled: true, writingStyle: "", replyLanguage: "", model: null } }) as never,
    secrets: { get: async (k) => secrets.get(k) ?? null, set: async (k, v) => void secrets.set(k, v), delete: async (k) => void secrets.delete(k) },
    getThreadForAi: async () => ({ subject: "Lease", messages: Array.from({ length: messages }, (_, i) => ({ from: { name: "Priya", address: "p@x.example" }, to: [], date: i, text: "Can you sign on January 12? ".repeat(100) })) }),
    searchForAi: async () => [], cacheGet: () => null, cacheSet: () => undefined, now: () => 1, fetch: fetch as never,
  }, { onDevice: model, loopback: null });
  return { engine, model, secrets, fetch };
}

describe("answering on this Mac", () => {
  it("is off until chosen, uses no network, and can be turned off again", async () => {
    const { engine, secrets, fetch } = engineWith(async () => JSON.stringify({ summary: "Priya asks to sign.", ask: "Can you sign on January 12?", actions: ["Sign on January 12"] }));
    expect(await engine.status()).toMatchObject({ provider: null, connected: false, onDevice: "ready" });
    expect(await engine.useOnDevice(true)).toMatchObject({ provider: "apple", connected: true });
    expect((await engine.runToText({ kind: "summarize", threadId: 1 })).text).toBe("Priya asks to sign.\n\nAction needed:\n- Sign on January 12");
    expect(fetch).not.toHaveBeenCalled();
    expect(await engine.useOnDevice(false)).toMatchObject({ provider: null });
    expect(secrets.has(ON_DEVICE_KEY)).toBe(false);
  });

  it("can't be chosen while Apple Intelligence is off", async () => {
    await expect(engineWith(async () => "", 1, "off").engine.useOnDevice(true)).rejects.toMatchObject({ code: "invalid" });
  });

  it("sends less mail when the thread is too long", async () => {
    const sizes: number[] = [];
    const { engine } = engineWith(async (r) => {
      sizes.push(r.messages[0]!.content.length);
      if (sizes.length < 3) throw new OnDeviceError("long", "too_long");
      return JSON.stringify({ summary: "Short.", ask: "nothing", actions: [] });
    }, 8);
    await engine.useOnDevice(true);
    expect((await engine.runToText({ kind: "summarize", threadId: 1 })).text).toBe("Short.");
    expect(sizes[1]!).toBeLessThan(sizes[0]!);
    expect(sizes[2]!).toBeLessThan(sizes[1]!);
  });

  it("asks for plain text when a structured answer is refused", async () => {
    const { engine } = engineWith(async (r) => {
      if (r.schema) throw new OnDeviceError("no", "refused");
      r.onText("Priya asks to sign.");
      return "Priya asks to sign.";
    });
    await engine.useOnDevice(true);
    expect((await engine.runToText({ kind: "summarize", threadId: 1 })).text).toBe("Priya asks to sign.");
  });
});

describe("leaving the account", () => {
  it.each(["switching to this Mac", "turning +AI off"])("%s stops a request that is still going, and doesn't try it again", async (how) => {
    const { model } = engineWith(async () => "");
    const asked: AbortSignal[] = [];
    const ctx = makeContext({ fetch: (async (url: string, init: RequestInit) => {
      if (!String(url).endsWith("/responses")) return new Response("{}", { status: 404 });
      asked.push(init.signal!);
      return new Promise((_ok, no) => init.signal!.addEventListener("abort", () => no(new Error("aborted"))));
    }) as never });
    await ctx.secrets.set(TOKENS_KEY, JSON.stringify({ provider: "codex", tokens: { accessToken: "t", refreshToken: "r", expiresAt: ctx.now() + 3_600_000, accountId: "a" } }));
    const engine = createAiEngine(ctx, { onDevice: model, loopback: null, retryDelayMs: 0 });
    const running = engine.complete("s", "private mail").catch((e: Error) => e);
    await vi.waitFor(() => expect(asked.length).toBeGreaterThan(0));
    const before = asked.length;
    if (how === "turning +AI off") engine.stopCloud();
    else await engine.useOnDevice(true);
    expect(await running).toBeInstanceOf(Error);
    expect(asked.at(-1)!.aborted).toBe(true);
    expect(asked).toHaveLength(before);
  });
});

describe("+AI turned off", () => {
  it("sends nothing, even when the task had already started", async () => {
    const fetch = vi.fn();
    const ctx = makeContext({ fetch: fetch as never });
    await ctx.secrets.set(TOKENS_KEY, JSON.stringify({ provider: "codex", tokens: { accessToken: "t", refreshToken: "r", expiresAt: ctx.now() + 3_600_000, accountId: "a" } }));
    const settings = ctx.getSettings();
    const engine = createAiEngine({ ...ctx, getSettings: () => ({ ...settings, ai: { ...settings.ai, enabled: false } }) }, { loopback: null });
    await expect(engine.complete("s", "private mail")).rejects.toThrow("turned off");
    expect(fetch.mock.calls.filter(([url]) => String(url).endsWith("/responses"))).toEqual([]);
  });
});

describe("translation on this Mac", () => {
  const upper = async (_s: string, content: string, schema?: unknown) =>
    schema ? JSON.stringify({ translations: content.split("\n").map((l) => l.replace(/^\[\d+\] /, "").toUpperCase()) }) : content.toUpperCase();

  it("keeps line breaks and markers in place", async () => {
    expect(await translateHere(["hallo <1>welt</1><2/>zwei", "drei"], "English", upper)).toBe("[[1]] HALLO <1>WELT</1><2/>ZWEI\n[[2]] DREI");
  });

  it("goes around markers the model drops, and leaves a refused piece as it was", async () => {
    const drops = async (s: string, content: string, schema?: unknown) => {
      if (content.includes("nein")) throw new OnDeviceError("no", "refused");
      return (await upper(s, content, schema)).replace(/<\/?\d+>/g, "");
    };
    expect(await translateHere(["ein <1>wort</1> hier", "nein danke"], "English", drops)).toBe("[[1]] EIN <1>WORT</1> HIER\n[[2]] nein danke");
  });

  it("asks nothing for parts without words", async () => {
    const ask = vi.fn(upper);
    expect(await translateHere(["<1/>", "128,40"], "English", ask)).toBe("[[1]] <1/>\n[[2]] 128,40");
    expect(ask).not.toHaveBeenCalled();
  });
});

describe("structured answers as text", () => {
  it("tidies summaries, drafts, briefs and sorting", () => {
    expect(smallSummary(undefined, "Please pay the bill.").toText({ summary: "Done.", ask: "pay the bill", actions: ["None", "- \"Pay the bill\""] })).toBe("Done.\n\nAction needed:\n- Pay the bill");
    expect(smallReply({ writingStyle: "", replyLanguage: "" } as never, undefined).toText({ body: "Hi Ann,\n\nYes.\n\nBest regards,\n[Your name]" })).not.toContain("[Your name]");
    const brief = smallDigest("now", undefined);
    expect(brief.toText({ needs: [{ id: 2, text: "Ann wants an answer [2]" }], coming: [{ id: 2, text: "Ann again" }], news: [], headline: "One thing." })).toBe("One thing.\n\nNeeds you:\n- Ann wants an answer [2]");
    expect(brief.toText({ needs: [], coming: [], news: [], headline: "x" })).toBe("Nothing needs you right now.");
    const sort = smallSort([{ name: "Dining", splitBy: "city" }, { name: "Activities", splitBy: "" }], "Other", 2);
    expect(JSON.parse(sort.toText({ items: [{ id: 1, category: "Dining", group: "Kyoto" }, { id: 2, category: "Activities", group: "Tokyo" }] }))).toEqual({
      categories: ["Dining", "Activities", "Other"], items: [{ id: 1, category: "Dining", subcategory: "Kyoto" }, { id: 2, category: "Activities", subcategory: null }],
    });
  });
});
