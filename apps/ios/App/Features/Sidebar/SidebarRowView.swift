import SwiftUI

/// One tappable row of the sidebar: icon, title, count. The current mailbox has a rounded grey fill.
struct SidebarRowView: View {
    enum Leading {
        case icon(FlintIcon)
        case avatar(address: String, name: String)
    }

    let leading: Leading
    let title: String
    var count = 0
    var isSelected = false
    /// 0 for a top-level row, 1 for a child under Inbox or an account label.
    var depth = 0
    /// Space kept free at the right for a control laid over the row.
    var trailingRoom: CGFloat = 0
    let identifier: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: FlintMetrics.Space.s3) {
                leadingView.frame(width: 24, alignment: .center)
                Text(title)
                    .flintText(isSelected ? .sender : .senderRead)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Spacer(minLength: FlintMetrics.Space.s2)
                if count > 0 {
                    Text(count.formatted())
                        .flintText(.data, color: isSelected ? FlintColor.fg : FlintColor.fg3)
                        .lineLimit(1)
                }
            }
            .padding(.leading, FlintMetrics.Space.s3 + CGFloat(depth) * FlintMetrics.Space.s8)
            .padding(.trailing, FlintMetrics.Space.s3 + trailingRoom)
            .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
            .background(isSelected ? FlintColor.active : .clear, in: RoundedRectangle(cornerRadius: FlintMetrics.Radius.control))
            .contentShape(Rectangle())
        }
        .buttonStyle(FlintPressStyle())
        .padding(.horizontal, FlintMetrics.Space.s2)
        .accessibilityLabel(title)
        .accessibilityValue(count > 0 ? count.formatted() : "")
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityIdentifier(identifier)
    }

    @ViewBuilder private var leadingView: some View {
        switch leading {
        case .icon(let icon): FlintIconView(icon: icon, size: 20, color: isSelected ? FlintColor.fg : FlintColor.fg2)
        case .avatar(let address, let name): FlintAvatar(address: address, name: name, size: .s24)
        }
    }
}

/// The small heading above a group of rows.
struct SidebarSectionLabel: View {
    let text: String
    var identifier: String?

    var body: some View {
        Text(text)
            .flintText(.label, color: FlintColor.fg3)
            .lineLimit(1)
            .truncationMode(.middle)
            .padding(.horizontal, FlintMetrics.Size.gutter)
            .padding(.top, FlintMetrics.Space.s5)
            .padding(.bottom, FlintMetrics.Space.s2)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier(identifier ?? "sidebar.section")
    }
}
