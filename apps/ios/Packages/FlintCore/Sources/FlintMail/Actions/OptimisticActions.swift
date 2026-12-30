// The optimistic action pipeline: local store change, "mail changed", server operation. When the server can't be reached (the
// phone was offline, or the connection died in the background) the change stays and the operation waits in `pending_ops` for
// the next sync. When the server refuses, the affected threads are restored and a toast explains.
// Port of packages/core/src/service/optimistic.ts and pendingOps.ts.

import FlintModel
import FlintStore
import Foundation

public struct OptimisticSpec: Sendable {
    /// Past the "Couldn't ..." in the failure toast, for example "archive".
    public var label: String
    /// Applies the change to the store and returns what the server has to do.
    public var local: @Sendable () async throws -> ActionResult
    /// Server follow-up. Omit for local-only actions such as snooze and mute.
    public var server: ServerOp?
    /// What `server` does, in a form that survives a restart. When set, the operation is recorded before it runs.
    public var op: PendingOpSpec?
    /// Server operation that undoes the change after the store was restored.
    public var inverse: InverseOp?

    public init(label: String, local: @escaping @Sendable () async throws -> ActionResult, server: ServerOp? = nil, op: PendingOpSpec? = nil, inverse: InverseOp? = nil) {
        self.label = label
        self.local = local
        self.server = server
        self.op = op
        self.inverse = inverse
    }
}

public enum PendingOpReplay {
    /// Refused replays tolerated before a recorded operation is dropped (the mail then shows where the server has it).
    public static let maxAttempts = 3
    /// Age after which a recorded operation is dropped without a retry.
    public static let maxAgeMs = 7 * 24 * 60 * 60 * 1000

    /// Runs a recorded operation against the server.
    public static func apply(_ actions: ServerActions, _ spec: PendingOpSpec, _ locs: [MessageLocation]) async -> ActionReport {
        switch spec.kind {
        case .seen: return await actions.setSeen(locs, spec.arg == .flag(true))
        case .flagged: return await actions.setFlagged(locs, spec.arg == .flag(true))
        case .archive: return await actions.archive(locs)
        case .trash: return await actions.trash(locs)
        case .spam: return await actions.spam(locs)
        case .unspam: return await actions.unspam(locs)
        case .moveInbox: return await actions.moveToInbox(locs)
        case .moveFolder:
            guard case .folder(let id) = spec.arg else { return ActionReport(errors: locs.map { ActionError(op: "moveToFolder", messageRowId: $0.messageRowId, folderPath: $0.folderPath, uid: $0.uid, message: "The recorded move has no folder.") }) }
            return await actions.moveToFolder(locs, id)
        }
    }
}

public actor OptimisticActions {
    public typealias ActionsProvider = @Sendable (AccountID) -> ServerActions?

    private let store: any MailEngineStore
    private let emit: @Sendable (FlintEvent) -> Void
    private let undoRegistry: UndoRegistry
    private let actionsFor: ActionsProvider
    private let retrySoon: @Sendable (AccountID) -> Void
    private let now: @Sendable () -> EpochMs
    /// Recorded operations being sent right now, and who waits for one of them to be over.
    private var running = Set<Int>()
    private var waiting: [CheckedContinuation<Void, Never>] = []
    /// Waiting operations that a newer one replaced, by the newer one's id, so undoing it brings them back.
    private var replaced: [Int: [SupersededOp]] = [:]
    /// Recorded operations by undo token, so undo can cancel the ones that never reached the server.
    private var recorded: [String: [Int]] = [:]

    public init(
        store: any MailEngineStore, emit: @escaping @Sendable (FlintEvent) -> Void, undo: UndoRegistry = UndoRegistry(),
        actionsFor: @escaping ActionsProvider, retrySoon: @escaping @Sendable (AccountID) -> Void = { _ in }, now: @escaping @Sendable () -> EpochMs = { Int(Date().timeIntervalSince1970 * 1000) }
    ) {
        self.store = store
        self.emit = emit
        self.undoRegistry = undo
        self.actionsFor = actionsFor
        self.retrySoon = retrySoon
        self.now = now
    }

    // MARK: Running actions

    /// Applies `spec` and returns the undo token (valid for 30 seconds).
    public func run(_ spec: OptimisticSpec) async throws -> String {
        let result = try await spec.local()
        let threadIds = result.snapshot.threads.map(\.id)
        let token = await undoRegistry.register(UndoEntry(
            label: spec.label, snapshot: result.snapshot, affected: result.locations.map(\.messageRowId), inverse: spec.inverse))
        changed(await accountsOf(threadIds))
        guard let server = spec.server, !result.locations.isEmpty else { return token }

        let outcome = await runOnServer(result.locations, durable(spec, server, token: token))
        let failed = spec.op == nil ? outcome.refused.union(outcome.unreached) : outcome.refused
        if spec.op != nil, !outcome.unreached.isEmpty {
            for accountId in Set(result.locations.filter { outcome.unreached.contains($0.messageRowId) }.map(\.accountId)) { retrySoon(accountId) }
        }
        guard !failed.isEmpty else { return token }
        let restored = try await store.restoreSnapshot(Self.failedPart(result.snapshot, failed))
        changed(await accountsOf(restored))
        await undoRegistry.discard(token)
        emit(.toast(.error, message: "Couldn't \(spec.label). The change was undone.", undoToken: nil))
        return token
    }

    /// Restores the store from the token's snapshot, then runs the inverse on the server.
    public func undo(_ token: String) async throws {
        let entry = try await undoRegistry.take(token)
        let ops = recorded.removeValue(forKey: token) ?? []
        changed(await accountsOf(try await store.restoreSnapshot(entry.snapshot)))
        if ops.contains(where: running.contains) {
            // What is on its way can't be called back. Once it is over it is clear which messages have to be moved back.
            await settled(ops)
            changed(await accountsOf(try await store.restoreSnapshot(entry.snapshot)))
        }
        let neverSent = await cancelWaiting(ops)
        guard let inverse = entry.inverse else { return }
        let locs = try await store.messageLocations(entry.affected.filter { !neverSent.contains($0) })
        let outcome = await runOnServer(locs) { actions, group in await inverse(actions, group, entry.snapshot) }
        if !outcome.refused.isEmpty || !outcome.unreached.isEmpty {
            emit(.toast(.error, message: "Couldn't undo \(entry.label) on the server. It will correct itself on the next sync.", undoToken: nil))
        }
    }

    /// Forgets the operations still waiting for the server and returns their messages: there is nothing to undo there.
    private func cancelWaiting(_ ids: [Int]) async -> Set<MessageRowID> {
        var messages = Set<MessageRowID>()
        for id in ids {
            guard let op = try? await store.pendingOp(id) else { continue }
            try? await store.removePendingOp(id)
            messages.formUnion(op.messageIds)
            // What it had replaced is wanted again, for the messages it never reached.
            for old in replaced.removeValue(forKey: id) ?? [] {
                let again = old.messageIds.filter(op.messageIds.contains)
                if !again.isEmpty { _ = try? await store.addPendingOp(accountId: op.accountId, old.spec, messageIds: again, now: op.createdAt) }
            }
        }
        return messages
    }

    /// Re-runs server operations that were recorded but never finished: the app was killed mid-action, or the server was out
    /// of reach. Returns how many were attempted.
    public func replayPending(accountId: AccountID? = nil) async -> Int {
        let current = now()
        var ran = 0
        var offline = Set<AccountID>()
        guard let ops = try? await store.listPendingOps() else { return 0 }
        for listed in ops where accountId == nil || listed.accountId == accountId {
            if running.contains(listed.id) || offline.contains(listed.accountId) { continue }
            // Read again: it may have been undone or replaced while the one before it was sent.
            guard let op = try? await store.pendingOp(listed.id), !running.contains(op.id) else { continue }
            if current - op.createdAt > PendingOpReplay.maxAgeMs { await drop(op, op.messageIds); continue }
            if !(await replayOne(op)) { offline.insert(op.accountId) }
            ran += 1
        }
        return ran
    }

    public func accountsOf(_ threadIds: [ThreadID]) async -> [(accountId: AccountID, threadIds: [ThreadID])] {
        guard let locs = try? await store.threadLocations(threadIds) else { return [] }
        var order: [AccountID] = []
        var grouped: [AccountID: [ThreadID]] = [:]
        for loc in locs {
            if grouped[loc.accountId] == nil { order.append(loc.accountId) }
            if !(grouped[loc.accountId]?.contains(loc.threadId) ?? false) { grouped[loc.accountId, default: []].append(loc.threadId) }
        }
        return order.map { ($0, grouped[$0] ?? []) }
    }

    // MARK: Internals

    private func changed(_ byAccount: [(accountId: AccountID, threadIds: [ThreadID])]) {
        for entry in byAccount { emit(.mailChanged(accountId: entry.accountId, threadIds: entry.threadIds)) }
    }

    /// The server operation wrapped so it is on disk until the server has answered. A crash or a lost connection leaves the
    /// row behind for `replayPending`.
    private func durable(_ spec: OptimisticSpec, _ server: @escaping ServerOp, token: String) -> ServerOp {
        guard let op = spec.op else { return server }
        return { [self] actions, group in
            guard let accountId = group.first?.accountId, let id = await begin(op, accountId, group.map(\.messageRowId), token) else { return await server(actions, group) }
            let report = await server(actions, await takeTurn(id, group))
            await finish(id, left: report.unreached)
            return report
        }
    }

    private func begin(_ op: PendingOpSpec, _ accountId: AccountID, _ messageIds: [MessageRowID], _ token: String) async -> Int? {
        guard let id = try? await store.addPendingOp(accountId: accountId, op, messageIds: messageIds, now: now()) else { return nil }
        running.insert(id)
        recorded[token, default: []].append(id)
        return id
    }

    private func finish(_ id: Int, left: Set<MessageRowID>) async {
        if left.isEmpty { await forget(id) } else { try? await store.narrowPendingOp(id, messageIds: left.sorted()) }
        over(id)
        // Only operations still waiting are worth remembering for undo.
        if left.isEmpty { for (token, ids) in recorded where ids.contains(id) { recorded[token] = ids.count == 1 ? nil : ids.filter { $0 != id } } }
    }

    private func forget(_ id: Int) async {
        replaced[id] = nil
        try? await store.removePendingOp(id)
    }

    /// The operation is no longer being sent, and its row says what is left of it.
    private func over(_ id: Int) {
        running.remove(id)
        let resumed = waiting
        waiting = []
        for continuation in resumed { continuation.resume() }
    }

    /// Returns once none of these operations is being sent.
    private func settled(_ ids: [Int]) async {
        while ids.contains(where: running.contains) { await withCheckedContinuation { waiting.append($0) } }
    }

    /// Lets earlier operations on the same messages finish, then takes the place of the ones that still wait and say otherwise.
    private func takeTurn(_ id: Int, _ group: [MessageLocation]) async -> [MessageLocation] {
        let ids = Set(group.map(\.messageRowId))
        let earlier = ((try? await store.listPendingOps()) ?? []).filter { $0.id < id && running.contains($0.id) && !ids.isDisjoint(with: $0.messageIds) }.map(\.id)
        await settled(earlier)
        if let own = try? await store.pendingOp(id), let gone = try? await store.supersede(own), !gone.isEmpty { replaced[id] = gone }
        // An operation that just finished may have moved the messages.
        return earlier.isEmpty ? group : (try? await store.messageLocations(ids.sorted())) ?? group
    }

    /// The operation will not be sent any more: show its messages the way the server has them.
    private func drop(_ op: PendingOp, _ messageIds: [MessageRowID]) async {
        await forget(op.id)
        let threads = (try? await store.settle(op.spec.kind, messageIds)) ?? []
        changed(await accountsOf(threads))
    }

    /// Returns false when the server could not be reached.
    private func replayOne(_ op: PendingOp) async -> Bool {
        guard let locs = try? await store.messageLocations(op.messageIds) else { return true }
        if locs.isEmpty { try? await store.removePendingOp(op.id); return true }
        guard running.insert(op.id).inserted else { return true }
        defer { over(op.id) }
        let outcome = await runOnServer(locs) { actions, group in await PendingOpReplay.apply(actions, op.spec, group) }
        if outcome.refused.isEmpty && outcome.unreached.isEmpty { await forget(op.id); return true }
        try? await store.narrowPendingOp(op.id, messageIds: outcome.refused.union(outcome.unreached).sorted())
        if !outcome.unreached.isEmpty { return false }
        let attempts = (try? await store.bumpPendingOp(op.id, error: "server refused the replayed operation")) ?? PendingOpReplay.maxAttempts
        if attempts >= PendingOpReplay.maxAttempts { await drop(op, outcome.refused.sorted()) }
        return true
    }

    private struct Outcome {
        /// Messages the server said no to.
        var refused = Set<MessageRowID>()
        /// Messages whose operation never got an answer because the server could not be reached.
        var unreached = Set<MessageRowID>()
    }

    /// Runs an operation on every account involved. A whole account is refused when it has no session.
    private func runOnServer(_ locs: [MessageLocation], _ op: ServerOp) async -> Outcome {
        var outcome = Outcome()
        var order: [AccountID] = []
        var byAccount: [AccountID: [MessageLocation]] = [:]
        for loc in locs {
            if byAccount[loc.accountId] == nil { order.append(loc.accountId) }
            byAccount[loc.accountId, default: []].append(loc)
        }
        for accountId in order {
            let group = byAccount[accountId] ?? []
            guard let actions = actionsFor(accountId) else { outcome.refused.formUnion(group.map(\.messageRowId)); continue }
            let report = await op(actions, group)
            if report.ok { continue }
            let unreached = report.unreached
            outcome.unreached.formUnion(unreached)
            outcome.refused.formUnion(report.failedMessageIds.filter { !unreached.contains($0) })
        }
        return outcome
    }

    /// Only the threads that hold a failed message, so threads that did reach the server keep their new state.
    private static func failedPart(_ snapshot: ThreadSnapshot, _ failed: Set<MessageRowID>) -> ThreadSnapshot {
        ThreadSnapshot(version: snapshot.version, threads: snapshot.threads.filter { thread in thread.messages.contains { failed.contains($0.id) } })
    }
}
