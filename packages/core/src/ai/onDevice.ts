import { spawn, type ChildProcess } from "node:child_process";
import { logger } from "../log";
import { AiStreamError, type ChatMessage } from "./stream";

// The model built into macOS (Apple Intelligence), reached through a small helper (apps/ai-helper). Nothing leaves the Mac,
// nothing is downloaded by Penfold, and the helper runs only while there is something to answer.

const log = logger("ai-on-device");

/** What the model can do right now. "off": Apple Intelligence is turned off in System Settings. */
export type OnDeviceState = "ready" | "off" | "downloading" | "unsupported";
export type OnDeviceStatus = { state: OnDeviceState; contextTokens: number };

/** The shape of a structured answer. Properties are a list because their order guides the model. */
export type AnswerShape =
  | { type: "string"; oneOf?: string[] }
  | { type: "integer" }
  | { type: "array"; items: AnswerShape; min?: number; max?: number }
  | { type: "object"; properties: { name: string; shape: AnswerShape; optional?: boolean }[] };

export type OnDeviceRequest = {
  system: string;
  messages: ChatMessage[];
  schema?: AnswerShape;
  signal?: AbortSignal;
  onText: (text: string) => void;
};

export type OnDeviceModel = {
  status(): Promise<OnDeviceStatus>;
  /** Resolves with the full text (JSON when a schema is given). Throws OnDeviceError. */
  generate(request: OnDeviceRequest): Promise<string>;
  dispose(): void;
};

/** `kind`: "too_long" can be retried with less mail, "refused" and "language" are about this mail only. */
export class OnDeviceError extends AiStreamError {
  constructor(message: string, readonly kind: string) {
    super(message, null, kind === "cancelled");
    this.name = "OnDeviceError";
  }
}

const MESSAGES: Record<string, string> = {
  unavailable: "Apple Intelligence isn't available right now. Check System Settings → Apple Intelligence & Siri.",
  too_long: "That's too long for the model on this Mac.",
  refused: "The model on this Mac declined to answer that.",
  language: "The model on this Mac doesn't know this language.",
  busy: "The model on this Mac is busy. Try again in a moment.",
  cancelled: "Cancelled.",
};
const FAILED = "The model on this Mac couldn't answer. Try again.";
const UNSUPPORTED: OnDeviceStatus = { state: "unsupported", contextTokens: 0 };

const IDLE_EXIT_MS = 60_000;
const SILENCE_MS = 60_000;
const STATUS_TTL_MS = 30_000;

/** Earlier turns become part of the prompt: the helper starts every answer fresh. */
export function promptFrom(messages: ChatMessage[]): string {
  const last = messages.at(-1)?.content ?? "";
  const earlier = messages.slice(0, -1).map((m) => `${m.role === "user" ? "User" : "You"}: ${m.content}`);
  return earlier.length ? `Earlier in this conversation:\n${earlier.join("\n\n")}\n\nNow:\n${last}` : last;
}

type Reply = { id: string; delta?: string; done?: boolean; text?: string; error?: string; message?: string; state?: OnDeviceState; contextTokens?: number };
type Waiting = { onDelta: (t: string) => void; resolve: (r: Reply) => void; reject: (e: OnDeviceError) => void; timer: ReturnType<typeof setTimeout> };

export type OnDeviceOptions = { helperPath: string | null; idleExitMs?: number; silenceMs?: number; spawnHelper?: (path: string) => ChildProcess };

export function createOnDeviceModel(options: OnDeviceOptions): OnDeviceModel {
  const { helperPath, idleExitMs = IDLE_EXIT_MS, silenceMs = SILENCE_MS } = options;
  let child: ChildProcess | null = null;
  let idle: ReturnType<typeof setTimeout> | null = null;
  let nextId = 1;
  let known: { status: OnDeviceStatus; at: number } | null = null;
  const waiting = new Map<string, Waiting>();

  function settle(id: string): Waiting | undefined {
    const w = waiting.get(id);
    if (!w) return undefined;
    clearTimeout(w.timer);
    waiting.delete(id);
    if (waiting.size === 0) {
      idle = setTimeout(stop, idleExitMs);
      idle.unref?.();
    }
    return w;
  }

  function stop(): void {
    if (idle) clearTimeout(idle);
    idle = null;
    const c = child;
    child = null;
    c?.stdin?.end();
    c?.kill();
  }

  function receive(line: string): void {
    let reply: Reply;
    try { reply = JSON.parse(line) as Reply; } catch { return; }
    const w = waiting.get(reply.id);
    if (!w) return;
    if (reply.delta !== undefined) {
      w.timer.refresh();
      w.onDelta(reply.delta);
    } else if (reply.error) {
      if (reply.error === "failed") log.warn("the on-device model failed", { reason: reply.message });
      if (reply.error === "unavailable") known = null;
      settle(reply.id)?.reject(new OnDeviceError(MESSAGES[reply.error] ?? FAILED, reply.error));
    } else if (reply.done) settle(reply.id)?.resolve(reply);
  }

  function start(): ChildProcess {
    if (idle) clearTimeout(idle);
    idle = null;
    if (child) return child;
    const c = (options.spawnHelper ?? ((path) => spawn(path, [], { stdio: ["pipe", "pipe", "ignore"] })))(helperPath!);
    child = c;
    let buffer = "";
    c.stdout?.setEncoding("utf8");
    c.stdout?.on("data", (chunk: string) => {
      const lines = (buffer + chunk).split("\n");
      buffer = lines.pop() ?? "";
      lines.forEach(receive);
    });
    c.stdin?.on("error", () => undefined); // the exit below answers for it
    const gone = (): void => {
      if (child !== c) return;
      child = null;
      for (const id of [...waiting.keys()]) settle(id)?.reject(new OnDeviceError(FAILED, "failed"));
    };
    c.on("error", gone);
    c.on("exit", gone);
    return c;
  }

  function send(op: "status" | "generate", fields: object, onDelta: (t: string) => void, signal?: AbortSignal): Promise<Reply> {
    if (!helperPath) return Promise.reject(new OnDeviceError(MESSAGES.unavailable!, "unavailable"));
    if (signal?.aborted) return Promise.reject(new OnDeviceError(MESSAGES.cancelled!, "cancelled"));
    const id = String(nextId++);
    const c = start();
    const cancel = (): void => {
      c.stdin?.write(`${JSON.stringify({ id, op: "cancel" })}\n`);
      settle(id)?.reject(new OnDeviceError(MESSAGES.cancelled!, "cancelled"));
    };
    return new Promise<Reply>((resolve, reject) => {
      const timer = setTimeout(() => {
        settle(id)?.reject(new OnDeviceError(FAILED, "failed"));
        stop(); // it hangs: the next request gets a fresh one
      }, silenceMs);
      waiting.set(id, { onDelta, resolve, reject, timer });
      signal?.addEventListener("abort", cancel, { once: true });
      c.stdin?.write(`${JSON.stringify({ id, op, ...fields })}\n`);
    }).finally(() => signal?.removeEventListener("abort", cancel));
  }

  return {
    async status() {
      if (!helperPath) return UNSUPPORTED;
      if (known && Date.now() - known.at < STATUS_TTL_MS) return known.status;
      const status = await send("status", {}, () => undefined)
        .then((r): OnDeviceStatus => ({ state: r.state ?? "unsupported", contextTokens: r.contextTokens ?? 4096 }), () => UNSUPPORTED);
      known = { status, at: Date.now() };
      return status;
    },
    async generate({ system, messages, schema, signal, onText }) {
      const reply = await send("generate", { system, prompt: promptFrom(messages), ...(schema ? { schema } : {}) }, onText, signal);
      return reply.text ?? "";
    },
    dispose: stop,
  };
}
