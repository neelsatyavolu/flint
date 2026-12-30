import FlintMail
import FlintModel
import SwiftUI
import UIKit

/// The conversation list: who needs an answer, then rows and bundles grouped under date labels, with swipe actions, a context
/// menu, pull to refresh and paging. A `List` because swipe actions only exist there; every default look is switched off.
struct InboxList: View {
    let viewModel: InboxViewModel
    var onTriage: (BundleTriage.Kind, InboxBundle) -> Void = { _, _ in }
    @Environment(AppModel.self) private var model

    private var compact: Bool { viewModel.settings.appearance.density == .compact }

    var body: some View {
        List {
            ForEach(viewModel.sections) { section in
                InboxSectionHeader(label: section.label).plainRow()
                ForEach(section.entries) { entry in
                    switch entry {
                    case .thread(let item): row(item)
                    case .bundle(let bundle): bundleRow(bundle)
                    }
                }
            }
            InboxFooter(
                hasMore: viewModel.hasMore, olderOnServer: viewModel.olderOnServer, loadingOlder: viewModel.loadingOlder,
                failed: viewModel.loadFailed, loadMore: { Task { await viewModel.loadMore() } },
                loadOlder: { Task { await viewModel.loadOlder() } })
                .plainRow()
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .environment(\.defaultMinListRowHeight, 1)
        .background(FlintColor.plane1)
        .flintSpring(value: viewModel.sections.flatMap { $0.entries.map(\.id) })
        .refreshable { await viewModel.refresh() }
        .accessibilityIdentifier("inbox.list")
    }

    // MARK: Rows

    private func bundleRow(_ bundle: InboxBundle) -> some View {
        InboxBundleRow(bundle: bundle, compact: compact) { viewModel.open(bundle) }
            .plainRow()
            .swipeActions(edge: .leading, allowsFullSwipe: true) {
                if bundle.unreadCount > 0 { bundleButton(.read, bundle) }
            }
            .swipeActions(edge: .trailing, allowsFullSwipe: true) { bundleButton(.archive, bundle) }
    }

    private func row(_ item: ThreadListItem) -> some View {
        InboxRow(
            item: item, settings: viewModel.settings, accountColor: viewModel.accountColor(for: item),
            isSelecting: viewModel.isSelecting, isSelected: viewModel.selection.contains(item.id), isOpen: model.openThread == item.id,
            onOpen: { Task { await viewModel.open(item) } }, onToggle: { viewModel.toggleSelection(item.id) },
            onCopyCode: copy
        )
        .plainRow()
        .swipeActions(edge: .leading, allowsFullSwipe: true) { swipes(viewModel.swipe.leading, item) }
        .swipeActions(edge: .trailing, allowsFullSwipe: true) { swipes(viewModel.swipe.trailing, item) }
        .contextMenu { menu(item) }
    }

    @ViewBuilder private func swipes(_ actions: [SwipeAction], _ item: ThreadListItem) -> some View {
        if !viewModel.isSelecting {
            ForEach(viewModel.ops(actions, for: item), id: \.self) { op in
                // Destructive tells the list the row is leaving, so it slides out instead of springing back first.
                Button(role: op.isDestructive || op.leaves(model.mailbox) ? .destructive : nil) {
                    Task { await viewModel.perform(op, on: [item]) }
                } label: {
                    Label { Text(op.title) } icon: { Image(op.icon.rawValue).renderingMode(.template) }
                }
                .tint(op.tint)
                .accessibilityIdentifier("inbox.swipe.\(op.identifier)")
            }
        }
    }

    @ViewBuilder private func menu(_ item: ThreadListItem) -> some View {
        Button { viewModel.toggleSelection(item.id) } label: { Label(String(localized: "Select", table: "Inbox"), systemImage: "checkmark.circle") }
        ForEach(viewModel.ops(SwipeAction.allCases, for: item), id: \.self) { op in
            Button(role: op.isDestructive ? .destructive : nil) { Task { await viewModel.perform(op, on: [item]) } } label: { Text(op.title) }
        }
        if item.id > 0, item.draft == nil {
            Divider()
            Button(item.muted ? String(localized: "Unmute", table: "Inbox") : String(localized: "Mute", table: "Inbox")) {
                Task { await model.setMuted([item.id], muted: !item.muted) }
            }
            Menu(String(localized: "Move to category", table: "Inbox")) {
                ForEach(MailCategory.allCases.filter { $0 != item.category }, id: \.self) { category in
                    Button(ThreadAction.title(of: category)) { Task { await model.setCategory([item.id], category) } }
                }
            }
            Button(model.mailbox == .spam ? String(localized: "Not spam", table: "Inbox") : String(localized: "Mark as spam", table: "Inbox")) {
                Task { await model.markSpam([item.id], spam: model.mailbox != .spam) }
            }
        }
    }

    private func bundleButton(_ kind: BundleTriage.Kind, _ bundle: InboxBundle) -> some View {
        let isRead = kind == .read
        return Button { onTriage(kind, bundle) } label: {
            Label {
                Text(isRead ? String(localized: "Read all", table: "Inbox") : String(localized: "Archive all", table: "Inbox"))
            } icon: {
                Image((isRead ? FlintIcon.mailOpen : FlintIcon.archive).rawValue).renderingMode(.template)
            }
        }
        .tint(FlintColor.ok)
        .accessibilityIdentifier("inbox.bundle.\(isRead ? "read" : "archive").\(bundle.category.rawValue)")
    }

    /// Copies a verification code for a minute, to this device only.
    private func copy(_ code: String) {
        UIPasteboard.general.setItems(
            [[UIPasteboard.typeAutomatic: code]], options: [.expirationDate: Date().addingTimeInterval(60), .localOnly: true])
        model.toasts.show(String(localized: "Code copied", table: "Inbox"))
    }
}

private extension InboxOp {
    func leaves(_ mailbox: MailboxSelection) -> Bool {
        switch self {
        case .archive: mailbox.isInbox
        case .trash, .deleteDraft, .moveToInbox, .unsnooze: true
        default: false
        }
    }

    var tint: Color {
        switch self {
        case .trash, .deleteDraft: FlintColor.danger
        case .snooze, .unsnooze: FlintColor.warn
        case .pin, .move: FlintColor.fg4
        case .archive, .moveToInbox, .read: FlintColor.ok
        }
    }
}

extension View {
    /// A list row with no insets, separator or system background, so the row draws itself.
    func plainRow() -> some View {
        listRowInsets(EdgeInsets())
            .listRowSeparator(.hidden)
            .listRowBackground(FlintColor.plane1)
    }
}
