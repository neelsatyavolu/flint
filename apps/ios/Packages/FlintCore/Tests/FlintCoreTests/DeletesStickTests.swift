import FlintModel
import Foundation
import Testing
@testable import FlintMail
@testable import FlintStore

/// Port of packages/core/src/service/deletesStick.test.ts: what was deleted or moved stays that way, on the real store.
private struct StickRig {
    let store: GRDBStore
    let s: StoreImapSeed
    let fake: FakeMailTransport
    let log: MailEventLog
    let pipeline: OptimisticActions
    let threads: [ThreadID]
    let rows: [MessageRowID]

    static func make() async throws -> StickRig {
        let store = try StoreTestKit.makeStore()
        let s = try await StoreTestKit.seedImap(store)
        let folders = try await store.listFolders(accountId: s.account.id)
        let fake = FakeMailTransport(folders: folders.map { RemoteFolder(path: $0.path, delimiter: "/") })
        try await fake.connect(mailTestConfig)
        var threads: [ThreadID] = []
        var rows: [MessageRowID] = []
        for n in 1...3 {
            let uid = await fake.deliver(mailTestEnvelope("Mail \(n)", messageId: "<m\(n)@x>"), to: s.inbox.path)
            let out = try await store.ingestMessages(s.account.id, s.inbox.id, [
                StoreTestKit.msg(uid) { $0.messageId = "m\(n)@x"; $0.subject = "Mail \(n)"; $0.date = StoreTestKit.t0 + n },
            ], context: IngestContext())
            threads.append(out[0].threadId)
            rows.append(try #require(try await store.message(folderId: s.inbox.id, uid: uid)).id)
        }
        let actions = ServerActions(store: store, accountId: s.account.id, runner: MailDirectRunner(fake))
        let log = MailEventLog()
        let pipeline = OptimisticActions(store: store, emit: { log.add($0) }, undo: UndoRegistry(now: { 0 }), actionsFor: { _ in actions }, now: { StoreTestKit.t0 })
        return StickRig(store: store, s: s, fake: fake, log: log, pipeline: pipeline, threads: threads, rows: rows)
    }

    func trash(_ index: Int, during: (@Sendable () async -> Void)? = nil) async throws -> String {
        let thread = threads[index]
        _ = try await store.ensureFolder(accountId: s.account.id, role: .trash)
        return try await pipeline.run(OptimisticSpec(
            label: "delete", local: { [store] in try await store.moveThreads([thread], to: .trash) },
            server: { actions, locs in await during?(); return await actions.trash(locs) }, op: PendingOpSpec(kind: .trash), inverse: InverseOps.move(store)))
    }

    func archive(_ index: Int, during: (@Sendable () async -> Void)? = nil) async throws -> String {
        let thread = threads[index]
        _ = try await store.ensureFolder(accountId: s.account.id, role: .trash)
        return try await pipeline.run(OptimisticSpec(
            label: "archive", local: { [store] in try await store.moveThreads([thread], to: .archive) },
            server: { actions, locs in await during?(); return await actions.archive(locs) }, op: PendingOpSpec(kind: .archive), inverse: InverseOps.move(store)))
    }

    func offline(_ times: Int = 1) async { for _ in 0..<times { await fake.failNext("select", with: FlintError(.network, "dropped")) } }
    func subjects(_ path: String) async -> [String] { await fake.envelopes(in: path).map(\.subject).sorted() }
}

@Suite("Deletes stick")
struct DeletesStickTests {
    @Test func aDeletedMessagesIdNeverMeansAnotherMessage() async throws {
        let r = try await StickRig.make()
        _ = try await r.store.removeUids(r.s.inbox.id, [try #require(try await r.store.message(id: r.rows[2])).uid])
        _ = try await r.store.ingestMessages(r.s.account.id, r.s.inbox.id, [StoreTestKit.msg(99) { $0.messageId = "new@x"; $0.subject = "New" }], context: IngestContext())
        #expect(try #require(try await r.store.message(folderId: r.s.inbox.id, uid: 99)).id > r.rows[2])
        #expect(try await r.store.message(id: r.rows[2]) == nil)
    }

    @Test func aDeleteStaysInTrashWhenTheInboxIsCheckedBeforeTheMoveIsRecorded() async throws {
        let r = try await StickRig.make()
        let uid = try #require(try await r.store.message(id: r.rows[0])).uid
        let (store, inbox) = (r.store, r.s.inbox.id)
        _ = try await r.trash(0, during: { _ = try? await store.removeVanished(inbox, [uid]) })
        #expect(try await r.store.message(id: r.rows[0]) != nil)
        // Nothing is on its way any more: what the server no longer has goes.
        let other = try #require(try await r.store.message(id: r.rows[1])).uid
        _ = try await r.store.removeVanished(inbox, [other])
        #expect(try await r.store.message(id: r.rows[1]) == nil)
    }

    @Test func theLastMoveMadeOfflineDecides() async throws {
        let r = try await StickRig.make()
        await r.offline()
        _ = try await r.archive(0)
        await r.offline()
        _ = try await r.trash(0)
        #expect(try await r.store.listPendingOps().map(\.spec.kind) == [.trash])
        #expect(await r.pipeline.replayPending() == 1)
        let trash = try #require(try await r.store.folder(accountId: r.s.account.id, role: .trash))
        #expect(await r.subjects(trash.path) == ["Mail 1"])
        #expect(try await r.store.listPendingOps().isEmpty)
    }

    @Test func undoingTheLaterMoveBringsTheEarlierOneBack() async throws {
        let r = try await StickRig.make()
        await r.offline()
        _ = try await r.archive(0)
        await r.offline()
        let token = try await r.trash(0)
        try await r.pipeline.undo(token)
        #expect(try await r.store.listPendingOps().map(\.spec.kind) == [.archive])
        #expect(await r.pipeline.replayPending() == 1)
        #expect(await r.subjects(r.s.archive.path) == ["Mail 1"])
    }

    @Test func aMoveWaitsForTheOneOnItsWay() async throws {
        let r = try await StickRig.make()
        let gate = Gate()
        let first = Task { try await r.archive(0, during: { await gate.wait() }) }
        while try await r.store.listPendingOps().isEmpty { await Task.yield() }
        let second = Task { try await r.trash(0) }
        while try await r.store.listPendingOps().count < 2 { await Task.yield() }
        await gate.open()
        _ = try await first.value
        _ = try await second.value
        let trash = try #require(try await r.store.folder(accountId: r.s.account.id, role: .trash))
        #expect(await r.subjects(trash.path) == ["Mail 1"])
        #expect(await r.subjects(r.s.archive.path).isEmpty)
        #expect(r.log.toasts.isEmpty)
    }

    @Test func forgetsAMessageThatLeftTheStoreAndNeverReusesAnId() async throws {
        let r = try await StickRig.make()
        let a = try await r.store.addPendingOp(accountId: r.s.account.id, PendingOpSpec(kind: .trash), messageIds: [r.rows[0], r.rows[1]], now: 1)
        let uid = try #require(try await r.store.message(id: r.rows[0])).uid
        _ = try await r.store.removeUids(r.s.inbox.id, [uid])
        #expect(try await r.store.pendingOp(a)?.messageIds == [r.rows[1]])
        try await r.store.narrowPendingOp(a, messageIds: [r.rows[0], r.rows[1]])
        #expect(try await r.store.pendingOp(a)?.messageIds == [r.rows[1]])
        try await r.store.removePendingOp(a)
        #expect(try await r.store.addPendingOp(accountId: r.s.account.id, PendingOpSpec(kind: .trash), messageIds: [], now: 1) > a)
    }

    @Test func leavesOtherMailAloneWhenTheFolderWasRenumbered() async throws {
        let r = try await StickRig.make()
        try await r.store.setFolderSyncState(r.s.inbox.id, FolderSyncPatch(uidValidity: .some(1000)))
        await r.fake.setUIDValidity(2000, in: r.s.inbox.path)
        for n in 7...9 { _ = await r.fake.deliver(mailTestEnvelope("Other \(n)", messageId: "<o\(n)@x>"), to: r.s.inbox.path) }
        _ = try await r.trash(0)
        #expect(await r.subjects(r.s.inbox.path) == ["Other 7", "Other 8", "Other 9"])
        #expect(r.log.toasts == ["Couldn't delete. The change was undone."])
    }

    @Test func draftIdsAreNeverUsedTwice() async throws {
        let r = try await StickRig.make()
        let input = NewDraft(accountId: r.s.account.id, from: "me@x.com")
        let first = try await r.store.createDraft(input, now: 1)
        try await r.store.deleteDraft(first.id)
        #expect(try await r.store.createDraft(input, now: 2).id > first.id)
    }
}

private actor Gate {
    private var isOpen = false
    private var waiting: [CheckedContinuation<Void, Never>] = []
    func wait() async { if !isOpen { await withCheckedContinuation { waiting.append($0) } } }
    func open() { isOpen = true; for w in waiting { w.resume() }; waiting = [] }
}
