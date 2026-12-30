import FlintModel
import SwiftUI

/// The conversation: subject, the messages as one page with a hairline between them (older ones
/// folded), sends waiting in their undo window, and the reply bar.
/// Third column on iPad, pushed on iPhone; it reads `model.openThread`.
struct ThreadRoot: View {
    @Environment(AppModel.self) private var model
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var vm = ThreadModel()
    @State private var assist = ThreadAssist()
    @State private var error: (any Error)?
    @State private var previewURL: URL?
    @State private var confirmUnsubscribe: MessageView?
    @State private var showsEarlier = false
    /// The attachment being downloaded for Quick Look.
    @State private var opening: Int?
    /// False while a conversation with several open messages finds its place, so it never opens at one spot and jumps to another.
    @State private var placed = false

    var body: some View {
        VStack(spacing: 0) {
            bar
            if let error { ErrorBanner(error: error, identifier: "thread.error") }
            if let detail = vm.detail { content(detail).opacity(placed ? 1 : 0).animation(.easeOut(duration: 0.14), value: placed) } else { DelayedAppear { ThreadSkeleton() } }
            if let target = ThreadLogic.replyTarget(vm.messages) {
                VStack(spacing: 0) {
                    if !assist.replies.isEmpty {
                        QuickRepliesRow(replies: assist.replies) { model.startCompose(ThreadLogic.quickReply($0, to: target, selfAddresses: selfAddresses)) }
                            .transition(.opacity)
                    }
                    ReplyDock(target: target, selfAddresses: selfAddresses, onCompose: compose)
                }
                .flintSpring(value: assist.replies)
            }
        }
        .background(FlintColor.plane1)
        .task(id: model.openThread) { await watch() }
        .task(id: model.openThread) { if let id = model.openThread { await vm.watchQueued(model, threadId: id) } }
        .task(id: assistKey) { await assist.update(assistKey, subject: vm.detail?.subject ?? "", messages: vm.messages, selves: selfAddresses) }
        .onChange(of: previewURL) { _, url in
            // Quick Look comes from the lazily loaded web framework (LazyWeb), which presents it itself.
            guard let url else { return }
            LazyWeb.preview(url)
            previewURL = nil
        }
        .sheet(isPresented: safariBinding) { if let url = vm.safariURL { SafariView(url: url).ignoresSafeArea() } }
        .alert(item: $vm.linkPrompt, content: linkAlert)
        .confirmationDialog(unsubscribeTitle, isPresented: unsubscribeBinding, titleVisibility: .visible, presenting: confirmUnsubscribe) { message in
            Button(String(localized: "Unsubscribe", table: "Thread")) { Task { await unsubscribe(message) } }
            Button(String(localized: "Cancel", table: "Thread"), role: .cancel) {}
        } message: { message in
            if let info = message.unsubscribe { Text(ThreadLogic.unsubscribeExplanation(info)) }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("thread.root")
    }

    // MARK: Bar

    private var bar: some View {
        FlintBar(
            title: "",
            leading: {
                if sizeClass != .regular {
                    FlintIconButton(icon: .arrowLeft, label: String(localized: "Back", table: "Thread"), identifier: "thread.back") { model.navigate(to: .dismiss) }
                }
            },
            trailing: {
                if let detail = vm.detail {
                    ThreadToolbar(
                        detail: detail, leavesInbox: ThreadLogic.leavesInbox(place: detail.place, selection: model.mailbox),
                        inSpam: ThreadLogic.inSpam(place: detail.place, selection: model.mailbox),
                        sender: vm.messages.last { !$0.isFromMe }?.from.first)
                }
            })
    }

    // MARK: Content

    private func content(_ detail: ThreadDetail) -> some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(spacing: 0) {
                    ThreadHeaderView(
                        detail: detail, accounts: model.accounts, unsubscribeFrom: vm.messages.last { $0.unsubscribe != nil },
                        onUnsubscribe: { confirmUnsubscribe = vm.messages.last { $0.unsubscribe != nil } })
                    if let summary = assist.summary { ThreadSummaryView(summary: summary).transition(.opacity) }
                    let folded = showsEarlier ? 0 : ThreadLogic.foldedCount(vm.messages.map(\.id), expanded: vm.expanded)
                    if folded > 0 { EarlierMessagesRow(count: folded) { showsEarlier = true } }
                    ForEach(vm.messages.dropFirst(folded)) { message in
                        if vm.expanded.contains(message.id) { card(message) } else { CollapsedMessageRow(message: message, vm: vm) }
                    }
                    ForEach(vm.queued) { reply in
                        QueuedReplyCard(reply: reply) { Task { await model.undoSend(scheduledId: reply.id) } }
                    }
                }
                .padding(.horizontal, FlintMetrics.Size.gutter)
                .padding(.bottom, FlintMetrics.Space.s6)
                .frame(maxWidth: 808)
                .frame(maxWidth: .infinity)
            }
            .flintSpring(value: showsEarlier)
            .flintSpring(value: assist.summary)
            .flintSpring(value: vm.expanded)
            .accessibilityIdentifier("thread.scroll")
            .task(id: detail.id) { await showNewest(proxy, detail) }
        }
    }

    private func card(_ message: MessageView) -> some View {
        MessageCardView(
            message: message, vm: vm, selfAddresses: selfAddresses, opening: opening, onCompose: compose,
            onOpenAttachment: { attachment in Task { await open(attachment) } },
            onShareAttachments: { attachments in Task { await share(attachments) } },
            onUnsubscribe: { confirmUnsubscribe = $0 },
            onBlock: { address in Task { await model.blockSender(address) } },
            onMarkUnread: { Task { _ = await model.markRead([message.threadId], read: false) } })
            .id(message.id)
    }

    // MARK: Behaviour

    private var assistKey: ThreadAssist.Key? { ThreadAssist.key(vm.detail, vm.messages, settings: model.settings) }

    private var selfAddresses: [String] { model.accounts.flatMap { [$0.email] + $0.aliases } }

    private func compose(_ mode: ComposeMode, _ message: MessageView) {
        model.startCompose(ThreadLogic.draftInit(mode, messageId: message.id))
    }

    private func watch() async {
        // Going back: the conversation stays drawn while it slides away.
        guard let id = model.openThread else { return }
        vm.reset()
        error = nil
        showsEarlier = false
        placed = false
        var scheduledRead = false
        do {
            for try await value in model.threadStream(id) {
                vm.apply(value)
                if !scheduledRead { scheduledRead = true; Task { await markReadIfNeeded(value) } }
            }
        } catch { self.error = error }
    }

    /// Marks the conversation read after it opens, as `settings.inbox.markReadOnOpen` says.
    private func markReadIfNeeded(_ detail: ThreadDetail) async {
        guard detail.messages.contains(where: { !$0.seen }) else { return }
        switch model.settings?.inbox.markReadOnOpen ?? .instant {
        case .never: return
        case .delay: try? await Task.sleep(for: .milliseconds(1500))
        case .instant: break
        }
        guard !Task.isCancelled, model.openThread == detail.id else { return }
        _ = await model.markRead([detail.id], read: true)
    }

    /// Opens on the newest message when several are open above it.
    private func showNewest(_ proxy: ScrollViewProxy, _ detail: ThreadDetail) async {
        defer { placed = true }
        guard vm.expanded.count > 1, let last = detail.messages.last else { return }
        for _ in 0..<40 where !vm.isLaidOut { try? await Task.sleep(for: .milliseconds(16)) }
        proxy.scrollTo(last.id, anchor: .top)
    }

    private func open(_ attachment: AttachmentInfo) async {
        guard opening == nil else { return }
        opening = attachment.id
        defer { opening = nil }
        do { previewURL = try await model.attachmentFile(attachment.id) } catch {
            model.toasts.show(String(localized: "Couldn't open that file. Try again.", table: "Thread"), kind: .error)
        }
    }

    private func share(_ attachments: [AttachmentInfo]) async {
        guard opening == nil else { return }
        defer { opening = nil }
        do {
            var files: [URL] = []
            for attachment in attachments {
                opening = attachment.id
                files.append(try await model.attachmentFile(attachment.id))
            }
            ShareSheet.present(files)
        } catch {
            model.toasts.show(String(localized: "Couldn't get every file. Try again.", table: "Thread"), kind: .error)
        }
    }

    private func unsubscribe(_ message: MessageView) async {
        guard let method = await model.unsubscribe(messageId: message.id) else { return }
        switch method {
        case .browser(let url): vm.showInBrowser(url)
        case .oneClick: model.toasts.show(String(localized: "Unsubscribed", table: "Thread"))
        case .mailto: model.toasts.show(String(localized: "Sent an unsubscribe email", table: "Thread"))
        }
    }

    // MARK: Presentation

    private var safariBinding: Binding<Bool> {
        Binding(get: { vm.safariURL != nil }, set: { if !$0 { vm.safariURL = nil } })
    }

    private var unsubscribeBinding: Binding<Bool> {
        Binding(get: { confirmUnsubscribe != nil }, set: { if !$0 { confirmUnsubscribe = nil } })
    }

    private var unsubscribeTitle: String {
        let name = confirmUnsubscribe?.from.first.map(FlintFormat.displayName) ?? String(localized: "this sender", table: "Thread")
        return String(localized: "Unsubscribe from \(name)?", table: "Thread")
    }

    private func linkAlert(_ prompt: LinkPrompt) -> Alert {
        Alert(
            title: Text(String(localized: "Open this link?", table: "Thread")),
            message: Text(String(localized: "The text says \(prompt.shown), but the link goes to \(prompt.url.host ?? prompt.url.absoluteString).", table: "Thread")),
            primaryButton: .default(Text(String(localized: "Open", table: "Thread"))) { vm.confirmLink() },
            secondaryButton: .cancel(Text(String(localized: "Cancel", table: "Thread"))) { vm.linkPrompt = nil })
    }
}
