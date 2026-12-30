import FlintModel
import SwiftUI

/// The list's bar: mailboxes, title and a menu with filters and selection. While selecting it shows the count and Select all;
/// inside a bundle it has a back button.
struct InboxTopBar: View {
    let viewModel: InboxViewModel
    let columns: Bool
    @Environment(AppModel.self) private var model

    var body: some View {
        if viewModel.isSelecting {
            FlintBar(
                title: String(localized: "\(viewModel.selection.count) selected", table: "Inbox"),
                leading: {
                    FlintIconButton(icon: .close, label: String(localized: "Cancel selection", table: "Inbox"), identifier: "inbox.selectCancel") {
                        viewModel.endSelecting()
                    }
                },
                trailing: {
                    Button { viewModel.selectAll() } label: {
                        Text("Select all", tableName: "Inbox").flintText(.bodyStrong, color: FlintColor.fg)
                            .frame(minHeight: FlintMetrics.Size.touch).padding(.horizontal, FlintMetrics.Space.s2)
                    }
                    .buttonStyle(FlintPressStyle())
                    .accessibilityIdentifier("inbox.selectAll")
                })
        } else if viewModel.category != nil {
            FlintBar(
                title: viewModel.title, subtitle: model.title(for: model.mailbox),
                leading: {
                    FlintIconButton(icon: .arrowLeft, label: String(localized: "Back to inbox", table: "Inbox"), identifier: "inbox.back") {
                        viewModel.category = nil
                    }
                },
                trailing: { moreMenu })
        } else {
            FlintBar(
                title: viewModel.title, prominent: true,
                leading: {
                    FlintIconButton(icon: .menu, label: String(localized: "Mailboxes", table: "Inbox"), identifier: "inbox.menu") {
                        model.toggleSidebar(columns: columns)
                    }
                },
                trailing: {
                    moreMenu
                })
        }
    }

    private var moreMenu: some View {
        @Bindable var viewModel = viewModel
        return Menu {
            if InboxFilter.isAvailable(for: model.mailbox) {
                Picker(selection: $viewModel.filter) {
                    ForEach(InboxFilter.allCases) { option in
                        Text(option.title).tag(option).accessibilityIdentifier("inbox.filter.\(option.rawValue)")
                    }
                } label: { Text("Show", tableName: "Inbox") }
                Divider()
            }
            if model.mailbox != .scheduled {
                Button { viewModel.selectMode = true } label: { Text("Select", tableName: "Inbox") }
                    .accessibilityIdentifier("inbox.select")
            }
            Button { viewModel.picker = .swipeSettings } label: { Text("Swipe actions", tableName: "Inbox") }
                .accessibilityIdentifier("inbox.swipeSettings")
        } label: {
            FlintIconView(icon: .more, size: 20, color: FlintColor.fg2)
                .frame(width: FlintMetrics.Size.touch, height: FlintMetrics.Size.touch)
                .contentShape(Rectangle())
        }
        .accessibilityLabel(String(localized: "More", table: "Inbox"))
        .accessibilityIdentifier("inbox.more")
    }
}
