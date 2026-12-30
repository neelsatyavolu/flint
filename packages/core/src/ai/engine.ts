import { randomUUID } from "node:crypto";
import type { Provider } from "@neelsatyavolu/shared-ai-auth";
import { logger } from "../log";
import { FlintError, type AiChunk, type AiAccountProvider, type AiStatus, type AiTask } from "../types";
import { createAuth, type AuthOptions } from "./auth";
import { createModelCatalog } from "./models";
import { OnDeviceError, type AnswerShape, type OnDeviceModel } from "./onDevice";
import type { AiContext } from "./ports";
import type { SmallPlan } from "./small";
import { AiStreamError, streamModel, type ChatMessage } from "./stream";
import { translateHere } from "./translateHere";
import { OutputRejected, parseTask, planTask, type TaskPlan } from "./tasks";

const log = logger("ai");
export const MODEL_SECRET_KEY = "ai:model";
/** Present while the model built into macOS is the one in use. A signed-in account stays signed in next to it. */
export const ON_DEVICE_KEY = "ai:on-device";
const ON_DEVICE_MODEL = { id: "apple", label: "Apple Intelligence" };
const NOT_CONNECTED = "Set up +AI in Settings → +AI";
/** Room left for the instructions and the answer, and a cautious number of characters per token. */
const RESERVED_TOKENS = 1_900;
const CHARS_PER_TOKEN = 3;
/** Text without spaces between words takes about a token a character, so a request that turns out too long is cut and sent again. */
const SHORTER = 0.45;
const SHORTEN_ATTEMPTS = 3;

export type AiEngineOptions = AuthOptions & {
  /** Idle timeout for the model stream; tests shorten it. */
  idleTimeoutMs?: number;
  retryDelayMs?: number;
  /** The model built into macOS, when there is one. */
  onDevice?: OnDeviceModel;
};

type Emit = (chunk: AiChunk extends infer C ? (C extends { runId: string } ? Omit<C, "runId"> : never) : never) => void;

function toFlintError(err: unknown): FlintError {
  if (err instanceof FlintError) return err;
  if (err instanceof OnDeviceError) return new FlintError(err.kind === "unavailable" ? "ai_not_connected" : ["too_long", "refused", "language"].includes(err.kind) ? "invalid" : "internal", err.message);
  if (err instanceof AiStreamError) {
    const code = err.status === 401 || err.status === 403 ? "auth" : err.status === null || err.status === 429 || err.status >= 500 ? "network" : "internal";
    return new FlintError(code, err.message);
  }
  log.error("unexpected AI failure", { error: err instanceof Error ? err.message : String(err) });
  return new FlintError("internal", "Something went wrong with the AI request. Try again.");
}

export function createAiEngine(ctx: AiContext, options: AiEngineOptions = {}) {
  const auth = createAuth(ctx, { ...options, onConnected: () => ctx.secrets.delete(ON_DEVICE_KEY) });
  const local = options.onDevice;
  const models = createModelCatalog({ ...(ctx.fetch ? { fetch: ctx.fetch } : {}), now: ctx.now });
  const runs = new Map<string, AbortController>();
  /** Aborted when the user stops using the account, so mail stops going to it at once. */
  let cloud = new AbortController();
  const leaveCloud = (): void => { cloud.abort(); cloud = new AbortController(); };

  const usesOnDevice = async (): Promise<boolean> => Boolean(local && (await ctx.secrets.get(ON_DEVICE_KEY)));

  async function status(): Promise<AiStatus> {
    const ai = ctx.getSettings().ai;
    const [current, device, onDevice] = await Promise.all([auth.stored(), local?.status(), usesOnDevice()]);
    const shared = { enabled: ai.enabled, onDevice: device?.state ?? "unsupported" as const, signedIn: (current?.provider ?? null) as AiAccountProvider | null };
    if (onDevice) return { ...shared, provider: "apple", connected: device?.state === "ready", model: ON_DEVICE_MODEL.id, models: [ON_DEVICE_MODEL] };
    if (!current) return { ...shared, provider: null, connected: false, model: null, models: [] };
    const list = await models.list(current.provider);
    const chosen = (await ctx.secrets.get(MODEL_SECRET_KEY)) ?? ai.model;
    const model = await models.resolve(current.provider, chosen);
    return { ...shared, provider: current.provider as AiAccountProvider, connected: true, model, models: list };
  }

  async function useOnDevice(on: boolean): Promise<AiStatus> {
    if (!on) await ctx.secrets.delete(ON_DEVICE_KEY);
    else if ((await local?.status())?.state !== "ready") throw new FlintError("invalid", "Apple Intelligence isn't ready on this Mac.");
    else {
      auth.cancelPending();
      await ctx.secrets.set(ON_DEVICE_KEY, "1");
      leaveCloud();
    }
    return status();
  }

  async function setModel(model: string): Promise<AiStatus> {
    if (await usesOnDevice()) return status();
    const current = await auth.stored();
    if (!current) throw new FlintError("ai_not_connected", NOT_CONNECTED);
    const list = await models.list(current.provider);
    if (!list.some((m) => m.id === model)) throw new FlintError("invalid", "That model isn't available on your plan.");
    await ctx.secrets.set(MODEL_SECRET_KEY, model);
    return status();
  }

  async function finishConnect(provider: Provider, pasted: string): Promise<AiStatus> {
    await auth.finishConnect(provider, pasted);
    return status();
  }

  async function disconnect(): Promise<AiStatus> {
    if (await usesOnDevice()) return useOnDevice(false);
    await auth.disconnect();
    leaveCloud();
    await ctx.secrets.delete(MODEL_SECRET_KEY);
    return status();
  }

  /** Streams one pass; on a 401 refreshes the token once and tries again if nothing was sent yet. */
  async function streamPass(
    plan: TaskPlan, messages: ChatMessage[], signal: AbortSignal, onText: (t: string) => void,
  ): Promise<string> {
    // Reading the mail for a task takes a moment, and +AI may have been turned off since.
    if (!ctx.getSettings().ai.enabled) throw new FlintError("ai_not_connected", "+AI is turned off.");
    const allowed = AbortSignal.any([signal, cloud.signal]);
    if (await usesOnDevice()) return onDevicePass(plan, messages, signal, onText);
    let session = await auth.active();
    const model = await models.resolve(session.provider, (await ctx.secrets.get(MODEL_SECRET_KEY)) ?? ctx.getSettings().ai.model);
    let sent = false;
    for (let attempt = 0; ; attempt++) {
      try {
        return await streamModel({
          provider: session.provider,
          tokens: session.tokens,
          model,
          system: plan.system,
          messages,
          effort: plan.effort,
          signal: allowed,
          onText: (t) => { sent = true; onText(t); },
          ...(ctx.fetch ? { fetch: ctx.fetch } : {}),
          ...(options.idleTimeoutMs !== undefined ? { idleTimeoutMs: options.idleTimeoutMs } : {}),
          ...(options.retryDelayMs !== undefined ? { retryDelayMs: options.retryDelayMs } : {}),
        });
      } catch (err) {
        if (attempt === 0 && !sent && err instanceof AiStreamError && err.status === 401) {
          session = await auth.forceRefresh();
          continue;
        }
        throw err;
      }
    }
  }

  /** One answer from the model on this Mac, held to a shape where the task has one. */
  async function onDevicePass(plan: TaskPlan, messages: ChatMessage[], signal: AbortSignal, onText: (t: string) => void): Promise<string> {
    const ask = (system: string, content: ChatMessage[], schema?: AnswerShape) =>
      local!.generate({ system, messages: content, signal, onText: schema ? () => undefined : onText, ...(schema ? { schema } : {}) });
    let text: string;
    if (plan.smallParts) text = await translateHere(plan.smallParts.parts, plan.smallParts.language, (system, content, schema) =>
      local!.generate({ system, messages: [{ role: "user", content }], signal, onText: () => undefined, ...(schema ? { schema } : {}) }));
    else if (plan.small) {
      try {
        text = plan.small.toText(JSON.parse(await ask(plan.small.system ?? plan.system, messages, plan.small.schema)));
      } catch (err) {
        // macOS checks structured answers far more strictly than text and blocks harmless mail, so ask once more for text.
        if (!(err instanceof OnDeviceError) || err.kind !== "refused") throw err;
        return ask(plan.system, messages);
      }
    } else return ask(plan.system, messages);
    onText(text);
    return text;
  }

  /** Plans the task, and on the small on-device window plans it again with less mail while it is still too long. */
  async function withRoom<T>(attempt: (c: AiContext) => Promise<T>): Promise<T> {
    if (!(await usesOnDevice())) return attempt(ctx);
    let maxChars = Math.max(2_000, ((await local!.status()).contextTokens - RESERVED_TOKENS) * CHARS_PER_TOKEN);
    for (let tries = 1; ; tries++) {
      try {
        return await attempt({ ...ctx, maxChars: Math.floor(maxChars) });
      } catch (err) {
        if (!(err instanceof OnDeviceError) || err.kind !== "too_long" || tries >= SHORTEN_ATTEMPTS) throw err;
        maxChars *= SHORTER;
      }
    }
  }

  const execute = (task: AiTask, signal: AbortSignal, emit: Emit, partial: { text: string }): Promise<string> =>
    withRoom((c) => attemptTask(task, c, signal, emit, partial));

  async function attemptTask(task: AiTask, ctx: AiContext, signal: AbortSignal, emit: Emit, partial: { text: string }): Promise<string> {
    if (task.kind === "ask") emit({ type: "status", text: "Searching your mail" });
    const plan = await planTask(task, ctx);
    if (plan.immediate !== undefined) {
      emit({ type: "text", text: plan.immediate });
      return plan.immediate;
    }
    if (plan.cacheKey) {
      const hit = ctx.cacheGet(plan.cacheKey);
      if (hit) {
        emit({ type: "text", text: hit });
        const cachedCitations = plan.citations?.(hit) ?? [];
        if (cachedCitations.length) emit({ type: "citations", threads: cachedCitations });
        return hit;
      }
    }
    if (!(await usesOnDevice())) await auth.active(); // fail fast, and refresh before the first request
    emit({ type: "status", text: "Thinking" });
    const onText = (t: string) => {
      partial.text += t;
      if (plan.streamText) emit({ type: "text", text: t });
    };
    let output = await streamPass(plan, plan.messages, signal, onText);
    if (plan.finalize) {
      try {
        output = plan.finalize(output);
      } catch (err) {
        if (!(err instanceof OutputRejected)) throw err;
        partial.text = "";
        const retry: ChatMessage[] = [...plan.messages, { role: "assistant", content: output }, { role: "user", content: err.feedback }];
        output = await streamPass(plan, retry, signal, onText);
        try {
          output = plan.finalize(output);
        } catch (second) {
          if (!(second instanceof OutputRejected)) throw second;
          throw new FlintError("internal", "Couldn't read the model's answer. Try again.");
        }
      }
      if (!plan.streamText) emit({ type: "text", text: output });
    }
    partial.text = output;
    if (plan.cacheKey && output.trim() && plan.worthKeeping?.(output) !== false) ctx.cacheSet(plan.cacheKey, output, plan.cacheTtlMs ?? 0);
    const cited = plan.citations?.(output) ?? [];
    if (cited.length) emit({ type: "citations", threads: cited });
    return output;
  }

  async function precheckConnected(): Promise<void> {
    if (await usesOnDevice()) {
      if ((await local!.status()).state !== "ready") throw new FlintError("ai_not_connected", "Apple Intelligence isn't ready on this Mac. Check System Settings → Apple Intelligence & Siri.");
      return;
    }
    if (!(await auth.stored())) throw new FlintError("ai_not_connected", NOT_CONNECTED);
  }

  async function precheck(rawTask: AiTask): Promise<AiTask> {
    const task = parseTask(rawTask);
    if (task.kind === "needsReply") return task; // local heuristic, no model call
    await precheckConnected();
    return task;
  }

  async function run(rawTask: AiTask, onChunk: (c: AiChunk) => void): Promise<{ runId: string }> {
    const task = await precheck(rawTask);
    const runId = randomUUID();
    const controller = new AbortController();
    runs.set(runId, controller);
    const send = (c: Parameters<Emit>[0]) => onChunk({ ...c, runId } as AiChunk);
    const partial = { text: "" };
    void (async () => {
      try {
        const text = await execute(task, controller.signal, send, partial);
        send({ type: "done", text });
      } catch (err) {
        if (err instanceof AiStreamError && err.cancelled) {
          if (partial.text && task.kind !== "quickReplies") send({ type: "done", text: partial.text });
          else send({ type: "error", message: "Cancelled." });
        } else {
          send({ type: "error", message: toFlintError(err).message });
        }
      } finally {
        runs.delete(runId);
      }
    })();
    return { runId };
  }

  /** One plain model call outside the task kinds (background classification). Throws ai_not_connected when no provider is signed in. */
  async function complete(system: string, user: string, small?: SmallPlan, signal: AbortSignal = new AbortController().signal): Promise<string> {
    await precheckConnected();
    if (!(await usesOnDevice())) await auth.active();
    const plan: TaskPlan = { system, messages: [{ role: "user", content: user }], effort: "low", streamText: false, ...(small ? { small } : {}) };
    try {
      return await streamPass(plan, plan.messages, signal, () => {});
    } catch (err) {
      throw toFlintError(err);
    }
  }

  function cancel(runId: string): void {
    runs.get(runId)?.abort();
  }

  async function runToText(rawTask: AiTask): Promise<{ text: string }> {
    const task = await precheck(rawTask);
    try {
      const text = await execute(task, new AbortController().signal, () => {}, { text: "" });
      return { text };
    } catch (err) {
      throw toFlintError(err);
    }
  }

  return {
    status,
    /** True while answers come from the model on this Mac, which reads less at a time. */
    usesOnDevice,
    startConnect: (provider: Provider) => auth.startConnect(provider),
    finishConnect,
    cancelConnect: () => auth.cancelPending(),
    disconnect,
    setModel,
    useOnDevice,
    run,
    cancel,
    runToText,
    complete,
    /** Port of the Codex loopback listener while a sign-in is pending (tests, diagnostics). */
    callbackPort: () => auth.listenerPort(),
    /** +AI was turned off: nothing more goes to the account, not even a second try. */
    stopCloud: leaveCloud,
    dispose: () => { for (const c of runs.values()) c.abort(); runs.clear(); auth.dispose(); local?.dispose(); },
  };
}
export type AiEngine = ReturnType<typeof createAiEngine>;
