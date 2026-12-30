import FlintModel
import SwiftUI

/// The bar under the conversation: "Reply to Priya", with the other ways to answer beside it. When a message went to several
/// people the wide button answers everyone.
struct ReplyDock: View {
    let target: MessageView
    let selfAddresses: [String]
    let onCompose: (ComposeMode, MessageView) -> Void

    private var single: Bool { ThreadLogic.hasSingleRecipient(target, selfAddresses: selfAddresses) }

    private var prompt: String {
        guard single else { return String(localized: "Reply to all", table: "Thread") }
        // The same address the composer fills in: Reply-To wins over From.
        let answers = target.isFromMe ? target.to : (target.replyTo.isEmpty ? target.from : target.replyTo)
        guard answers.count == 1, let person = answers.first else { return String(localized: "Reply", table: "Thread") }
        return String(localized: "Reply to \(FlintFormat.displayName(person))", table: "Thread")
    }

    var body: some View {
        HStack(spacing: FlintMetrics.Space.s1) {
            Button { onCompose(single ? .reply : .replyAll, target) } label: {
                HStack(spacing: FlintMetrics.Space.s2) {
                    FlintIconView(icon: single ? .reply : .replyAll, size: 18, color: FlintColor.fg2)
                    Text(prompt).flintText(.bodyMedium, color: FlintColor.fg).lineLimit(1)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, FlintMetrics.Space.s4)
                .frame(maxWidth: .infinity, minHeight: 48)
                .background(FlintColor.active, in: Capsule())
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(prompt)
            .accessibilityIdentifier(single ? "thread.reply" : "thread.replyAll")
            if single {
                FlintIconButton(icon: .replyAll, label: String(localized: "Reply all", table: "Thread"), identifier: "thread.replyAll") { onCompose(.replyAll, target) }
            }
            FlintIconButton(icon: .forward, label: String(localized: "Forward", table: "Thread"), identifier: "thread.forward") { onCompose(.forward, target) }
        }
        .padding(.leading, FlintMetrics.Space.s4)
        .padding(.trailing, FlintMetrics.Space.s2)
        .padding(.vertical, FlintMetrics.Space.s2)
        .background(FlintColor.plane1.ignoresSafeArea(edges: .bottom))
    }
}

/// A reply that was sent and is still inside its undo window, or waits for a chosen time. Undo reopens the draft.
struct QueuedReplyCard: View {
    let reply: QueuedReply
    let onUndo: () -> Void

    var body: some View {
        HStack(spacing: FlintMetrics.Space.s3) {
            VStack(alignment: .leading, spacing: FlintMetrics.Space.s1) {
                Text(reply.isScheduled ? String(localized: "Scheduled", table: "Thread") : String(localized: "Sending", table: "Thread")).flintText(.label)
                Text(FlintFormat.participants(reply.to)).flintText(.bodyStrong).lineLimit(1)
                status
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button(reply.isScheduled ? String(localized: "Cancel send", table: "Thread") : String(localized: "Undo", table: "Thread"), action: onUndo)
                .buttonStyle(FlintButtonStyle(kind: .ghost))
                .accessibilityIdentifier("thread.queued.undo")
        }
        .padding(FlintMetrics.Space.s4)
        .background(FlintColor.plane0, in: RoundedRectangle(cornerRadius: FlintMetrics.Radius.card))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("thread.queued.\(reply.id)")
    }

    @ViewBuilder private var status: some View {
        let sendAt = Date(timeIntervalSince1970: Double(reply.sendAt) / 1000)
        if reply.isScheduled {
            Text(String(localized: "For \(SnoozePresets().formatTime(sendAt, now: Date()))", table: "Thread")).flintText(.body, color: FlintColor.fg3)
        } else {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                let left = max(0, Int(sendAt.timeIntervalSince(context.date).rounded(.up)))
                Text(left > 0 ? String(localized: "Sending in \(left)s", table: "Thread") : String(localized: "Sending now", table: "Thread"))
                    .flintText(.body, color: FlintColor.fg3)
            }
        }
    }
}
