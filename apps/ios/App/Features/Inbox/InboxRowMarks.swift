import FlintModel
import SwiftUI

/// A small filled label on a row, for a verification code.
struct InboxChip: View {
    enum Style { case plain, code }

    let text: String
    var icon: FlintIcon?
    var style: Style = .plain

    var body: some View {
        HStack(spacing: 3) {
            if let icon { FlintIconView(icon: icon, size: 12, color: FlintColor.fg2) }
            Text(text).font(style == .code ? .custom(FlintFontRole.Face.monoMedium.rawValue, size: 13, relativeTo: .footnote) : FlintFontRole.data.font).foregroundStyle(FlintColor.fg).lineLimit(1)
        }
        .padding(.horizontal, 7)
        .padding(.vertical, 2)
        .background(FlintColor.active, in: Capsule())
        .fixedSize()
    }
}

/// The read receipt on a sent conversation: one grey check when sent, a green double check once someone opened it.
struct ReceiptCheck: View {
    let summary: ReceiptSummary

    var read: Bool { summary.opened > 0 || summary.status == .replied }
    var several: Bool { summary.total > 1 }

    var label: String { ReceiptStatusText.marker(summary).label }

    private var tone: Color {
        if read { return FlintColor.ok }
        return summary.status == .unknowable ? FlintColor.warn : FlintColor.fg3
    }

    var body: some View {
        HStack(spacing: 2) {
            ZStack(alignment: .leading) {
                FlintIconView(icon: .check, size: 12, color: tone)
                if read { FlintIconView(icon: .check, size: 12, color: tone).offset(x: 4) }
            }
            .frame(width: read ? 16 : 12, height: 12)
            if several { Text("\(summary.opened)/\(summary.total)").flintText(.data, color: tone) }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
    }
}

/// The unread dot, drawn in the row's left gutter.
struct UnreadDot: View {
    /// Centers the dot on a 40 pt picture at the top of a row, however tall the row grows.
    static let top: CGFloat = FlintMetrics.Space.s3 + (40 - 7) / 2

    var body: some View {
        Circle().fill(FlintColor.accent).frame(width: 7, height: 7).accessibilityHidden(true)
    }
}

/// An account color from `Account.color` ("#RRGGBB"), or nil when it is not a color.
enum AccountColor {
    static func color(_ hex: String) -> Color? {
        let digits = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
        guard digits.count == 6, let value = UInt32(digits, radix: 16) else { return nil }
        return Color(red: Double((value >> 16) & 0xFF) / 255, green: Double((value >> 8) & 0xFF) / 255, blue: Double(value & 0xFF) / 255)
    }
}
