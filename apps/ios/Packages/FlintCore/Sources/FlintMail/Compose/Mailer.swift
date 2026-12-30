// Sends a finished message over SMTP, untracked (one envelope for everyone) or tracked (one copy per tracked recipient), then
// files the clean copy in Sent. Port of sendUntracked / sendTracked in packages/core/src/mail/send.ts, plus server drafts.

import FlintModel
import FlintStore
import Foundation

/// Hands one message to SMTP. `AccountSession.send` is the production implementation.
public typealias SMTPSender = @Sendable (OutgoingMessage) async throws -> Void

public struct TrackedRecipient: Hashable, Sendable {
    public var address: String
    public var token: String

    public init(address: String, token: String) {
        self.address = address
        self.token = token
    }
}

public struct SendOutcome: Hashable, Sendable {
    public var messageId: String
    /// SMTP transactions that succeeded.
    public var copies: Int
    public var failed: [Failure]
    public var sent: SentLocation?

    public struct Failure: Hashable, Sendable {
        public var address: String
        public var error: String
    }
}

public struct Mailer: Sendable {
    private let smtp: SMTPSender
    private let sentCopy: SentCopy?
    private let loader: MimeBuilder.AttachmentLoader
    private let now: @Sendable () -> Date

    /// - Parameter sentCopy: Runs the Sent fix-up. Without it the message is sent and nothing is filed.
    public init(smtp: @escaping SMTPSender, sentCopy: SentCopy?, loader: @escaping MimeBuilder.AttachmentLoader = MimeBuilder.fileLoader, now: @escaping @Sendable () -> Date = { Date() }) {
        self.smtp = smtp
        self.sentCopy = sentCopy
        self.loader = loader
        self.now = now
    }

    public static func allRecipients(_ message: MimeInput) -> [String] {
        var seen = Set<String>()
        return (message.to + message.cc + message.bcc).map { $0.address.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty && seen.insert($0).inserted }
    }

    /// Sends a finished message to exactly the envelope recipients.
    func submit(_ mime: Data, from: String, to: [String]) async throws {
        guard !to.isEmpty else { throw FlintError(.invalid, "Add at least one recipient.") }
        try await smtp(OutgoingMessage(envelopeFrom: from, recipients: to, raw: mime))
    }

    private func build(_ message: MimeInput, messageId: String, keepBcc: Bool) throws -> Data {
        var copy = message
        copy.messageId = messageId
        copy.keepBcc = keepBcc
        return try MimeBuilder.build(copy, loader: loader, now: now())
    }

    private func fileCopy(_ message: MimeInput, folders: SentFolders, messageId: String, serverCopyIsClean: Bool) async -> SentLocation? {
        guard let sentCopy else { return nil }
        do {
            let clean = try build(message, messageId: messageId, keepBcc: true)
            return try await sentCopy.file(folders: folders, messageId: messageId, cleanMime: clean, serverCopyIsClean: serverCopyIsClean)
        } catch {
            return nil // the mail left; a missing Sent copy is not a failed send
        }
    }

    /// One message to everyone in a single envelope, then the Sent fix-up.
    public func sendUntracked(_ message: MimeInput, folders: SentFolders) async throws -> SendOutcome {
        let messageId = message.messageId.map(MailHeaders.unbracketed) ?? MimeBuilder.newMessageId(fromAddress: message.from.address)
        let mime = try build(message, messageId: messageId, keepBcc: false)
        try await submit(mime, from: message.from.address, to: Self.allRecipients(message))
        return SendOutcome(messageId: messageId, copies: 1, failed: [], sent: await fileCopy(message, folders: folders, messageId: messageId, serverCopyIsClean: true))
    }

    /// Per-recipient copies for read receipts. Every copy has the same headers and Message-ID and no Bcc header; only the
    /// envelope recipient and the pixel differ. The user's own and untracked recipients share one clean copy.
    public func sendTracked(
        _ message: MimeInput, folders: SentFolders, tracked: [TrackedRecipient], untracked: [String], injectPixel: @Sendable (String, String) -> String
    ) async throws -> SendOutcome {
        guard !(tracked.isEmpty && untracked.isEmpty) else { throw FlintError(.invalid, "Add at least one recipient.") }
        let messageId = message.messageId.map(MailHeaders.unbracketed) ?? MimeBuilder.newMessageId(fromAddress: message.from.address)
        let from = message.from.address
        var failed: [SendOutcome.Failure] = []
        var copies = 0

        for recipient in tracked {
            do {
                var copy = message
                copy.html = injectPixel(message.html, recipient.token)
                try await submit(try build(copy, messageId: messageId, keepBcc: false), from: from, to: [recipient.address])
                copies += 1
            } catch {
                failed.append(SendOutcome.Failure(address: recipient.address, error: (error as? FlintError)?.message ?? "The message could not be sent."))
            }
        }
        if !untracked.isEmpty {
            do {
                try await submit(try build(message, messageId: messageId, keepBcc: false), from: from, to: untracked)
                copies += 1
            } catch {
                let reason = (error as? FlintError)?.message ?? "The message could not be sent."
                failed += untracked.map { SendOutcome.Failure(address: $0, error: reason) }
            }
        }
        if copies == 0 { throw FlintError(.network, failed.first?.error ?? "The message could not be sent.") }
        return SendOutcome(
            messageId: messageId, copies: copies, failed: failed,
            sent: await fileCopy(message, folders: folders, messageId: messageId, serverCopyIsClean: tracked.isEmpty))
    }

    /// True when a copy of the message is in the Sent folder: a send that ended in an error reached the server after all.
    func isInSent(_ folders: SentFolders, messageId: String) async -> Bool {
        guard let sentCopy, let path = folders.sentPath else { return false }
        return ((try? await sentCopy.findUids(path: path, messageId: messageId)) ?? []).isEmpty == false
    }

    // MARK: Server drafts

    /// Saves a draft to the server Drafts folder. Returns the new UID when the server reports it.
    public static func appendDraft(runner: any TransportRunner, draftsPath: String, mime: Data) async throws -> Int? {
        try await runner.run { t in try await SentCopy.appendCreating(t, path: draftsPath, mime: mime, flags: [IMAPFlag.draft, IMAPFlag.seen]) }
    }

    /// Removes a draft's server copy for good: every copy with its Message-ID in Drafts, or else the message at its folder and
    /// UID. `gmailTrash` is set on Gmail only, where expunged mail stays in All Mail unless it goes through Trash.
    public static func purgeDraft(runner: any TransportRunner, draftsPath: String?, gmailTrash: String?, _ copy: DraftCopy) async throws {
        if let id = copy.messageId, let draftsPath {
            let found = try await SentCopy(runner: runner).findUids(path: draftsPath, messageId: id)
            if !found.isEmpty { return try await purge(runner, path: draftsPath, uids: found, gmailTrash: gmailTrash, messageId: id) }
        }
        if let path = copy.path, let uid = copy.uid { try await purge(runner, path: path, uids: [uid], uidValidity: copy.uidValidity, gmailTrash: gmailTrash, messageId: copy.messageId) }
    }

    private static func purge(_ runner: any TransportRunner, path: String, uids: [Int], uidValidity: Int? = nil, gmailTrash: String?, messageId: String?) async throws {
        let server = SentCopy(runner: runner)
        guard let gmailTrash, gmailTrash != path else { return try await server.deleteUids(path: path, uids: uids, uidValidity: uidValidity) }
        let moved = try await runner.run { t in try await t.withMailbox(path, uidValidity: uidValidity) { try await t.move(.uids(uids), to: gmailTrash) } }
        var trashed = Array(moved.values)
        if trashed.isEmpty, let messageId { trashed = try await server.findUids(path: gmailTrash, messageId: messageId) }
        try await server.deleteUids(path: gmailTrash, uids: trashed)
    }

    /// Removes the copy an autosave replaced. Another app keeps the Message-ID when it edits a draft, so its newer copy stays.
    private static func dropReplaced(runner: any TransportRunner, draftsPath: String, gmailTrash: String?, _ copy: DraftCopy) async throws {
        guard let uid = copy.uid else { return } // can't tell which one was ours
        if let id = copy.messageId {
            let found = try await SentCopy(runner: runner).findUids(path: draftsPath, messageId: id)
            if !found.isEmpty {
                guard found.contains(uid) else { return }
                return try await purge(runner, path: draftsPath, uids: [uid], uidValidity: copy.uidValidity, gmailTrash: gmailTrash, messageId: nil)
            }
        }
        try await purgeDraft(runner: runner, draftsPath: draftsPath, gmailTrash: gmailTrash, copy)
    }

    /// Appends the new copy first, then removes the previous one, so a failure never leaves the server with no draft.
    /// `onLeftover` hears about a previous copy that could not be removed.
    public static func replaceDraft(runner: any TransportRunner, draftsPath: String, previous: DraftCopy?, mime: Data, gmailTrash: String? = nil, onLeftover: @Sendable (DraftCopy) async -> Void = { _ in }) async throws -> Int? {
        let uid = try await appendDraft(runner: runner, draftsPath: draftsPath, mime: mime)
        if let previous {
            do { try await dropReplaced(runner: runner, draftsPath: draftsPath, gmailTrash: gmailTrash, previous) } catch { await onLeftover(previous) }
        }
        return uid
    }
}
