import FlintModel
import Foundation
import Observation

/// The summary and suggested replies of the open conversation, written on this device.
@MainActor @Observable
final class ThreadAssist {
    private(set) var summary: AssistSummary?
    private(set) var replies: [String] = []

    /// Says what the conversation is at: it changes when a message arrives or a body loads, which asks again.
    struct Key: Hashable {
        let thread: ThreadID
        let newest: MessageRowID?
        let count: Int
        let readable: Bool
        let summarize: Bool
        let suggest: Bool
    }

    private struct Answer {
        var summary: AssistSummary?
        var replies: [String]?
    }

    @ObservationIgnored private static var answers: [Key: Answer] = [:]
    @ObservationIgnored private var thread: ThreadID?

    static func key(_ detail: ThreadDetail?, _ messages: [MessageView], settings: Settings?) -> Key? {
        guard let detail, settings?.ai.enabled ?? true, allowed else { return nil }
        return Key(
            thread: detail.id, newest: messages.last?.id, count: messages.count, readable: messages.allSatisfy(\.isReadable),
            summarize: settings?.ai.autoSummarize ?? true, suggest: settings?.ai.smartReplies ?? true)
    }

    /// The demo mailbox leaves it off, so screenshots and UI tests do not depend on what this device can do.
    private static var allowed: Bool {
        #if DEBUG
        UserDefaults.standard.string(forKey: DemoSeed.argumentKey) == nil || UserDefaults.standard.bool(forKey: "FlintLocalAI")
        #else
        true
        #endif
    }

    func update(_ key: Key?, subject: String, messages: [MessageView], selves: [String]) async {
        if key?.thread != thread {
            summary = nil
            replies = []
            thread = key?.thread
        }
        guard let key, await LocalModel.loadedState() == .ready, !Task.isCancelled else { return }
        var answer = Self.answers[key] ?? Answer()
        if answer.summary != nil || answer.replies != nil {
            summary = answer.summary
            replies = answer.replies ?? []
        }
        guard LocalModel.hasRoom else { return }
        // Someone flicking through mail should not start the model for each one.
        try? await Task.sleep(for: .milliseconds(450))
        guard !Task.isCancelled else { return }
        let wantsSummary = key.summarize && answer.summary == nil && AssistText.deservesSummary(messages)
        let wantsReplies = key.suggest && answer.replies == nil && AssistText.deservesReplies(messages)
        guard wantsSummary || wantsReplies else { return }
        let material = await Task.detached(priority: .utility) { AssistText.material(subject: subject, messages) }.value
        if wantsSummary, let made = await LocalModel.summarize(material, newest: messages.last.map(AssistText.own) ?? "", selves: selves), !Task.isCancelled {
            answer.summary = made
            summary = made
        }
        if wantsReplies, !Task.isCancelled, let made = await LocalModel.replies(material, selves: selves), !Task.isCancelled {
            answer.replies = made
            replies = made
        }
        guard !Task.isCancelled else { return }
        if Self.answers.count > 80 { Self.answers.removeAll() }
        Self.answers[key] = answer
    }
}
