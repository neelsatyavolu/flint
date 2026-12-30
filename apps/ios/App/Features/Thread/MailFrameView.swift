import FlintModel
import SwiftUI
import WebKit

/// One HTML page of a message in the reader web view. It waits for the content rule lists to compile before loading, and falls
/// back to the plain text when they cannot, so mail never loads without its blockers.
struct MailFrameView: View {
    let html: String
    let message: MessageView
    let appearance: MailAppearance
    let allowImages: Bool
    let vm: ThreadModel
    let identifier: String
    var reportsVerdict = true

    @Environment(AppModel.self) private var app
    @Environment(\.colorScheme) private var scheme
    @State private var rules: RuleState = .loading
    @State private var height: CGFloat
    @State private var sized: Bool

    init(html: String, message: MessageView, appearance: MailAppearance, allowImages: Bool, vm: ThreadModel, identifier: String, reportsVerdict: Bool = true) {
        (self.html, self.message, self.appearance, self.allowImages) = (html, message, appearance, allowImages)
        (self.vm, self.identifier, self.reportsVerdict) = (vm, identifier, reportsVerdict)
        // A message seen before opens at the height it had, so nothing below it moves.
        let known = ReaderHeights.shared[identifier]
        _height = State(initialValue: known ?? 96)
        _sized = State(initialValue: known != nil)
    }

    private enum RuleState {
        case loading
        /// The blockers, and whether they let remote images through. The page is loaded with the same answer.
        case ready([WKContentRuleList], images: Bool)
        case failed
    }

    var body: some View {
        Group {
            switch rules {
            case .loading:
                Color.clear
            case .ready(let lists, let images):
                ReaderWebView(
                    document: document(images: images), ruleLists: lists, loadAttachment: loader, height: measuredHeight,
                    onVerdict: { if reportsVerdict { vm.record(verdict: $0, for: message.id) } },
                    onLink: { href, text in route(href, text) })
                    // The blockers are fixed when a web view is made, so another set needs another one.
                    .id(images)
                    .opacity(sized ? 1 : 0)
                    .animation(.easeOut(duration: 0.16), value: sized)
            case .failed:
                Text(message.text ?? message.snippet).flintText(.prose).textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .frame(height: isFailed ? nil : height)
        .frame(maxWidth: .infinity)
        .task(id: "\(allowImages)-\(blockTrackers)") { await prepare() }
        .accessibilityIdentifier(identifier)
    }

    private var isFailed: Bool {
        if case .failed = rules { return true }
        return false
    }

    private var measuredHeight: Binding<CGFloat> {
        Binding(get: { height }, set: { value in
            height = value
            sized = true
            ReaderHeights.shared[identifier] = value
            if reportsVerdict { vm.recordHeight(of: message.id) }
        })
    }

    private func document(images: Bool) -> ReaderDocument {
        ReaderDocument(
            html: html, appearance: appearance, palette: ReaderPalette.make(dark: scheme == .dark),
            attachmentTypes: Dictionary(message.attachments.map { ($0.id, $0.contentType) }, uniquingKeysWith: { first, _ in first }),
            allowImages: images)
    }

    private var loader: AttachmentSchemeHandler.Loader {
        let service = app.service
        return { id in
            guard let service else { throw URLError(.cancelled) }
            return try await service.attachmentData(id)
        }
    }

    private var blockTrackers: Bool { app.settings?.inbox.blockTrackers ?? true }

    private func prepare() async {
        let endpoint = app.settings?.receipts.endpoint
        if let lists = await ReaderRuleStore.shared.lists(allowImages: allowImages, blockTrackers: blockTrackers, receiptsEndpoint: endpoint) {
            rules = .ready(lists, images: allowImages)
        } else {
            rules = .failed
        }
    }

    private func route(_ href: String, _ text: String) {
        if let address = vm.route(href: href, text: text) { app.startCompose(.new(to: [Address(address: address)])) }
    }
}

/// Page heights of messages opened in this run.
@MainActor
final class ReaderHeights {
    static let shared = ReaderHeights()
    private var known: [String: CGFloat] = [:]

    subscript(_ page: String) -> CGFloat? {
        get { known[page] }
        set {
            if known.count > 500 { known = [:] }
            known[page] = newValue
        }
    }
}
