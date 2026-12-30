import FoundationModels
import SwiftUI
import Translation
import UIKit

/// The language model built into iOS (Apple Intelligence) and the system translation sheet. Kept here for the same reason as
/// Safari: the app reaches them by selector and pays for their frameworks only when they are used.
@Generable
private struct SummaryAnswer {
    @Guide(description: "1 to 3 short sentences") var summary: String
    @Guide(description: "The exact words of the newest message that ask the user for something, or \"nothing\"") var ask: String
    @Guide(description: "What the user still has to do", .maximumCount(4)) var actions: [String]
}

@Generable
private struct RepliesAnswer {
    @Guide(description: "Replies the user could send", .maximumCount(3)) var replies: [String]
}

extension LazyWeb {
    @MainActor private static var running: [String: Task<Void, Never>] = [:]

    /// Mail can be about anything, and these tasks only restate it.
    private nonisolated static var model: SystemLanguageModel { SystemLanguageModel(guardrails: .permissiveContentTransformations) }

    /// "ready", "off" (Apple Intelligence is turned off), "downloading" or "unsupported".
    @objc(modelState)
    public nonisolated static func modelState() -> NSString {
        switch model.availability {
        case .available: "ready"
        case .unavailable(.appleIntelligenceNotEnabled): "off"
        case .unavailable(.modelNotReady): "downloading"
        case .unavailable: "unsupported"
        }
    }

    /// `request` holds `id`, `kind` ("summary" or "replies"), `rules` and `mail`. The answer's fields come back by name; nil means
    /// no answer. The session ends with the answer, so the system can unload the model.
    @MainActor @objc(askModel:completion:)
    public static func askModel(_ request: NSDictionary, completion: @escaping @convention(block) (NSDictionary?) -> Void) {
        guard let id = request["id"] as? String, let rules = request["rules"] as? String, let mail = request["mail"] as? String else { return completion(nil) }
        let summary = request["kind"] as? String == "summary"
        running[id] = Task { @MainActor in
            defer { running[id] = nil }
            let session = LanguageModelSession(model: model, instructions: rules)
            let options = GenerationOptions(temperature: 0.2)
            do {
                if summary {
                    let answer = try await session.respond(to: mail, generating: SummaryAnswer.self, options: options).content
                    completion(["summary": answer.summary, "ask": answer.ask, "actions": answer.actions])
                } else {
                    completion(["replies": try await session.respond(to: mail, generating: RepliesAnswer.self, options: options).content.replies])
                }
            } catch {
                completion(nil)
            }
        }
    }

    @MainActor @objc(cancelModel:)
    public static func cancelModel(_ id: NSString) { running[id as String]?.cancel() }

    /// The system translation sheet, which works on this device.
    @MainActor @objc(presentTranslation:)
    public static func presentTranslation(_ text: NSString) {
        guard let top = topController() else { return }
        let host = UIHostingController(rootView: TranslationHost(text: text as String))
        host.rootView.onClose = { [weak host] in
            host?.willMove(toParent: nil)
            host?.view.removeFromSuperview()
            host?.removeFromParent()
        }
        host.view.backgroundColor = .clear
        host.view.isUserInteractionEnabled = false
        host.view.frame = CGRect(x: top.view.bounds.midX, y: top.view.bounds.midY, width: 1, height: 1)
        top.addChild(host)
        top.view.addSubview(host.view)
        host.didMove(toParent: top)
    }
}

private struct TranslationHost: View {
    let text: String
    var onClose: () -> Void = {}
    @State private var shown = false

    var body: some View {
        Color.clear
            .translationPresentation(isPresented: $shown, text: text)
            .onAppear { shown = true }
            .onChange(of: shown) { if !shown { onClose() } }
    }
}
