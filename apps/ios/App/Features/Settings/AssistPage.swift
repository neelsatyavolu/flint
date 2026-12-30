import FlintModel
import SwiftUI

/// Summaries and suggested replies, written by the model built into iOS.
struct AssistPage: View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var phase
    @State private var state = LocalModel.State.downloading

    private var on: Bool { model.settings?.ai.enabled ?? true }

    var body: some View {
        SettingsPage(title: sl("AI"), identifier: "assist") {
            SettingsGroup(title: sl("On this device"), note: note) {
                SettingsToggleRow(
                    icon: .sparkles, title: sl("Use AI"), isOn: model.boolSetting({ $0.ai.enabled }, section: "ai", key: "enabled"),
                    identifier: "settings.assist.enabled", disabled: state == .unsupported)
                SettingsToggleRow(
                    title: sl("Summaries"), detail: sl("Shown above long mail and conversations with several messages."),
                    isOn: model.boolSetting({ $0.ai.autoSummarize }, section: "ai", key: "autoSummarize"),
                    identifier: "settings.assist.summaries", disabled: !on || state == .unsupported)
                SettingsToggleRow(
                    title: sl("Suggested replies"), detail: sl("Short answers above the reply bar. A tap opens the draft; nothing is sent by itself."),
                    isOn: model.boolSetting({ $0.ai.smartReplies }, section: "ai", key: "smartReplies"),
                    identifier: "settings.assist.replies", disabled: !on || state == .unsupported)
            }
        }
        .task(id: phase) { state = await LocalModel.loadedState() }
    }

    private var note: String {
        switch state {
        case .ready: sl("Uses the model built into iOS. Your mail never leaves this device for it, and it pauses in Low Power Mode.")
        case .off: sl("Turn on Apple Intelligence in the iOS Settings app to use this. Your mail never leaves this device for it.")
        case .downloading: sl("iOS is still downloading its model. This starts working by itself when that is done.")
        case .unsupported: sl("This device doesn't support Apple Intelligence, which writes these.")
        }
    }
}
