import FlintMail
import FlintModel
import FlintService
import Foundation

/// Actions on conversations. Each one runs through the service's optimistic pipeline, shows the desktop's toast with Undo,
/// and on failure shows "Couldn't archive. Try again." and returns false. Pass the ids of one row or a multi-selection.
extension AppModel {
    @discardableResult
    func archive(_ ids: [ThreadID]) async -> Bool {
        await perform(.archive, on: ids, closesThread: true) { try await $0.archive(ids) }
    }

    @discardableResult
    func trash(_ ids: [ThreadID]) async -> Bool {
        await perform(.trash, on: ids, closesThread: true) { try await $0.trash(ids) }
    }

    @discardableResult
    func markRead(_ ids: [ThreadID], read: Bool) async -> Bool {
        await perform(.read(read), on: ids) { try await $0.markRead(ids, read: read) }
    }

    @discardableResult
    func setPinned(_ ids: [ThreadID], pinned: Bool) async -> Bool {
        await perform(.pin(pinned), on: ids) { try await $0.setPinned(ids, pinned: pinned) }
    }

    @discardableResult
    func markSpam(_ ids: [ThreadID], spam: Bool) async -> Bool {
        await perform(.spam(spam), on: ids, closesThread: true) { try await $0.markSpam(ids, spam: spam) }
    }

    @discardableResult
    func move(_ ids: [ThreadID], to folder: Folder) async -> Bool {
        await perform(.move(folderName: folder.name), on: ids, closesThread: true) { try await $0.moveToFolder(ids, folderId: folder.id) }
    }

    @discardableResult
    func moveToInbox(_ ids: [ThreadID]) async -> Bool {
        await perform(.inbox, on: ids, closesThread: true) { try await $0.moveToInbox(ids) }
    }

    @discardableResult
    func snooze(_ ids: [ThreadID], until: EpochMs) async -> Bool {
        let done = await perform(.snooze(until: until), on: ids, closesThread: true, afterUndo: { [scheduling] in await scheduling.unsnoozed(ids) }) {
            try await $0.snooze(ids, until: until)
        }
        if done { await scheduling.snoozed(ids, until: until) }
        return done
    }

    @discardableResult
    func unsnooze(_ ids: [ThreadID]) async -> Bool {
        let done = await perform(.unsnooze, on: ids) { try await $0.unsnooze(ids) }
        if done { await scheduling.unsnoozed(ids) }
        return done
    }

    @discardableResult
    func setMuted(_ ids: [ThreadID], muted: Bool) async -> Bool {
        await perform(.mute(muted), on: ids) { try await $0.setMuted(ids, muted: muted) }
    }

    @discardableResult
    func setCategory(_ ids: [ThreadID], _ category: MailCategory, rememberSender: Bool = false) async -> Bool {
        await perform(.category(category, rememberSender: rememberSender), on: ids) {
            try await $0.setCategory(ids, category, rememberSender: rememberSender)
        }
    }

    /// Unsubscribes through the message's own method. `.browser(URL)` means the caller opens the link.
    func unsubscribe(messageId: MessageRowID) async -> UnsubscribeMethod? {
        do { return try await requireService().unsubscribe(messageId: messageId) } catch {
            report(error)
            return nil
        }
    }

    func blockSender(_ pattern: String) async {
        do {
            try await requireService().blockSender(pattern)
            toasts.show(String(localized: "Blocked \(pattern)", table: "Shell"), undo: { [weak self] in
                guard let self else { return }
                do {
                    try await self.requireService().unblockSender(pattern)
                    self.toasts.show(String(localized: "Unblocked \(pattern)", table: "Shell"))
                } catch { self.report(error) }
            })
        } catch { report(error) }
    }

    /// Undoes an action by its token (valid 30 seconds). Says "Too late to undo that." when it can't.
    func undo(token: String) async {
        do {
            try await requireService().undo(token)
            toasts.show(String(localized: "Undone", table: "Shell"))
        } catch {
            toasts.show(String(localized: "Too late to undo that.", table: "Shell"), kind: .error)
        }
    }

    private func perform(
        _ action: ThreadAction, on ids: [ThreadID], closesThread: Bool = false, afterUndo: (@MainActor () async -> Void)? = nil,
        _ body: (FlintService) async throws -> String
    ) async -> Bool {
        guard !ids.isEmpty else { return false }
        let hides = leavesList(action)
        if hides { leaving.formUnion(ids) }
        let after = closesThread ? threadAfter(ids) : nil
        do {
            let token = try await body(try requireService())
            Haptics.tap()
            if closesThread, let open = openThread, ids.contains(open) { openThread = after }
            if hides { letGo(of: ids) }
            if let message = action.message(count: ids.count) {
                toasts.show(message, undo: { [weak self] in
                    self?.leaving.subtract(ids)
                    self?.undone.formUnion(ids)
                    await self?.undo(token: token)
                    await afterUndo?()
                })
            }
            return true
        } catch {
            leaving.subtract(ids)
            toasts.show(action.failure, kind: .error)
            return false
        }
    }

    /// Whether the action takes conversations out of the list on screen.
    private func leavesList(_ action: ThreadAction) -> Bool {
        switch action {
        case .archive, .snooze: mailbox.isInbox
        case .trash: mailbox != .trash
        case .spam(let spam): spam ? mailbox != .spam : mailbox == .spam
        case .inbox: mailbox == .archive || mailbox == .trash || mailbox == .spam
        case .unsnooze: mailbox == .snoozed
        case .move: mailbox.isInbox
        default: false
        }
    }

    /// The conversation to open once `ids` are gone, as Settings says. Nil goes back to the list, or to the search it came from.
    private func threadAfter(_ ids: [ThreadID]) -> ThreadID? {
        guard searchReturn == nil, let open = openThread, ids.contains(open), let at = visibleThreadIds.firstIndex(of: open) else { return nil }
        let gone = Set(ids)
        let below = visibleThreadIds[at...].first { !gone.contains($0) }
        let above = visibleThreadIds[..<at].last { !gone.contains($0) }
        switch settings?.inbox.afterArchive ?? .next {
        case .next: return below ?? above
        case .previous: return above ?? below
        case .list: return nil
        }
    }

    /// The list drops the rows itself within a moment. Mail that belongs there after all (a reply arrived) shows again.
    private func letGo(of ids: [ThreadID]) {
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(2))
            self?.leaving.subtract(ids)
        }
    }
}
