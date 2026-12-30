import { logger } from "../log";
import type { ActionReport, ServerActions } from "../mail/actions";
import { isUnreachable } from "../mail/runner";
import type { Store } from "../store";
import type { PendingOp, PendingOpSpec } from "../store/pendingOps";
import type { ActionResult, MessageLocation, ThreadSnapshot } from "../store/types";
import { FlintError, type AccountId, type FlintEvent, type MessageRowId, type ThreadId } from "../types";
import { applyPendingOp } from "./pendingOps";
import type { InverseOp, UndoRegistry } from "./undo";

const log = logger("service.actions");

export type ServerOp = (actions: ServerActions, locs: MessageLocation[]) => Promise<ActionReport>;

export type OptimisticSpec = {
  /** Past the "Couldn't ..." in the failure toast, e.g. "archive". */
  label: string;
  /** Applies the change to the store and returns what the server has to do. */
  local: () => ActionResult;
  /** Server follow-up. Omit for local-only actions such as snooze and mute. */
  server?: ServerOp;
  /** What `server` does, in a form that survives a restart. When set, the operation is recorded before it runs (see replayPending). */
  op?: PendingOpSpec;
  /** Server operation that undoes the change after the store was restored. */
  inverse?: InverseOp;
};

export type OptimisticDeps = {
  store: Store;
  emit: (event: FlintEvent) => void;
  undo: UndoRegistry;
  actionsFor: (accountId: AccountId) => ServerActions;
  /** Name of the agent behind the current call, or undefined for the UI. */
  caller: () => string | undefined;
  now?: () => number;
};

/** Refused replays tolerated before a recorded operation is dropped (the mail then shows where the server has it) and the age after which it is dropped. */
const REPLAY_ATTEMPTS = 3;
const REPLAY_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export type Optimistic = {
  /** Re-runs server operations that were recorded but never finished: the app was closed mid-action, or the server was out of reach. */
  replayPending(accountId?: AccountId): Promise<number>;
  run(spec: OptimisticSpec): Promise<{ undoToken: string }>;
  undo(token: string): Promise<void>;
  changed(accountThreads: Map<AccountId, ThreadId[]>): void;
  accountsOf(threadIds: ThreadId[]): Map<AccountId, ThreadId[]>;
};

const toast = (message: string, undoToken?: string): FlintEvent =>
  ({ type: "toast", level: "error", message, ...(undoToken ? { undoToken } : {}) });

/** Thread ids grouped by the account they belong to. */
function groupThreads(store: Store, threadIds: ThreadId[]): Map<AccountId, ThreadId[]> {
  const out = new Map<AccountId, Set<ThreadId>>();
  for (const loc of store.getThreadLocations(threadIds)) out.set(loc.accountId, (out.get(loc.accountId) ?? new Set()).add(loc.threadId));
  return new Map([...out].map(([account, ids]) => [account, [...ids]]));
}

function groupLocations(locs: MessageLocation[]): Map<AccountId, MessageLocation[]> {
  const out = new Map<AccountId, MessageLocation[]>();
  for (const l of locs) out.set(l.accountId, [...(out.get(l.accountId) ?? []), l]);
  return out;
}

type Outcome = {
  /** Messages the server said no to. */
  refused: Set<MessageRowId>;
  /** Messages whose operation never got an answer because the server could not be reached. */
  unreached: Set<MessageRowId>;
};

/** Runs an operation on every account involved. A whole account fails when its runner cannot be built or throws. */
async function runOnServer(d: OptimisticDeps, locs: MessageLocation[], op: (a: ServerActions, l: MessageLocation[]) => Promise<ActionReport>): Promise<Outcome> {
  const refused = new Set<MessageRowId>();
  const unreached = new Set<MessageRowId>();
  for (const [accountId, group] of groupLocations(locs)) {
    try {
      const report = await op(d.actionsFor(accountId), group);
      if (!report.ok) {
        log.warn("server action failed", { accountId, failed: report.failedMessageIds.length, reason: report.errors[0]?.message });
        const waiting = unreachedIn(report);
        for (const id of report.failedMessageIds) (waiting.has(id) ? unreached : refused).add(id);
      }
    } catch (error) {
      log.warn("server action threw", { accountId, reason: (error as Error).message });
      for (const l of group) (isUnreachable(error) ? unreached : refused).add(l.messageRowId);
    }
  }
  return { refused, unreached };
}

const unreachedIn = (report: ActionReport): Set<MessageRowId> => new Set(report.errors.filter((e) => e.unreachable).map((e) => e.messageRowId));

/** Only the threads that hold a failed message, so threads that did reach the server keep their new state. */
function failedPart(snapshot: ThreadSnapshot, failed: ReadonlySet<MessageRowId>): ThreadSnapshot {
  return { ...snapshot, threads: snapshot.threads.filter((t) => t.messages.some((m) => failed.has(m.id))) };
}

/**
 * The optimistic action pipeline: local store change, mail_changed, server operation. When the server can't be reached the
 * change stays and the operation waits for the next connection (see replayPending). When the server refuses, the affected
 * threads are restored and a toast explains. Agent callers get a thrown FlintError instead of a toast.
 */
export function createOptimistic(d: OptimisticDeps): Optimistic {
  const changed = (byAccount: Map<AccountId, ThreadId[]>): void => {
    for (const [accountId, threadIds] of byAccount) d.emit({ type: "mail_changed", accountId, threadIds });
  };
  const accountsOf = (threadIds: ThreadId[]) => groupThreads(d.store, threadIds);

  const fail = (message: string): void => {
    if (d.caller()) throw new FlintError("network", message);
    d.emit(toast(message));
  };

  /** Recorded operations being sent right now, with the moment each is over. */
  const running = new Map<number, Promise<void>>();
  /** Waiting operations that a newer one replaced, by the newer one's id, so undoing it brings them back. */
  const replaced = new Map<number, ReturnType<Store["supersede"]>>();

  /** Marks an operation as being sent. Call the result once its row says what is left of it. */
  function begin(id: number): () => void {
    let over = (): void => undefined;
    running.set(id, new Promise((resolve) => { over = resolve; }));
    return () => { running.delete(id); over(); };
  }

  /** Lets earlier operations on the same messages finish, then takes the place of the ones that still wait and say otherwise. */
  async function takeTurn(id: number, group: MessageLocation[]): Promise<MessageLocation[]> {
    const ids = new Set(group.map((l) => l.messageRowId));
    const earlier = d.store.listPendingOps().filter((p) => p.id < id && running.has(p.id) && p.messageIds.some((m) => ids.has(m)));
    if (earlier.length) await Promise.all(earlier.map((p) => running.get(p.id)));
    const own = d.store.getPendingOp(id);
    const gone = own ? d.store.supersede(own) : [];
    if (gone.length) replaced.set(id, gone);
    // An operation that just finished may have moved the messages.
    return earlier.length ? d.store.getMessageLocations([...ids]) : group;
  }

  /** The server operation wrapped so it is on disk until the server has answered. A crash or a lost connection leaves the row behind for replayPending. */
  function durable(spec: OptimisticSpec, ids: number[]): ServerOp {
    const server = spec.server!;
    const { op } = spec;
    if (!op) return server;
    return async (actions, group) => {
      const accountId = group[0]?.accountId;
      if (!accountId) return server(actions, group);
      const id = d.store.addPendingOp(accountId, op, group.map((l) => l.messageRowId), (d.now ?? Date.now)());
      ids.push(id);
      const over = begin(id);
      let left: MessageRowId[] = [];
      try {
        const report = await server(actions, await takeTurn(id, group));
        left = [...unreachedIn(report)];
        return report;
      } catch (error) {
        if (isUnreachable(error)) left = group.map((l) => l.messageRowId);
        throw error;
      } finally {
        if (left.length === 0) { d.store.removePendingOp(id); replaced.delete(id); }
        else d.store.narrowPendingOp(id, left);
        over();
      }
    };
  }

  /** The operation will not be sent any more: show its messages where the server has them. */
  function drop(p: PendingOp): void {
    d.store.removePendingOp(p.id);
    replaced.delete(p.id);
    const threads = d.store.settle(p.kind, p.messageIds);
    changed(accountsOf(threads));
  }

  /** Returns false when the server could not be reached. */
  async function replayOne(p: PendingOp): Promise<boolean> {
    const locs = d.store.getMessageLocations(p.messageIds);
    if (locs.length === 0) { d.store.removePendingOp(p.id); return true; }
    const over = begin(p.id);
    try {
      const { refused, unreached } = await runOnServer(d, locs, (actions, group) => applyPendingOp(actions, p, group));
      if (refused.size + unreached.size === 0) { d.store.removePendingOp(p.id); replaced.delete(p.id); return true; }
      d.store.narrowPendingOp(p.id, [...refused, ...unreached]);
      if (unreached.size > 0) return false;
      if (d.store.bumpPendingOp(p.id, "server refused the replayed operation") >= REPLAY_ATTEMPTS) drop({ ...p, messageIds: [...refused] });
      return true;
    } finally {
      over();
    }
  }

  async function replayPending(accountId?: AccountId): Promise<number> {
    const now = (d.now ?? Date.now)();
    const offline = new Set<AccountId>();
    let ran = 0;
    for (const { id } of d.store.listPendingOps(accountId)) {
      // Read again: it may have been undone or replaced while the one before it was sent.
      const p = running.has(id) ? null : d.store.getPendingOp(id);
      if (!p || offline.has(p.accountId)) continue;
      if (now - p.createdAt > REPLAY_MAX_AGE_MS) { drop(p); continue; }
      try {
        if (!(await replayOne(p))) offline.add(p.accountId);
        ran += 1;
      } catch (error) {
        log.warn("could not replay a pending operation", { id: p.id, kind: p.kind, reason: (error as Error).message });
      }
    }
    return ran;
  }

  async function run(spec: OptimisticSpec): Promise<{ undoToken: string }> {
    const result = spec.local();
    const threadIds = result.snapshot.threads.map((t) => t.id);
    const pendingOps: number[] = [];
    const token = d.undo.register({
      label: spec.label, pendingOps,
      snapshot: result.snapshot,
      affected: result.locations.map((l) => l.messageRowId),
      ...(spec.inverse ? { inverse: spec.inverse } : {}),
    });
    changed(accountsOf(threadIds));
    if (!spec.server || result.locations.length === 0) return { undoToken: token };

    const { refused, unreached } = await runOnServer(d, result.locations, durable(spec, pendingOps));
    const failed = spec.op ? refused : new Set([...refused, ...unreached]);
    if (failed.size === 0) return { undoToken: token };

    const restored = d.store.restoreSnapshot(failedPart(result.snapshot, failed));
    changed(accountsOf(restored));
    d.undo.discard(token);
    fail(`Couldn't ${spec.label}. The change was undone.`);
    return { undoToken: token };
  }

  /** Forgets the operations that are still waiting for the server and returns their messages: there is nothing to undo there. */
  function cancelWaiting(ids: number[]): Set<MessageRowId> {
    const messages = new Set<MessageRowId>();
    for (const id of ids) {
      const p = d.store.getPendingOp(id);
      if (!p) continue;
      d.store.removePendingOp(id);
      for (const m of p.messageIds) messages.add(m);
      // What it had replaced is wanted again, for the messages it never reached.
      for (const old of replaced.get(id) ?? []) {
        const again = old.messageIds.filter((m) => p.messageIds.includes(m));
        if (again.length) d.store.addPendingOp(p.accountId, old.op, again, p.createdAt);
      }
      replaced.delete(id);
    }
    return messages;
  }

  async function undo(token: string): Promise<void> {
    const entry = d.undo.take(token);
    const ops = entry.pendingOps ?? [];
    changed(accountsOf(d.store.restoreSnapshot(entry.snapshot)));
    const sending = ops.flatMap((id) => running.get(id) ?? []);
    if (sending.length) {
      // What is on its way can't be called back. Once it is over it is clear which messages have to be moved back.
      await Promise.all(sending);
      changed(accountsOf(d.store.restoreSnapshot(entry.snapshot)));
    }
    const neverSent = cancelWaiting(ops);
    if (!entry.inverse) return;
    const inverse = entry.inverse;
    const locs = d.store.getMessageLocations(entry.affected.filter((id) => !neverSent.has(id)));
    const { refused, unreached } = await runOnServer(d, locs, (actions, group) => inverse(actions, group, entry.snapshot));
    if (refused.size + unreached.size > 0) fail(`Couldn't undo ${entry.label} on the server. It will correct itself on the next sync.`);
  }

  return { run, undo, changed, accountsOf, replayPending };
}
