import FlintModel
import SwiftUI

/// An older message folded to one row: avatar, sender, the start of its text and the time. It never touches the HTML.
struct CollapsedMessageRow: View {
    let message: MessageView
    let vm: ThreadModel

    var body: some View {
        let sender = message.from.first ?? Address(address: "")
        Button { vm.toggle(message.id) } label: {
            HStack(spacing: FlintMetrics.Space.s3) {
                FlintAvatar(address: sender.address, name: sender.name, size: .s32)
                Text(message.isFromMe ? String(localized: "me", table: "Thread") : FlintFormat.displayName(sender))
                    .flintText(message.seen ? .bodyMedium : .bodyStrong).lineLimit(1)
                Text(message.snippet).flintText(.body, color: FlintColor.fg3).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                Text(FlintTime.current.listTime(message.date)).flintText(.data, color: FlintColor.fg3).lineLimit(1)
            }
            .frame(minHeight: 56)
            .overlay(alignment: .top) { FlintHairline() }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(FlintFormat.displayName(sender)), \(message.snippet)")
        .accessibilityHint(String(localized: "Shows the message", table: "Thread"))
        .accessibilityIdentifier("thread.collapsed.\(message.id)")
    }
}

/// Older messages at the top of a long conversation, behind one line.
struct EarlierMessagesRow: View {
    let count: Int
    let show: () -> Void

    var body: some View {
        Button(action: show) {
            Text("Show \(count) earlier messages", tableName: "Thread").flintText(.bodyMedium, color: FlintColor.fg2)
                .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                .overlay(alignment: .top) { FlintHairline() }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("thread.showEarlier")
    }
}

/// An expanded message: header, code banner, body, attachments, read receipt.
struct MessageCardView: View {
    let message: MessageView
    let vm: ThreadModel
    let selfAddresses: [String]
    var opening: Int?
    let onCompose: (ComposeMode, MessageView) -> Void
    let onOpenAttachment: (AttachmentInfo) -> Void
    let onShareAttachments: ([AttachmentInfo]) -> Void
    let onUnsubscribe: (MessageView) -> Void
    let onBlock: (String) -> Void
    let onMarkUnread: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: FlintMetrics.Space.s3) {
            header
            if let badge = message.verificationCode, !badge.used { CodeBanner(badge: badge) }
            if InviteAttachments.calendarPart(of: message) != nil { InviteCardView(message: message, thread: vm.messages) }
            MessageBodyView(message: message, vm: vm)
            AttachmentList(attachments: message.attachments.filter { !$0.inline }, opening: opening, onOpen: onOpenAttachment, onShare: onShareAttachments)
            ReceiptPanel(message: message, selfAddresses: selfAddresses)
        }
        .padding(.vertical, FlintMetrics.Space.s4)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .top) { FlintHairline() }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("thread.message.\(message.id)")
    }

    // MARK: Header

    private var sender: Address { message.from.first ?? Address(address: "") }
    private var name: String { message.isFromMe ? String(localized: "me", table: "Thread") : FlintFormat.displayName(sender) }

    private var header: some View {
        HStack(alignment: .top, spacing: FlintMetrics.Space.s3) {
            Button { vm.toggle(message.id) } label: {
                HStack(alignment: .center, spacing: FlintMetrics.Space.s3) {
                    FlintAvatar(address: sender.address, name: sender.name, size: .s40)
                    VStack(alignment: .leading, spacing: 0) {
                        HStack(spacing: FlintMetrics.Space.s2) {
                            Text(name).flintText(.sender).lineLimit(1)
                            if let receipt = message.receipt { MessageReceiptCheck(receipt: receipt) }
                        }
                        Text("\(recipientsLine) · \(FlintTime.current.fullDate(message.date))").flintText(.data, color: FlintColor.fg3)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(name), \(recipientsLine), \(FlintTime.current.fullDate(message.date))")
            .accessibilityHint(String(localized: "Folds the message", table: "Thread"))
            .accessibilityIdentifier("thread.messageHeader.\(message.id)")
            menu
        }
    }

    private var recipientsLine: String {
        FlintFormat.recipients(message.to + message.cc, selfAddresses: selfAddresses)
    }

    private var menu: some View {
        Menu {
            if ThreadLogic.hasSingleRecipient(message, selfAddresses: selfAddresses) {
                Button(String(localized: "Reply", table: "Thread")) { onCompose(.reply, message) }
            }
            Button(String(localized: "Reply all", table: "Thread")) { onCompose(.replyAll, message) }
            Button(String(localized: "Forward", table: "Thread")) { onCompose(.forward, message) }
            Divider()
            if message.isReadable { Button(String(localized: "Translate", table: "Thread")) { LocalModel.presentTranslation(AssistText.own(message)) } }
            Button(String(localized: "Mark thread unread", table: "Thread")) { onMarkUnread() }
            if message.unsubscribe != nil {
                Button(String(localized: "Unsubscribe", table: "Thread")) { onUnsubscribe(message) }
            }
            if !message.isFromMe, !sender.address.isEmpty {
                Button(String(localized: "Block sender", table: "Thread"), role: .destructive) { onBlock(sender.address) }
            }
        } label: {
            FlintIconView(icon: .more, size: 20, color: FlintColor.fg2)
                .frame(width: FlintMetrics.Size.touch, height: FlintMetrics.Size.touch)
                .contentShape(Rectangle())
        }
        .padding(.trailing, -FlintMetrics.Space.s3)
        .accessibilityLabel(String(localized: "More", table: "Thread"))
        .accessibilityIdentifier("thread.messageMenu.\(message.id)")
    }
}

/// A verification code found in the message, with a one-tap copy.
struct CodeBanner: View {
    let badge: CodeBadge
    @Environment(AppModel.self) private var app

    var body: some View {
        HStack(spacing: FlintMetrics.Space.s3) {
            VStack(alignment: .leading, spacing: 0) {
                Text(String(localized: "Verification code", table: "Thread")).flintText(.label)
                Text(badge.code).flintText(.code).textSelection(.enabled)
            }
            Spacer()
            Button(String(localized: "Copy", table: "Thread")) {
                UIPasteboard.general.setItems([["public.utf8-plain-text": badge.code]], options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(120)])
                app.toasts.show(String(localized: "Copied", table: "Thread"))
            }
            .buttonStyle(FlintButtonStyle(kind: .ghost))
            .accessibilityIdentifier("thread.copyCode")
        }
        .padding(FlintMetrics.Space.s4)
        .background(FlintColor.plane0, in: RoundedRectangle(cornerRadius: FlintMetrics.Radius.card))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("thread.codeBanner")
    }
}
