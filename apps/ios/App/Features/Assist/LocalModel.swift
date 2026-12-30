import Foundation

/// The language model built into iOS (Apple Intelligence), reached through the lazily loaded framework
/// (`LazyWeb/LocalModelBridge.swift`) so it costs nothing at launch. Nothing it reads leaves the device.
enum LocalModel {
    enum State: String { case ready, off, downloading, unsupported }

    /// Off the main thread: the first call may load the framework.
    nonisolated static func loadedState() async -> State {
        await Task.detached(priority: .utility) {
            let name = LazyWeb.loadedClass()?.perform(NSSelectorFromString("modelState"))?.takeUnretainedValue() as? String
            return name.flatMap(State.init) ?? .unsupported
        }.value
    }

    /// Answers wait while the phone is saving power or running hot.
    static var hasRoom: Bool {
        let info = ProcessInfo.processInfo
        return !info.isLowPowerModeEnabled && info.thermalState != .serious && info.thermalState != .critical
    }

    @MainActor
    static func summarize(_ mail: String, newest: String, selves: [String]) async -> AssistSummary? {
        guard let answer = await ask("summary", rules: AssistPrompt.summary(selves: selves), mail: mail),
            !answer.summary.isEmpty else { return nil }
        return AssistText.summary(text: answer.summary, ask: answer.ask, newest: newest, actions: answer.actions)
    }

    @MainActor
    static func replies(_ mail: String, selves: [String]) async -> [String]? {
        await ask("replies", rules: AssistPrompt.replies(selves: selves), mail: mail).map { AssistText.replies($0.replies) }
    }

    /// The system translation sheet over the current screen.
    @MainActor
    static func presentTranslation(_ text: String) {
        _ = LazyWeb.loadedClass()?.perform(NSSelectorFromString("presentTranslation:"), with: text as NSString)
    }

    private struct Answer: Sendable {
        let summary, ask: String
        let actions, replies: [String]
    }

    @MainActor
    private static func ask(_ kind: String, rules: String, mail: String) async -> Answer? {
        guard let bridge = LazyWeb.loadedClass() else { return nil }
        let id = UUID().uuidString
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                let completion: @convention(block) (NSDictionary?) -> Void = { fields in
                    continuation.resume(returning: fields.map {
                        Answer(
                            summary: $0["summary"] as? String ?? "", ask: $0["ask"] as? String ?? "",
                            actions: $0["actions"] as? [String] ?? [], replies: $0["replies"] as? [String] ?? [])
                    })
                }
                let request: NSDictionary = ["id": id, "kind": kind, "rules": rules, "mail": mail]
                _ = bridge.perform(NSSelectorFromString("askModel:completion:"), with: request, with: unsafeBitCast(completion, to: AnyObject.self))
            }
        } onCancel: {
            Task { @MainActor in _ = LazyWeb.loadedClass()?.perform(NSSelectorFromString("cancelModel:"), with: id as NSString) }
        }
    }
}
