// Deletes the server copies of drafts so that they stay deleted: the delete is on disk until the server has done it, and the
// Drafts view leaves the copy out meanwhile. Port of packages/core/src/service/draftDeletes.ts.

import FlintModel
import FlintStore
import Foundation

public actor DraftDeletes {
    /// Refusals tolerated before a delete is given up and the draft shows again.
    static let attempts = 3

    private let store: any MailEngineStore
    private let runner: @Sendable (AccountID) -> (any TransportRunner)?
    private let emit: @Sendable (FlintEvent) -> Void
    private let retrySoon: @Sendable (AccountID) -> Void
    private let now: @Sendable () -> EpochMs
    private var running = Set<Int>()

    public init(
        store: any MailEngineStore, runner: @escaping @Sendable (AccountID) -> (any TransportRunner)?, emit: @escaping @Sendable (FlintEvent) -> Void,
        retrySoon: @escaping @Sendable (AccountID) -> Void = { _ in }, now: @escaping @Sendable () -> EpochMs = { Int(Date().timeIntervalSince1970 * 1000) }
    ) {
        self.store = store
        self.runner = runner
        self.emit = emit
        self.retrySoon = retrySoon
        self.now = now
    }

    /// Deletes a draft's server copy. It leaves the Drafts view at once and stays out, whatever happens to the connection.
    public func discard(accountId: AccountID, _ copy: DraftCopy) async {
        guard copy.messageId != nil || copy.uid != nil else { return }
        var copy = copy
        if copy.uid != nil, copy.uidValidity == nil, let path = copy.path, let folder = try? await store.folder(accountId: accountId, path: path) {
            copy.uidValidity = try? await store.folderSyncState(folder.id).uidValidity
        }
        guard let id = try? await store.addDraftDelete(accountId: accountId, copy, now: now()) else { return }
        changed(accountId, await rows(accountId, copy).map(\.threadId))
        if !(await send(id, accountId, copy)) { retrySoon(accountId) }
    }

    /// Sends the deletes that have not reached the server yet.
    public func replay(accountId: AccountID) async {
        for op in (try? await store.listDraftDeletes(accountId: accountId)) ?? [] {
            guard await send(op.id, accountId, op.copy) else { return }
        }
    }

    /// The local rows of a server copy.
    private func rows(_ accountId: AccountID, _ copy: DraftCopy) async -> [StoredMessage] {
        var found: [StoredMessage] = []
        if let id = copy.messageId { found += (try? await store.messages(accountId: accountId, messageId: id)) ?? [] }
        var folder: Folder?
        if let path = copy.path { folder = try? await store.folder(accountId: accountId, path: path) }
        if let uid = copy.uid, let folder,
           await sameNumbering(folder.id, copy), let message = try? await store.message(folderId: folder.id, uid: uid) { found.append(message) }
        var seen = Set<MessageRowID>()
        // Not every server marks its drafts.
        return found.filter { ($0.draft || $0.folderId == folder?.id) && seen.insert($0.id).inserted }
    }

    /// False when the folder was renumbered since the copy's UID was read.
    private func sameNumbering(_ folder: FolderID, _ copy: DraftCopy) async -> Bool {
        guard let expected = copy.uidValidity else { return true }
        return (try? await store.folderSyncState(folder).uidValidity) == expected
    }

    private func changed(_ accountId: AccountID, _ threads: [ThreadID]) {
        emit(.mailChanged(accountId: accountId, threadIds: Array(Set(threads)).sorted()))
    }

    /// Returns false when the server could not be reached, so there is no point in trying the next one.
    private func send(_ id: Int, _ accountId: AccountID, _ copy: DraftCopy) async -> Bool {
        guard running.insert(id).inserted else { return true }
        defer { running.remove(id) }
        guard let runner = runner(accountId) else { return false }
        do {
            let gmail = (try await store.account(id: accountId))?.provider == .gmail
            let drafts = try await store.folder(accountId: accountId, role: .drafts)?.path
            let trash = gmail ? try await store.folder(accountId: accountId, role: .trash)?.path : nil
            try await Mailer.purgeDraft(runner: runner, draftsPath: drafts, gmailTrash: trash, copy)
            var threads: [ThreadID] = []
            for row in await rows(accountId, copy) { threads += (try? await store.removeUids(row.folderId, [row.uid])) ?? [] }
            try await store.removePendingOp(id)
            changed(accountId, threads)
            return true
        } catch {
            if ServerActions.isUnreachable(error) { return false }
            let count = (try? await store.bumpPendingOp(id, error: "\(error)")) ?? Self.attempts
            if count >= Self.attempts {
                try? await store.removePendingOp(id)
                emit(.toast(.error, message: "The server wouldn't delete a draft, so it's back in Drafts.", undoToken: nil))
                changed(accountId, await rows(accountId, copy).map(\.threadId))
            }
            return true
        }
    }
}
