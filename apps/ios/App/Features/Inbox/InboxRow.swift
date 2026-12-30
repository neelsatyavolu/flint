import FlintModel
import SwiftUI
import UIKit

/// One conversation in the list. Display plus two gestures: tap opens (or toggles in selection mode), tapping the avatar selects.
/// Swipe actions are added by the list, which owns the row's context.
struct InboxRow: View {
    let item: ThreadListItem
    let settings: Settings
    var accountColor: String?
    var isSelecting = false
    var isSelected = false
    /// The conversation shown in the thread column on iPad.
    var isOpen = false
    var onOpen: () -> Void = {}
    var onToggle: () -> Void = {}
    var onCopyCode: (String) -> Void = { _ in }
    /// Search shows the same row under its own identifier.
    var identifier: String?

    private var compact: Bool { settings.appearance.density == .compact }
    private var unread: Bool { item.unreadCount > 0 }
    private var showAvatar: Bool { settings.appearance.avatars != .off }
    private var previewLines: Int { compact ? 0 : settings.appearance.previewLines }

    /// The row is one element for speech. The verification code is a button of its own, laid over the chip, so VoiceOver and
    /// UI tests can find and press it.
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        content
            .overlayPreferenceValue(CodeChipBounds.self) { anchor in
                GeometryReader { proxy in
                    if let anchor, let badge = InboxRowText.liveCode(item) {
                        let frame = proxy[anchor].insetBy(dx: -6, dy: -6)
                        Button { onCopyCode(badge.code) } label: { Color.clear.contentShape(Rectangle()) }
                            .buttonStyle(.plain)
                            .frame(width: frame.width, height: frame.height)
                            .position(x: frame.midX, y: frame.midY)
                            .accessibilityLabel(String(localized: "Copy code \(badge.code)", table: "Inbox"))
                            .accessibilityIdentifier("inbox.code.\(item.id)")
                    }
                }
            }
            .accessibilityElement(children: .contain)
    }

    @ViewBuilder private var content: some View {
        let time = InboxRowText.time(item)
        HStack(alignment: compact ? .center : .top, spacing: FlintMetrics.Space.s3) {
            if showAvatar { lead.onTapGesture(perform: onToggle) }
            VStack(alignment: .leading, spacing: 1) {
                firstLine(time)
                secondLine
                if typeSize.isAccessibilitySize { largeTextLine(time) }
                if previewLines > 1, !item.snippet.isEmpty {
                    Text(item.snippet).flintText(.body, color: FlintColor.fg3).lineLimit(1)
                }
            }
        }
        .padding(.vertical, compact ? FlintMetrics.Space.s1 : FlintMetrics.Space.s3)
        .padding(.horizontal, FlintMetrics.Size.gutter)
        .frame(maxWidth: .infinity, minHeight: compact ? FlintMetrics.Size.rowCompact : FlintMetrics.Size.rowComfortable, alignment: compact ? .leading : .topLeading)
        .overlay(alignment: compact ? .leading : .topLeading) { if unread { UnreadDot().padding(.leading, 7).padding(.top, compact ? 0 : UnreadDot.top) } }
        .background { if isSelected || isOpen { RoundedRectangle(cornerRadius: FlintMetrics.Radius.control).fill(FlintColor.active).padding(.horizontal, 4) } }
        .background(FlintColor.plane1)
        .contentShape(Rectangle())
        .onTapGesture(perform: isSelecting ? onToggle : onOpen)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(InboxRowText.accessibility(item, time: time.text))
        .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
        .accessibilityIdentifier(identifier ?? "inbox.row.\(item.id)")
        .accessibilityAction { isSelecting ? onToggle() : onOpen() }
        .accessibilityAction(named: Text("Select", tableName: "Inbox"), onToggle)
    }

    /// The sender's picture. The account color is a small dot on its edge; while selecting it turns into a checkbox.
    @ViewBuilder private var lead: some View {
        let size: FlintAvatar.Size = compact ? .s32 : .s40
        let who = InboxRowText.lead(item)
        ZStack {
            if isSelected {
                Circle().fill(FlintColor.fg)
                FlintIconView(icon: .check, size: 18, color: FlintColor.plane1)
            } else if isSelecting {
                Circle().stroke(FlintColor.lineStrong, lineWidth: 1.5)
            } else {
                FlintAvatar(address: who.address, name: who.name, size: size)
                    .overlay(alignment: .bottomTrailing) {
                        if let hex = accountColor, let color = AccountColor.color(hex) {
                            Circle().fill(color).frame(width: 9, height: 9).padding(2).background(FlintColor.plane1, in: Circle())
                                .offset(x: 2, y: 2)
                        }
                    }
            }
        }
        .frame(width: size.rawValue, height: size.rawValue)
        .flintAnimation(value: isSelected)
    }

    private func firstLine(_ time: (text: String, snoozed: Bool)) -> some View {
        let who = InboxRowText.sender(item)
        return HStack(spacing: FlintMetrics.Space.s2) {
            Group {
                if who.isDraft {
                    Text("Draft", tableName: "Inbox").foregroundStyle(FlintColor.fg3) + Text(who.text.isEmpty ? "" : ", ")
                        + Text(who.text)
                } else {
                    Text(who.text.isEmpty ? InboxRowText.lead(item).address : who.text)
                }
            }
            .flintText(unread ? .sender : .senderRead)
            .lineLimit(1)
            Spacer(minLength: 0)
            if !typeSize.isAccessibilitySize { status(time) }
        }
    }

    /// At accessibility sizes the marks and the time get a line of their own, so names and subjects are not cut short.
    private func largeTextLine(_ time: (text: String, snoozed: Bool)) -> some View {
        HStack(spacing: FlintMetrics.Space.s2) {
            status(time)
            Spacer(minLength: 0)
            marks
        }
    }

    private func status(_ time: (text: String, snoozed: Bool)) -> some View {
        HStack(spacing: FlintMetrics.Space.s2) {
            if !showAvatar, let color = accountColor.flatMap(AccountColor.color) { Circle().fill(color).frame(width: 9, height: 9) }
            if item.muted { FlintIconView(icon: .bell, size: 13, color: FlintColor.fg4) }
            if item.pinned { FlintIconView(icon: .pin, size: 13, color: FlintColor.fg3) }
            if let receipt = item.receipt { ReceiptCheck(summary: receipt) }
            HStack(spacing: 3) {
                if time.snoozed { FlintIconView(icon: .clock, size: 13, color: FlintColor.warn) }
                Text(time.text).flintText(.data, color: time.snoozed ? FlintColor.warn : FlintColor.fg3).lineLimit(1)
            }
        }
        .layoutPriority(1)
    }

    private var secondLine: some View {
        HStack(spacing: FlintMetrics.Space.s2) {
            subjectLine.lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
            Spacer(minLength: 0)
            if !typeSize.isAccessibilitySize { marks }
        }
    }

    private var marks: some View {
        HStack(spacing: FlintMetrics.Space.s2) {
            if let badge = InboxRowText.liveCode(item) {
                InboxChip(text: badge.code, style: .code)
                    .anchorPreference(key: CodeChipBounds.self, value: .bounds) { $0 }
            }
            if InboxRowText.isInvite(item) { FlintIconView(icon: .calendar, size: 14, color: FlintColor.fg3) }
            if item.hasAttachments, !InboxRowText.isInvite(item) { FlintIconView(icon: .paperclip, size: 14, color: FlintColor.fg3) }
            if item.messageCount > 1 { Text("\(item.messageCount)").flintText(.data, color: FlintColor.fg3) }
        }
    }

    /// The subject, with the start of the message after it when Preview lines asks for one.
    private var subjectLine: some View {
        let subject = Text(InboxRowText.subject(item)).font((unread ? FlintFontRole.bodyMedium : .body).font)
            .foregroundStyle(unread ? FlintColor.fg : FlintColor.fg2)
        let snippet = previewLines == 1 && !item.snippet.isEmpty ? Text("  \(item.snippet)").foregroundStyle(FlintColor.fg3) : Text("")
        return (subject + snippet).flintText(.body)
    }
}

/// Where the verification-code chip sits in its row, so a button can be laid over it.
private struct CodeChipBounds: PreferenceKey {
    nonisolated(unsafe) static var defaultValue: Anchor<CGRect>?
    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) { value = value ?? nextValue() }
}
