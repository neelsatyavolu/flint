import FlintModel
import SwiftUI

/// The bar at the bottom while conversations are selected: one icon per action that fits the list, as on the desktop's batch bar.
struct InboxBatchBar: View {
    let ops: [InboxOp]
    let count: Int
    let perform: (InboxOp) -> Void

    var body: some View {
        HStack(spacing: 0) {
            ForEach(ops, id: \.self) { op in
                FlintIconButton(
                    icon: op.icon, label: op.title, color: op.isDestructive ? FlintColor.danger : FlintColor.fg2,
                    identifier: "inbox.batch.\(op.identifier)") { perform(op) }
                    .frame(maxWidth: .infinity)
            }
        }
        .padding(.horizontal, FlintMetrics.Space.s2)
        .frame(minHeight: FlintMetrics.Size.bar)
        .background(FlintColor.plane1.ignoresSafeArea(edges: .bottom))
        .overlay(alignment: .top) { FlintHairline() }
        .disabled(count == 0)
        .opacity(count == 0 ? 0.5 : 1)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("inbox.batch")
    }
}

/// Says that a filter is on, and takes it off. The filters themselves are in the list's menu.
struct InboxFilterChip: View {
    @Binding var filter: InboxFilter

    var body: some View {
        Button { filter = .all } label: {
            HStack(spacing: FlintMetrics.Space.s1) {
                Text(filter.title).flintText(.label, color: FlintColor.fg).lineLimit(1)
                FlintIconView(icon: .close, size: 13, color: FlintColor.fg2)
            }
            .padding(.horizontal, FlintMetrics.Space.s3)
            .frame(minHeight: 32)
            .background(FlintColor.active, in: Capsule())
            .frame(minHeight: FlintMetrics.Size.touch)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(String(localized: "Showing \(filter.title). Show all", table: "Inbox"))
        .accessibilityIdentifier("inbox.filter.clear")
        .padding(.horizontal, FlintMetrics.Size.gutter)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Search and Compose at the bottom of the list, under the thumb.
struct InboxBottomBar: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        HStack(spacing: FlintMetrics.Space.s3) {
            Button { model.navigate(to: .search(nil)) } label: {
                HStack(spacing: FlintMetrics.Space.s2) {
                    FlintIconView(icon: .search, size: 18, color: FlintColor.fg3)
                    Text("Search mail", tableName: "Inbox").flintText(.body, color: FlintColor.fg3).lineLimit(1)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, FlintMetrics.Space.s4)
                .frame(minHeight: 48)
                .background(FlintColor.active, in: Capsule())
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(String(localized: "Search", table: "Inbox"))
            .accessibilityIdentifier("inbox.search")
            Button { model.startCompose() } label: {
                HStack(spacing: FlintMetrics.Space.s2) {
                    FlintIconView(icon: .compose, size: 18, color: FlintColor.plane1)
                    if !typeSize.isAccessibilitySize {
                        Text("Compose", tableName: "Inbox").flintText(.bodyStrong, color: FlintColor.plane1).lineLimit(1).fixedSize()
                    }
                }
                .padding(.horizontal, FlintMetrics.Space.s4)
                .frame(minWidth: 48, minHeight: 48)
                .background(FlintColor.fg, in: Capsule())
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(String(localized: "New message", table: "Inbox"))
            .accessibilityIdentifier("inbox.compose")
        }
        .padding(.horizontal, FlintMetrics.Space.s4)
        .padding(.vertical, FlintMetrics.Space.s2)
        .background(FlintColor.plane1.ignoresSafeArea(edges: .bottom))
    }
}

/// The label above a group: Needs you, Today, Yesterday.
struct InboxSectionHeader: View {
    let label: String

    var body: some View {
        Text(label)
            .flintText(.label)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, FlintMetrics.Size.gutter)
            .padding(.top, FlintMetrics.Space.s3)
            .padding(.bottom, FlintMetrics.Space.s1)
            .background(FlintColor.plane1)
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier("inbox.section")
    }
}

/// End of the list: older mail on the server, a retry, or nothing.
struct InboxFooter: View {
    let hasMore: Bool
    let olderOnServer: Bool
    let loadingOlder: Bool
    let failed: Bool
    let loadMore: () -> Void
    let loadOlder: () -> Void

    var body: some View {
        Group {
            if failed {
                line(String(localized: "Couldn't load more.", table: "Inbox"), action: String(localized: "Try again", table: "Inbox"), run: hasMore ? loadMore : loadOlder)
            } else if hasMore {
                Color.clear.frame(height: 1).onAppear(perform: loadMore)
            } else if loadingOlder {
                line(String(localized: "Loading older mail", table: "Inbox"))
            } else if olderOnServer {
                line(String(localized: "Older mail isn't on this device yet", table: "Inbox"), action: String(localized: "Load more", table: "Inbox"), run: loadOlder)
            }
        }
        .frame(maxWidth: .infinity)
        .accessibilityIdentifier("inbox.footer")
    }

    private func line(_ text: String, action: String? = nil, run: (() -> Void)? = nil) -> some View {
        HStack(spacing: FlintMetrics.Space.s2) {
            Text(text).flintText(.body, color: FlintColor.fg3)
            if let action, let run {
                Button(action: run) {
                    Text(action).flintText(.bodyStrong, color: FlintColor.fg).frame(minHeight: FlintMetrics.Size.touch)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("inbox.footer.action")
            }
        }
        .padding(.horizontal, FlintMetrics.Size.gutter)
        .frame(minHeight: FlintMetrics.Size.touch)
    }
}
