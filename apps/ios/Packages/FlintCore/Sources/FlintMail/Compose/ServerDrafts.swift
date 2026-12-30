// Keeps a copy of each draft in the server's Drafts folder so other clients see it. The copy is replaced at most every
// 10 seconds while a draft is being edited. Port of packages/core/src/service/compose-server-drafts.ts.

import FlintModel
import FlintStore
import Foundation

public typealias ServerDraftsStore = MailEngineStore & DraftsRepository

public actor ServerDrafts {
    /// The server Drafts copy is replaced at most this often while a draft is being edited.
    public static let defaultDelay: Duration = .seconds(10)

    private let store: any ServerDraftsStore
    private let runner: @Sendable (AccountID) -> (any TransportRunner)?
    private let deletes: DraftDeletes
    private let emit: @Sendable (FlintEvent) -> Void
    private let now: @Sendable () -> Date
    private let delay: Duration
    private var timers: [Int: Task<Void, Never>] = [:]
    private var running: [Int: Task<Void, Never>] = [:]

    public init(
        store: any ServerDraftsStore, runner: @escaping @Sendable (AccountID) -> (any TransportRunner)?, deletes: DraftDeletes? = nil, emit: @escaping @Sendable (FlintEvent) -> Void,
        delay: Duration = ServerDrafts.defaultDelay, now: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.store = store
        self.runner = runner
        self.deletes = deletes ?? DraftDeletes(store: store, runner: runner, emit: emit)
        self.emit = emit
        self.delay = delay
        self.now = now
    }

    private static func isBlank(_ d: Draft) -> Bool {
        d.to.count + d.cc.count + d.bcc.count + d.attachments.count == 0 && d.subject.trimmingCharacters(in: .whitespaces).isEmpty
            && PlainText.fromHTML(d.html).isEmpty
    }

    /// Marks the draft as edited; its server copy is refreshed once the delay passes.
    public func touch(_ draftId: Int) {
        guard timers[draftId] == nil else { return }
        timers[draftId] = Task { [delay] in
            try? await Task.sleep(for: delay)
            if Task.isCancelled { return }
            await self.timerFired(draftId)
        }
    }

    private func timerFired(_ draftId: Int) async {
        timers[draftId] = nil
        let previous = running[draftId]
        await previous?.value
        await start(draftId).value
    }

    /// Uploads now (tests, shutdown).
    public func flush(_ draftId: Int) async {
        timers.removeValue(forKey: draftId)?.cancel()
        await running[draftId]?.value
        await start(draftId).value
    }

    /// Cancels a pending upload and removes the server copy. Deletes the local row too, before anything that can be slow or fail.
    public func remove(_ draftId: Int) async throws {
        timers.removeValue(forKey: draftId)?.cancel()
        // The copy is read in the same step: an upload that ends later finds the draft gone and removes the one it made.
        guard let (accountId, meta) = try await store.deleteDraft(draftId) else { return }
        let folder = try? await store.folder(accountId: accountId, role: .drafts)
        await deletes.discard(accountId: accountId, DraftCopy(messageId: meta.serverMessageId, path: folder?.path, uid: folder == nil ? nil : meta.serverUid))
    }

    /// Moves the draft to another account. Its server copy belongs to the old one and goes.
    public func move(_ draftId: Int, from: AccountID, to: AccountID) async throws {
        let meta = try await store.moveDraft(draftId, to: to)
        guard meta.serverUid != nil || meta.serverMessageId != nil, let folder = try await store.folder(accountId: from, role: .drafts) else { return }
        await dropReplacedCopy(accountId: from, folderId: folder.id, previous: meta, newUid: nil, every: true)
        let copy = DraftCopy(messageId: meta.serverMessageId, path: folder.path, uid: meta.serverUid)
        // Not awaited: changing From must not wait for the server.
        Task { await deletes.discard(accountId: from, copy) }
    }

    private func start(_ draftId: Int) -> Task<Void, Never> {
        let job = Task { await self.upload(draftId) }
        running[draftId] = job
        return job
    }

    /// The replaced copy is gone from the server; drop the local mirror of it now so the Drafts view never lists both until the next sync.
    private func dropReplacedCopy(accountId: AccountID, folderId: FolderID, previous: DraftMeta, newUid: Int?, every: Bool = false) async {
        var stale: [StoredMessage] = []
        // An autosave leaves the copies other apps made of the draft (see Mailer.replaceDraft), so they stay here too.
        if every, let id = previous.serverMessageId { stale += (try? await store.messages(accountId: accountId, messageId: id)) ?? [] }
        if let uid = previous.serverUid, let message = try? await store.message(folderId: folderId, uid: uid) { stale.append(message) }
        stale = stale.filter { $0.draft && !($0.folderId == folderId && $0.uid == newUid) }
        var threads: [ThreadID] = []
        for folder in Set(stale.map(\.folderId)) {
            let uids = stale.filter { $0.folderId == folder }.map(\.uid)
            threads += (try? await store.removeUids(folder, uids)) ?? []
        }
        if !threads.isEmpty { emit(.mailChanged(accountId: accountId, threadIds: Array(Set(threads)).sorted())) }
    }

    private func upload(_ draftId: Int) async {
        defer { running[draftId] = nil }
        guard let draft = try? await store.draft(id: draftId), !Self.isBlank(draft) else { return }
        guard let account = try? await store.account(id: draft.accountId), let runner = runner(account.id) else { return }
        do {
            let folder = try await store.ensureFolder(accountId: account.id, role: .drafts)
            let meta = try await store.draftMeta(draftId)
            var input = DraftMime.input(draft: draft, meta: meta, account: account, plainTextOnly: false)
            let messageId = MimeBuilder.newMessageId(fromAddress: draft.from)
            input.messageId = messageId
            input.keepBcc = true
            let mime = try MimeBuilder.build(input, now: now())
            let trash = account.provider == .gmail ? try await store.folder(accountId: account.id, role: .trash)?.path : nil
            let previous = meta.serverUid == nil && meta.serverMessageId == nil ? nil : DraftCopy(
                messageId: meta.serverMessageId, path: folder.path, uid: meta.serverUid, uidValidity: try await store.folderSyncState(folder.id).uidValidity)
            var uid = try await Mailer.replaceDraft(runner: runner, draftsPath: folder.path, previous: previous, mime: mime, gmailTrash: trash) { [deletes] old in
                // Exactly that copy: another app's newer version of the draft has the same Message-ID.
                await deletes.discard(accountId: account.id, DraftCopy(messageId: nil, path: old.path, uid: old.uid))
            }
            // Some servers don't say where they put it.
            if uid == nil { uid = try? await SentCopy(runner: runner).findUids(path: folder.path, messageId: messageId).first }
            if try await store.setServerCopy(draftId, accountId: account.id, uid: uid, messageId: messageId) {
                await dropReplacedCopy(accountId: account.id, folderId: folder.id, previous: meta, newUid: uid)
            } else {
                // Deleted or moved to another account while it was uploading.
                await deletes.discard(accountId: account.id, DraftCopy(messageId: messageId, path: folder.path, uid: uid))
            }
        } catch {
            return // the local draft is the source of truth; the next edit retries
        }
    }
}
