import SwiftUI

/// Mail list row (DESIGN.md "List") for the theme gallery: avatar, sender and time, then the subject with the preview after it.
/// It is display only: callers wrap it in a Button or NavigationLink and own swipe actions.
struct FlintRow: View {
    enum Density: Sendable { case comfortable, compact }

    let senderName: String
    let senderAddress: String
    let subject: String
    var preview: String = ""
    let time: String
    var isUnread = false
    var isPinned = false
    var isSelected = false
    var hasAttachment = false
    var messageCount = 1
    var density: Density = .comfortable

    var body: some View {
        HStack(alignment: .top, spacing: FlintMetrics.Space.s3) {
            FlintAvatar(address: senderAddress, name: senderName, size: density == .compact ? .s32 : .s40)
            VStack(alignment: .leading, spacing: 0) {
                firstLine
                secondLine
            }
        }
        .padding(.vertical, FlintMetrics.Space.s3)
        .padding(.horizontal, FlintMetrics.Size.gutter)
        .frame(maxWidth: .infinity, minHeight: density == .compact ? FlintMetrics.Size.rowCompact : FlintMetrics.Size.rowComfortable, alignment: .topLeading)
        .background(isSelected ? FlintColor.active : .clear)
        .overlay(alignment: .leading) {
            if isUnread {
                Circle().fill(FlintColor.accent).frame(width: 7, height: 7).padding(.leading, 7)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibilityText)
    }

    private var firstLine: some View {
        HStack(spacing: FlintMetrics.Space.s2) {
            Text(senderName.isEmpty ? senderAddress : senderName)
                .flintText(isUnread ? .sender : .senderRead)
                .lineLimit(1)
            Spacer(minLength: FlintMetrics.Space.s2)
            if isPinned { FlintIconView(icon: .pin, size: 12, color: FlintColor.fg3) }
            Text(time).flintText(.data, color: FlintColor.fg3).lineLimit(1)
        }
    }

    private var secondLine: some View {
        HStack(spacing: FlintMetrics.Space.s2) {
            (Text(subject).foregroundStyle(isUnread ? FlintColor.fg : FlintColor.fg2) + Text("  \(preview)").foregroundStyle(FlintColor.fg3))
                .flintText(.body)
                .lineLimit(1)
            Spacer(minLength: FlintMetrics.Space.s1)
            if messageCount > 1 {
                Text("\(messageCount)").flintText(.data, color: FlintColor.fg3)
            }
            if hasAttachment { FlintIconView(icon: .paperclip, size: 12, color: FlintColor.fg3) }
        }
    }

    private var accessibilityText: String {
        var parts: [String] = []
        if isUnread { parts.append("Unread") }
        if isPinned { parts.append("Pinned") }
        parts.append("From \(senderName.isEmpty ? senderAddress : senderName)")
        parts.append(subject)
        if !preview.isEmpty { parts.append(preview) }
        if messageCount > 1 { parts.append("\(messageCount) messages") }
        if hasAttachment { parts.append("Has attachment") }
        parts.append(time)
        return parts.joined(separator: ", ")
    }
}

/// Loading placeholder with the same geometry as `FlintRow`, so nothing shifts when data arrives.
/// Flat `--hover` blocks breathing 1 to 0.55 over 1.6 s (still under Reduce Motion): no shimmer, no spinner over content.
struct FlintSkeletonRow: View {
    var density: FlintRow.Density = .comfortable
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var dimmed = false

    var body: some View {
        HStack(alignment: .top, spacing: FlintMetrics.Space.s3) {
            Circle().fill(FlintColor.hover).frame(width: density == .compact ? 32 : 40, height: density == .compact ? 32 : 40)
            VStack(alignment: .leading, spacing: 12) {
                bar(width: 120)
                bar(width: 200)
            }
            .padding(.top, 5)
        }
        .opacity(dimmed ? 0.55 : 1)
        .padding(.vertical, FlintMetrics.Space.s3)
        .padding(.horizontal, FlintMetrics.Size.gutter)
        .frame(maxWidth: .infinity, minHeight: density == .compact ? FlintMetrics.Size.rowCompact : FlintMetrics.Size.rowComfortable, alignment: .topLeading)
        .accessibilityHidden(true)
        .onAppear {
            guard !reduceMotion else { return }
            withAnimation(.easeInOut(duration: 0.8).repeatForever(autoreverses: true)) { dimmed = true }
        }
    }

    private func bar(width: CGFloat) -> some View {
        Capsule().fill(FlintColor.hover).frame(width: width, height: 10)
    }
}
