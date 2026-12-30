import FlintModel
import SwiftUI

/// The Notifications or Newsletters row of the smart inbox: a glyph, the title with its unread count, the time and the latest sender
/// and subject. Tapping opens the bundle as its own list.
struct InboxBundleRow: View {
    let bundle: InboxBundle
    let compact: Bool
    var onOpen: () -> Void = {}

    private var unread: Bool { bundle.unreadCount > 0 }
    private var glyph: FlintIcon { bundle.category == .notifications ? .bell : .newspaper }
    private var diameter: CGFloat { compact ? 32 : 40 }

    var body: some View {
        HStack(alignment: compact ? .center : .top, spacing: FlintMetrics.Space.s3) {
            ZStack {
                Circle().fill(FlintColor.active)
                FlintIconView(icon: glyph, size: compact ? 16 : 19, color: FlintColor.fg2)
            }
            .frame(width: diameter, height: diameter)
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: FlintMetrics.Space.s2) {
                    Text(ThreadAction.title(of: bundle.category)).flintText(unread ? .sender : .senderRead)
                    if unread {
                        Text("\(bundle.unreadCount) new", tableName: "Inbox").flintText(.data, color: FlintColor.fg3)
                    }
                    Spacer(minLength: FlintMetrics.Space.s2)
                    Text(FlintTime.current.listTime(bundle.lastDate)).flintText(.data, color: FlintColor.fg3)
                }
                if !compact, let first = bundle.latest.first {
                    Text("\(FlintFormat.displayName(first.from)): \(first.subject)")
                        .flintText(.body, color: FlintColor.fg3)
                        .lineLimit(1)
                        .accessibilityIdentifier("inbox.bundle.summary")
                }
            }
        }
        .padding(.vertical, FlintMetrics.Space.s3)
        .padding(.horizontal, FlintMetrics.Size.gutter)
        .frame(maxWidth: .infinity, minHeight: compact ? FlintMetrics.Size.rowCompact : FlintMetrics.Size.rowComfortable, alignment: .topLeading)
        .background(FlintColor.plane1)
        .overlay(alignment: compact ? .leading : .topLeading) { if unread { UnreadDot().padding(.leading, 7).padding(.top, compact ? 0 : UnreadDot.top) } }
        .contentShape(Rectangle())
        .onTapGesture(perform: onOpen)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("inbox.bundle.\(bundle.category.rawValue)")
        .accessibilityAction(.default, onOpen)
    }

    private var label: String {
        var parts = [ThreadAction.title(of: bundle.category)]
        if unread { parts.append(String(localized: "\(bundle.unreadCount) new", table: "Inbox")) }
        if let first = bundle.latest.first { parts.append("\(FlintFormat.displayName(first.from)), \(first.subject)") }
        return parts.joined(separator: ", ")
    }
}
