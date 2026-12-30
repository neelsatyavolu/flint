import FlintModel
import SwiftUI

/// Thread-level actions in the bar: archive (or move to Inbox), snooze, trash, and a menu with the rest.
struct ThreadToolbar: View {
    let detail: ThreadDetail
    let leavesInbox: Bool
    let inSpam: Bool
    let sender: Address?
    @Environment(AppModel.self) private var app
    @State private var picker: Picker?

    /// The sheets the bar raises for the open conversation.
    private enum Picker: String, Identifiable {
        case snooze, move
        var id: String { rawValue }
    }

    var body: some View {
        HStack(spacing: 0) {
            if inSpam {
                button(.shield, String(localized: "Not spam", table: "Thread"), "thread.notSpam") { await app.markSpam([detail.id], spam: false) }
            } else if leavesInbox {
                button(.inbox, String(localized: "Move to Inbox", table: "Thread"), "thread.moveToInbox") { await app.moveToInbox([detail.id]) }
            } else {
                button(.archive, String(localized: "Archive", table: "Thread"), "thread.archive") { await app.archive([detail.id]) }
            }
            button(.clock, String(localized: "Snooze", table: "Thread"), "thread.snooze") { picker = .snooze; return true }
            button(.trash, String(localized: "Trash", table: "Thread"), "thread.trash") { await app.trash([detail.id]) }
            more
        }
        .onChange(of: picker != nil) { _, up in app.threadSheetUp = up }
        .onDisappear { app.threadSheetUp = false }
        .sheet(item: $picker) { picker in
            switch picker {
            case .snooze:
                TimePickerSheet(kind: .snooze, identifier: "thread.snooze") { date in
                    let until = EpochMs((date.timeIntervalSince1970 * 1000).rounded())
                    Task { await app.snooze([detail.id], until: until) }
                }
            case .move: ThreadMoveSheet(threadId: detail.id, accountId: detail.accountId)
            }
        }
    }

    private func button(_ icon: FlintIcon, _ label: String, _ id: String, run: @escaping () async -> Bool) -> some View {
        FlintIconButton(icon: icon, label: label, identifier: id) { Task { _ = await run() } }
    }

    private var more: some View {
        Menu {
            if let next = ThreadStepper.target(in: app.visibleThreadIds, from: detail.id, delta: 1) {
                Button(String(localized: "Next conversation", table: "Thread"), systemImage: "chevron.down") { app.navigate(to: .thread(next)) }
            }
            if let previous = ThreadStepper.target(in: app.visibleThreadIds, from: detail.id, delta: -1) {
                Button(String(localized: "Previous conversation", table: "Thread"), systemImage: "chevron.up") { app.navigate(to: .thread(previous)) }
            }
            Divider()
            Button(detail.pinned ? String(localized: "Unpin", table: "Thread") : String(localized: "Pin", table: "Thread")) {
                Task { _ = await app.setPinned([detail.id], pinned: !detail.pinned) }
            }
            .accessibilityIdentifier("thread.pin")
            Button(String(localized: "Mark as unread", table: "Thread")) { Task { _ = await app.markRead([detail.id], read: false) } }
            Button(detail.muted ? String(localized: "Unmute", table: "Thread") : String(localized: "Mute", table: "Thread")) {
                Task { _ = await app.setMuted([detail.id], muted: !detail.muted) }
            }
            Button(String(localized: "Move to folder", table: "Thread")) { picker = .move }
            if !inSpam {
                Button(String(localized: "Mark as spam", table: "Thread")) { Task { _ = await app.markSpam([detail.id], spam: true) } }
            }
            if !leavesInbox { categoryMenu }
            if let sender, !sender.address.isEmpty {
                Divider()
                Button(String(localized: "Block sender", table: "Thread"), role: .destructive) { Task { await app.blockSender(sender.address) } }
            }
        } label: {
            FlintIconView(icon: .more, size: 20, color: FlintColor.fg2)
                .frame(width: FlintMetrics.Size.touch, height: FlintMetrics.Size.touch)
                .contentShape(Rectangle())
        }
        .accessibilityLabel(String(localized: "More", table: "Thread"))
        .accessibilityIdentifier("thread.more")
    }

    private var categoryMenu: some View {
        Menu(String(localized: "Move to category", table: "Thread")) {
            ForEach(MailCategory.allCases.filter { $0 != detail.category }, id: \.self) { category in
                Button(ThreadAction.title(of: category)) { Task { _ = await app.setCategory([detail.id], category) } }
            }
        }
    }
}
