import FlintModel
import SwiftUI

/// The mailbox list: the inbox with each account under it, pins, snoozed, drafts and sent. More holds the rest: scheduled,
/// archive, trash, spam, read receipts, and each account's folders and labels. Then recent searches, and Settings at the bottom. A sheet on iPhone, the first column on iPad.
struct SidebarRoot: View {
    @Environment(AppModel.self) private var model
    @State private var accountsExpanded = true
    @State private var moreExpanded = false

    private var accounts: [Account] { model.accounts }
    private var multiple: Bool { accounts.count > 1 }

    var body: some View {
        VStack(spacing: 0) {
            FlintBar(
                title: String(localized: "Mailboxes", table: "Sidebar"), plane: FlintColor.plane0, prominent: true,
                leading: { EmptyView() },
                trailing: { closeButton })
            SidebarSyncLine(line: syncLine, multipleAccounts: multiple, retry: retry, signIn: { model.navigate(to: .settings(.accounts)) })
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(SidebarLogic.lists(counts: model.sidebar?.counts ?? SidebarCounts())) { list in
                        listRow(list)
                        if list.selection == .unifiedInbox, multiple, accountsExpanded { accountRows }
                    }
                    moreSection
                    recentsSection
                }
                .padding(.top, FlintMetrics.Space.s2)
                .padding(.bottom, FlintMetrics.Space.s4)
            }
            .flintSpring(value: accountsExpanded)
            .flintSpring(value: moreExpanded)
            footer
        }
        .background(FlintColor.plane0.ignoresSafeArea())
        .onAppear { if SidebarLogic.isUnderMore(model.mailbox) { moreExpanded = true } }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("sidebar.root")
    }

    // MARK: Header and footer

    @ViewBuilder private var closeButton: some View {
        if model.presented == .sidebar {
            FlintIconButton(icon: .close, label: String(localized: "Close", table: "Sidebar"), identifier: "sidebar.close") {
                model.navigate(to: .dismiss)
            }
        }
    }

    private var footer: some View {
        VStack(spacing: 0) {
            SidebarRowView(leading: .icon(.settings), title: String(localized: "Settings", table: "Sidebar"), identifier: "sidebar.settings") {
                model.navigate(to: .settings(.root))
            }
        }
        .padding(.vertical, FlintMetrics.Space.s1)
        .overlay(alignment: .top) { FlintHairline() }
    }

    // MARK: Sync

    private var syncLine: SyncLine {
        SidebarLogic.syncLine(accounts: accounts, statuses: SidebarLogic.statuses(live: model.syncStatuses, data: model.sidebar))
    }

    private func retry(_ id: AccountID) {
        Task { await model.syncNow(accountId: id) }
    }

    // MARK: Lists

    private func listRow(_ list: SidebarList) -> some View {
        row(list).overlay(alignment: .trailing) {
            if list.selection == .unifiedInbox, multiple { disclosure }
        }
    }

    private func row(_ list: SidebarList) -> some View {
        SidebarRowView(
            leading: .icon(list.icon), title: model.title(for: list.selection), count: list.count,
            isSelected: model.mailbox == list.selection, trailingRoom: list.selection == .unifiedInbox && multiple ? FlintMetrics.Size.touch - 8 : 0,
            identifier: "sidebar.row.\(list.selection.identifier)"
        ) { model.navigate(to: .mailbox(list.selection)) }
    }

    private var disclosure: some View {
        Button { accountsExpanded.toggle() } label: {
            FlintIconView(icon: .chevronDown, size: 16, color: FlintColor.fg3)
                .rotationEffect(.degrees(accountsExpanded ? 0 : -90))
                .frame(width: FlintMetrics.Size.touch, height: FlintMetrics.Size.touch)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.trailing, FlintMetrics.Space.s2)
        .accessibilityLabel(accountsExpanded ? String(localized: "Hide accounts", table: "Sidebar") : String(localized: "Show accounts", table: "Sidebar"))
        .accessibilityIdentifier("sidebar.toggleAccounts")
    }

    @ViewBuilder private var accountRows: some View {
        ForEach(model.sidebar?.accounts ?? []) { entry in
            let selection = MailboxSelection.inbox(entry.id)
            SidebarRowView(
                leading: .avatar(address: entry.account.email, name: entry.account.name), title: entry.account.email,
                count: entry.inboxUnread, isSelected: model.mailbox == selection, depth: 1,
                identifier: "sidebar.row.\(selection.identifier)"
            ) { model.navigate(to: .mailbox(selection)) }
        }
    }

    // MARK: Folders and labels

    @ViewBuilder private var moreSection: some View {
        SidebarRowView(
            leading: .icon(.more), title: moreExpanded ? String(localized: "Less", table: "Sidebar") : String(localized: "More", table: "Sidebar"),
            identifier: "sidebar.more"
        ) { moreExpanded.toggle() }
        if moreExpanded {
            ForEach(SidebarLogic.moreLists(counts: model.sidebar?.counts ?? SidebarCounts())) { list in row(list) }
            SidebarRowView(leading: .icon(.eye), title: String(localized: "Read statuses", table: "Sidebar"), identifier: "sidebar.receipts") {
                model.navigate(to: .receipts)
            }
            folders
        }
    }

    @ViewBuilder private var folders: some View {
        ForEach(SidebarLogic.folderGroups(model.sidebar)) { group in
            if multiple {
                Text(group.account.email)
                    .flintText(.label, color: FlintColor.fg3)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .padding(.horizontal, FlintMetrics.Size.gutter)
                    .padding(.top, FlintMetrics.Space.s3)
                    .padding(.bottom, FlintMetrics.Space.s1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityAddTraits(.isHeader)
            }
            ForEach(group.folders) { folder in folderRow(folder, group: group) }
        }
    }

    @ViewBuilder private var recentsSection: some View {
        let recents = SidebarLogic.recents(model.recentSearches)
        if !recents.isEmpty {
            SidebarSectionLabel(text: String(localized: "Recents", table: "Sidebar"), identifier: "sidebar.section.recents")
            ForEach(Array(recents.enumerated()), id: \.element) { index, query in
                SidebarRowView(leading: .icon(.search), title: query, identifier: "sidebar.recent.\(index)") {
                    model.navigate(to: .search(query))
                }
            }
        }
    }

    private func folderRow(_ folder: Folder, group: SidebarFolderGroup) -> some View {
        let selection = MailboxSelection.folder(folder.accountId, folder.id)
        return SidebarRowView(
            leading: .icon(group.account.provider == .gmail ? .tag : .folder), title: folder.name, count: folder.unread,
            isSelected: model.mailbox == selection, identifier: "sidebar.row.\(selection.identifier)"
        ) { model.navigate(to: .mailbox(selection)) }
    }
}
