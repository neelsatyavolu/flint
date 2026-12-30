// Drafts: create (new, reply, reply all, forward), edit, attachments, open a server draft, delete. Port of
// packages/core/src/service/compose-drafts.ts. Sending and the undo window are `SendQueue`; the server copy of a draft is
// `ServerDrafts` (touched after every edit, replaced at most every ten seconds).

import FlintHTML
import FlintMail
import FlintModel
import FlintStore
import Foundation

extension ServiceCore {
    static let inlineImageMaxBytes = 2_000_000
    static let inlineImageMaxCount = 12
    static let maxRecipients = 500

    // MARK: Validation

    static func validated(_ list: [Address]) throws -> [Address] {
        guard list.count <= maxRecipients else { throw FlintError(.invalid, "Use no more than 500 recipients.") }
        return try list.map { a in
            let address = a.address.trimmingCharacters(in: .whitespacesAndNewlines)
            guard address.count >= 3, address.count <= 320, address.contains("@"), !address.contains(where: \.isWhitespace), a.name.count <= 300 else {
                throw FlintError(.invalid, "Enter a full email address.")
            }
            return Address(name: a.name, address: address)
        }
    }

    private func addresses(of account: Account) -> [String] { ([account.email] + account.aliases).map { $0.lowercased() } }

    /// The send-as address of the account that the original was sent to, so a reply goes out from the same alias.
    private func replyFrom(_ account: Account, to: [Address], cc: [Address]) -> String {
        let addressed = Set((to + cc).map { $0.address.lowercased() })
        let alias = account.aliases.first { addressed.contains($0.lowercased()) }
        return addressed.contains(account.email.lowercased()) || alias == nil ? account.email : alias!
    }

    private func trackDefault(_ settings: Settings) -> Bool { settings.receipts.enabled && settings.receipts.defaultOn }

    private func firstAccount() async throws -> Account {
        let all = try await store.listAccounts()
        guard let account = all.first(where: \.enabled) ?? all.first else { throw FlintError(.invalid, "Add an account before writing mail.") }
        return account
    }

    private func announce(_ draft: Draft) {
        emit(.mailChanged(accountId: draft.accountId, threadIds: draft.threadId.map { [$0] } ?? []))
    }

    /// Each returned draft says why read receipts can't be used right now (see `Draft.trackingBlockedReason`).
    private func marked(_ draft: Draft) async -> Draft {
        var copy = draft
        copy.trackingBlockedReason = await sendJob.trackingBlockedReason()
        return copy
    }

    // MARK: Create

    func createDraft(_ initial: DraftInit) async throws -> Draft {
        let draft: Draft
        switch initial {
        case .new(let accountId, let to, let subject, let html, let templateId):
            draft = try await createNew(accountId: accountId, to: to, subject: subject, html: html, templateId: templateId)
        case .reply(let id, let html): draft = try await createFromMessage(id, mode: .reply, html: html)
        case .replyAll(let id, let html): draft = try await createFromMessage(id, mode: .replyAll, html: html)
        case .forward(let id, let html): draft = try await createFromMessage(id, mode: .forward, html: html)
        }
        announce(draft)
        return await marked(draft)
    }

    private func createNew(accountId: AccountID?, to: [Address], subject: String?, html: String?, templateId: Int?) async throws -> Draft {
        let settings = try await store.settings()
        let account: Account
        if let accountId {
            guard let found = try await store.account(id: accountId) else { throw FlintError(.notFound, "That account no longer exists.") }
            account = found
        } else {
            account = try await firstAccount()
        }
        var template: Template?
        if let templateId {
            guard let found = try await store.template(id: templateId) else { throw FlintError(.notFound, "That template no longer exists.") }
            template = found
        }
        let signature = Signatures.defaultSignature(all: try await store.listSignatures(), settings: settings, accountId: account.id, mode: .new)
        let body = (template?.html ?? "") + (html ?? "")
        return try await store.createDraft(NewDraft(
            accountId: account.id, from: account.email, mode: .new, to: try Self.validated(to), subject: subject ?? template?.subject ?? "",
            html: signature.map { Signatures.replace(body, with: $0) } ?? body, signatureId: signature?.id, track: trackDefault(settings)), now: now())
    }

    private func createFromMessage(_ id: MessageRowID, mode: ComposeMode, html: String?) async throws -> Draft {
        guard let first = try await store.message(id: id) else { throw FlintError(.notFound, "That message no longer exists.") }
        await ensureBodies([first], wait: nil)
        let message = try await store.message(id: id) ?? first
        guard let account = try await store.account(id: message.accountId) else { throw FlintError(.notFound, "That account no longer exists.") }
        let settings = try await store.settings()
        if mode == .forward, !message.bodyLoaded { throw FlintError(.network, "Couldn't load the message to forward. Check your connection and try again.") }
        let files = try await store.attachments(messageId: message.id)
        let quoted = await quotedBody(message, files: files, accountId: account.id)
        let reply = ReplyDraftBuilder.build(
            ReplySource(
                from: message.from, to: message.to, cc: message.cc, replyTo: message.replyTo, subject: message.subject, date: message.date,
                messageId: message.messageId, references: message.references),
            mode: mode, userAddresses: try await store.ownAddresses(), quotedBodyHTML: quoted)
        let signature = Signatures.defaultSignature(all: try await store.listSignatures(), settings: settings, accountId: account.id, mode: mode)
        let body = html ?? ""
        let draft = try await store.createDraft(NewDraft(
            accountId: account.id, from: replyFrom(account, to: message.to, cc: message.cc), mode: mode, sourceMessageId: message.id,
            threadId: message.threadId, to: reply.to, cc: reply.cc, subject: reply.subject,
            html: signature.map { Signatures.replace(body, with: $0) } ?? body, quotedHtml: reply.quotedHtml, signatureId: signature?.id,
            track: trackDefault(settings), inReplyTo: reply.inReplyTo, references: reply.references), now: now())
        guard mode == .forward else { return draft }
        return try await withAttachments(draft, files.filter { !$0.inline }, accountId: account.id, failure: "Couldn't load the attachments to forward. Try again.")
    }

    /// The original as quoted HTML: remote images allowed, receipts pixels removed, cid images inlined as data.
    private func quotedBody(_ message: StoredMessage, files: [AttachmentInfo], accountId: AccountID) async -> String {
        guard let raw = message.rawHtml else { return ReplyDraftBuilder.plainTextBody(message.text) }
        let settings = try? await store.settings()
        let resolved = await inlineImages(raw, files: files, accountId: accountId)
        let options = SanitizeOptions(
            allowRemoteImages: true, receiptsHost: Self.receiptsHost(settings?.receipts.endpoint ?? ""),
            cidResolver: { resolved[Self.bareCid($0)] }, blockTrackers: false)
        return HTMLSanitizer.sanitize(raw, options).html
    }

    static func bareCid(_ cid: String) -> String { cid.trimmingCharacters(in: CharacterSet(charactersIn: "<>")).lowercased() }

    private static func mentions(_ html: String, cid: String) -> Bool {
        let bare = bareCid(cid)
        return [bare, bare.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? bare].contains { html.range(of: "cid:\($0)", options: .caseInsensitive) != nil }
    }

    /// The images a body shows by Content-ID, as data addresses. Best effort.
    private func inlineImages(_ html: String, files: [AttachmentInfo], accountId: AccountID) async -> [String: String] {
        guard html.range(of: "cid:", options: .caseInsensitive) != nil else { return [:] }
        var out: [String: String] = [:]
        let images = files.filter { $0.inline && $0.contentId != nil && $0.contentType.lowercased().hasPrefix("image/") && $0.size <= Self.inlineImageMaxBytes }
        let session = sync.session(for: accountId)
        for image in images.prefix(Self.inlineImageMaxCount) {
            guard let data = try? await session.fetchAttachment(image.id), let cid = image.contentId else { continue }
            out[Self.bareCid(cid)] = "data:\(image.contentType);base64,\(data.base64EncodedString())"
        }
        return out
    }

    /// Fills the new draft with the attachments, or takes the draft away again when one can't be loaded: a draft that lost
    /// some would be saved and sent without them.
    private func withAttachments(_ draft: Draft, _ files: [AttachmentInfo], accountId: AccountID, failure: String) async throws -> Draft {
        let dir = DraftFiles.directory(config.draftsDirectory, draftId: draft.id)
        do {
            let session = sync.session(for: accountId)
            var out: [DraftAttachment] = []
            for file in files {
                let data = try await session.fetchAttachment(file.id)
                out.append(try DraftFiles.write(data, filename: file.filename, contentType: file.contentType, to: dir, existing: out))
            }
            return out.isEmpty ? draft : try await store.updateDraft(draft.id, DraftPatch(attachments: out), now: now())
        } catch {
            _ = try? await store.deleteDraft(draft.id)
            DraftFiles.removeDirectory(dir)
            throw (error as? FlintError) ?? FlintError(.network, failure)
        }
    }

    // MARK: Server drafts

    func openServerDraft(_ messageId: MessageRowID) async throws -> Draft {
        guard let first = try await store.message(id: messageId) else { throw FlintError(.notFound, "That draft is no longer on this device.") }
        if let linked = try await store.findDraft(accountId: first.accountId, serverMessageId: first.messageId, folderId: first.folderId, uid: first.uid) {
            return await marked(linked)
        }
        let draftsFolder = try await store.folder(accountId: first.accountId, role: .drafts)
        guard first.draft || draftsFolder?.id == first.folderId else { throw FlintError(.invalid, "That message isn't a draft.") }
        let serverUid = try await serverUid(of: first, draftsFolder: draftsFolder)
        await ensureBodies([first], wait: nil)
        let message = try await store.message(id: messageId) ?? first
        // An empty draft here would be saved over the real one at the next edit.
        guard message.bodyLoaded else { throw FlintError(.network, "Couldn't load that draft. Check your connection and try again.") }
        guard let account = try await store.account(id: message.accountId) else { throw FlintError(.notFound, "That account no longer exists.") }
        let mine = addresses(of: account)
        let sender = message.from.first { mine.contains($0.address.lowercased()) }?.address ?? account.email
        let original = try await originalOf(message, account: account)
        let rawHtml = message.rawHtml ?? message.text.map(Self.textToHTML) ?? ""
        let files = try await store.attachments(messageId: message.id)
        let images = await inlineImages(rawHtml, files: files, accountId: account.id)
        let html = rawHtml.isEmpty ? "" : HTMLSanitizer.sanitize(
            rawHtml, SanitizeOptions(allowRemoteImages: true, cidResolver: { images[Self.bareCid($0)] }, blockTrackers: false)).html
        let settings = try await store.settings()
        let draft = try await store.createDraft(NewDraft(
            accountId: account.id, from: sender, mode: original == nil ? .new : .reply, sourceMessageId: original?.id, threadId: original?.threadId,
            to: message.to, cc: message.cc, bcc: message.bcc, subject: message.subject, html: html, track: trackDefault(settings),
            inReplyTo: message.inReplyTo, references: message.references), now: now())
        try await store.setDraftMeta(draft.id, DraftMeta(
            inReplyTo: message.inReplyTo, references: message.references, serverUid: serverUid,
            serverMessageId: message.messageId))
        // A picture that could not go back into the text is kept as a file.
        let kept = files.filter { file in !file.inline || file.contentId.map { images[Self.bareCid($0)] == nil || !Self.mentions(rawHtml, cid: $0) } ?? true }
        let result = try await withAttachments(draft, kept, accountId: account.id, failure: "Couldn't load that draft's attachments. Check your connection and try again.")
        announce(result)
        emit(.mailChanged(accountId: account.id, threadIds: [message.threadId]))
        return await marked(result)
    }

    private func originalOf(_ draft: StoredMessage, account: Account) async throws -> StoredMessage? {
        guard let parent = draft.inReplyTo else { return nil }
        return try await store.messages(accountId: account.id, messageId: parent).first { !$0.draft }
    }

    /// UID of the draft's copy in the Drafts folder. A message synced from Gmail's All Mail is looked up there by Message-ID.
    /// Nil when the server can't be asked. Throws when the server no longer has the draft, after taking its row out of the list.
    private func serverUid(of message: StoredMessage, draftsFolder: Folder?) async throws -> Int? {
        guard let folder = draftsFolder else { return nil }
        if folder.id == message.folderId { return message.uid }
        guard let id = message.messageId, let home = try await store.folder(id: message.folderId) else { return nil }
        let wanted = MailHeaders.unbracketed(id)
        let session = sync.session(for: message.accountId)
        let there: (uid: Int?, home: Bool)
        do {
            there = try await session.run { t in
                _ = try await t.select(folder.path, readOnly: true, qresync: nil)
                let uid = try await t.search(.header(name: "message-id", value: wanted)).first
                _ = try await t.select(home.path, readOnly: true, qresync: nil)
                return (uid, try await t.search(.uid(.uids([message.uid]))).contains(message.uid))
            }
        } catch { return nil }
        if let uid = there.uid, there.home { return uid }
        if !there.home {
            _ = try await store.removeUids(message.folderId, [message.uid])
            emit(.mailChanged(accountId: message.accountId, threadIds: [message.threadId]))
        }
        // Edited in another app since the last sync: the text here is the old one, and saving it would replace the new one.
        if there.uid != nil { throw FlintError(.notFound, "That draft was just changed in another app. Open it again in a moment.") }
        throw FlintError(.notFound, "That draft was already sent or deleted.")
    }

    static func textToHTML(_ text: String) -> String {
        text.components(separatedBy: "\n\n").map { "<p>\(ReplyDraftBuilder.escapeHTML($0).replacingOccurrences(of: "\n", with: "<br>"))</p>" }.joined()
    }

    // MARK: Edit

    func draft(_ id: Int) async throws -> Draft {
        guard id > 0, let draft = try await store.draft(id: id) else { throw FlintError(.notFound, "That draft no longer exists.") }
        return await marked(draft)
    }

    func listDrafts() async throws -> [Draft] {
        var out: [Draft] = []
        for draft in try await store.listDrafts() { out.append(await marked(draft)) }
        return out
    }

    func updateDraft(_ id: Int, _ patch: DraftPatch) async throws -> Draft {
        guard id > 0, let draft = try await store.draft(id: id) else { throw FlintError(.notFound, "That draft no longer exists.") }
        guard (patch.subject?.count ?? 0) <= 998, (patch.html?.count ?? 0) <= 5_000_000 else { throw FlintError(.invalid, "That draft is too long.") }
        var resolved = patch
        resolved.to = try patch.to.map(Self.validated)
        resolved.cc = try patch.cc.map(Self.validated)
        resolved.bcc = try patch.bcc.map(Self.validated)
        let sender = try await resolveSender(draft, patch)
        var html = patch.html ?? draft.html
        var signatureId = draft.signatureId
        if patch.signatureId != nil || sender.account.id != draft.accountId {
            let all = try await store.listSignatures()
            let signature: Signature?
            switch patch.signatureId {
            case .none: signature = Signatures.defaultSignature(all: all, settings: try await store.settings(), accountId: sender.account.id, mode: draft.mode)
            case .some(.none): signature = nil
            case .some(.some(let wanted)):
                guard let found = all.first(where: { $0.id == wanted }) else { throw FlintError(.notFound, "That signature no longer exists.") }
                signature = found
            }
            html = Signatures.replace(html, with: signature)
            signatureId = signature?.id
        }
        resolved.accountId = sender.account.id
        resolved.from = sender.from
        resolved.html = html
        resolved.signatureId = .some(signatureId)
        if sender.account.id != draft.accountId { try await serverDrafts.move(id, from: draft.accountId, to: sender.account.id) }
        let updated = try await store.updateDraft(id, resolved, now: now())
        await serverDrafts.touch(id)
        return await marked(updated)
    }

    /// The account a patch moves the draft to, and the address it sends from.
    private func resolveSender(_ draft: Draft, _ patch: DraftPatch) async throws -> (account: Account, from: String) {
        let accounts = try await store.listAccounts()
        let wanted = patch.from?.lowercased()
        let owner = wanted.flatMap { w in accounts.first { addresses(of: $0).contains(w) } }
        if patch.from != nil, owner == nil { throw FlintError(.invalid, "That address doesn't belong to any of your accounts.") }
        let account: Account
        if let id = patch.accountId {
            guard let found = accounts.first(where: { $0.id == id }) else { throw FlintError(.notFound, "That account no longer exists.") }
            account = found
        } else if let owner {
            account = owner
        } else {
            guard let current = accounts.first(where: { $0.id == draft.accountId }) else { throw FlintError(.notFound, "That account no longer exists.") }
            account = current
        }
        if patch.accountId != nil, let owner, owner.id != account.id { throw FlintError(.invalid, "That address belongs to a different account.") }
        let from = patch.from ?? (account.id == draft.accountId ? draft.from : account.email)
        guard addresses(of: account).contains(from.lowercased()) else { throw FlintError(.invalid, "That address doesn't belong to this account.") }
        return (account, from)
    }

    /// A sent draft is deleted, so what some recipients did not get is kept as a new draft addressed to them alone.
    static func keepForFailed(_ draft: Draft, _ failed: [String], store: any Store, draftsDirectory: URL, now: EpochMs) async -> Bool {
        let missed = Set(failed.map { $0.lowercased() })
        let only = { (list: [Address]) in list.filter { missed.contains($0.address.trimmingCharacters(in: .whitespaces).lowercased()) } }
        do {
            let meta = try await store.draftMeta(draft.id)
            let copy = try await store.createDraft(NewDraft(
                accountId: draft.accountId, from: draft.from, mode: draft.mode, sourceMessageId: draft.sourceMessageId, threadId: draft.threadId,
                to: only(draft.to), cc: only(draft.cc), bcc: only(draft.bcc), subject: draft.subject, html: draft.html, quotedHtml: draft.quotedHtml,
                signatureId: draft.signatureId, track: draft.track, inReplyTo: meta.inReplyTo, references: meta.references), now: now)
            var files: [DraftAttachment] = []
            for file in draft.attachments {
                files.append(try DraftFiles.copyIn(URL(fileURLWithPath: file.path), to: DraftFiles.directory(draftsDirectory, draftId: copy.id), existing: files))
            }
            if !files.isEmpty { _ = try await store.updateDraft(copy.id, DraftPatch(attachments: files), now: now) }
            return true
        } catch {
            return false
        }
    }

    func deleteDraft(_ id: Int) async throws {
        guard let draft = try await store.draft(id: id) else { return }
        if try await store.openScheduledSend(draftId: id)?.status == .sending { throw FlintError(.conflict, "This message is being sent right now.") }
        try await serverDrafts.remove(id)
        DraftFiles.removeDirectory(DraftFiles.directory(config.draftsDirectory, draftId: id))
        pump.poke()
        announce(draft)
    }

    /// Deletes a draft that exists only on the server (started in Gmail on the web or another app) for good.
    func deleteServerDraft(_ messageId: MessageRowID) async throws {
        guard let message = try await store.message(id: messageId) else { return }
        if let linked = try await store.findDraft(accountId: message.accountId, serverMessageId: message.messageId, folderId: message.folderId, uid: message.uid) { return try await deleteDraft(linked.id) }
        guard let folder = try await store.folder(id: message.folderId), message.draft || folder.role == .drafts else { throw FlintError(.invalid, "That message isn't a draft.") }
        await draftDeletes.discard(accountId: message.accountId, DraftCopy(messageId: message.messageId, path: folder.path, uid: message.uid))
    }

    // MARK: Attachments

    func addAttachment(draftId: Int, file: URL) async throws -> Draft {
        guard let draft = try await store.draft(id: draftId) else { throw FlintError(.notFound, "That draft no longer exists.") }
        let attachment = try DraftFiles.copyIn(file, to: DraftFiles.directory(config.draftsDirectory, draftId: draftId), existing: draft.attachments)
        let updated = try await store.updateDraft(draftId, DraftPatch(attachments: draft.attachments + [attachment]), now: now())
        await serverDrafts.touch(draftId)
        return await marked(updated)
    }

    func removeAttachment(draftId: Int, attachmentId: String) async throws -> Draft {
        guard let draft = try await store.draft(id: draftId) else { throw FlintError(.notFound, "That draft no longer exists.") }
        guard let target = draft.attachments.first(where: { $0.id == attachmentId }) else { return await marked(draft) }
        let updated = try await store.updateDraft(draftId, DraftPatch(attachments: draft.attachments.filter { $0.id != attachmentId }), now: now())
        DraftFiles.remove(target.path, inside: DraftFiles.directory(config.draftsDirectory, draftId: draftId))
        await serverDrafts.touch(draftId)
        return await marked(updated)
    }
}
