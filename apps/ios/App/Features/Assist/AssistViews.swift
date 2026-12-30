import SwiftUI

/// The summary under the subject. It unfolds when it is ready, and folds to one line when tapped.
struct ThreadSummaryView: View {
    let summary: AssistSummary
    @AppStorage("flint.assist.summaryFolded") private var folded = false

    var body: some View {
        VStack(alignment: .leading, spacing: FlintMetrics.Space.s2) {
            Button { folded.toggle() } label: {
                HStack(spacing: FlintMetrics.Space.s2) {
                    FlintIconView(icon: .sparkles, size: 16, color: FlintColor.fg3)
                    Text("Summary", tableName: "Assist").flintText(.label)
                    Spacer(minLength: 0)
                    FlintIconView(icon: .chevronDown, size: 16, color: FlintColor.fg3).rotationEffect(.degrees(folded ? -90 : 0))
                }
                .frame(minHeight: FlintMetrics.Size.touch)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(folded ? Text("Folded", tableName: "Assist") : Text("Open", tableName: "Assist"))
            .accessibilityIdentifier("thread.summary.toggle")
            if !folded {
                Text(summary.text).flintText(.message).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("thread.summary.text")
                if !summary.actions.isEmpty {
                    VStack(alignment: .leading, spacing: FlintMetrics.Space.s1) {
                        Text("For you to do", tableName: "Assist").flintText(.label)
                        ForEach(summary.actions, id: \.self) { action in
                            HStack(alignment: .firstTextBaseline, spacing: FlintMetrics.Space.s2) {
                                Text(verbatim: "•").flintText(.body, color: FlintColor.fg3).accessibilityHidden(true)
                                Text(action).flintText(.body).fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }
                    .padding(.top, FlintMetrics.Space.s1)
                }
            }
        }
        .padding(.horizontal, FlintMetrics.Space.s4)
        .padding(.bottom, folded ? 0 : FlintMetrics.Space.s4)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(FlintColor.plane0, in: RoundedRectangle(cornerRadius: FlintMetrics.Radius.card))
        .padding(.bottom, FlintMetrics.Space.s4)
        .flintSpring(value: folded)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("thread.summary")
    }
}

/// Suggested replies above the reply bar. A tap opens the composer with the text in it; nothing is sent by itself.
struct QuickRepliesRow: View {
    let replies: [String]
    let onPick: (String) -> Void

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: FlintMetrics.Space.s2) {
                ForEach(replies, id: \.self) { reply in
                    Button { onPick(reply) } label: {
                        Text(reply).flintText(.bodyMedium).lineLimit(1)
                            .padding(.horizontal, FlintMetrics.Space.s4)
                            .frame(minHeight: FlintMetrics.Size.touch)
                            .overlay { Capsule().strokeBorder(FlintColor.lineStrong, lineWidth: 1) }
                            .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, FlintMetrics.Space.s4)
        }
        .scrollIndicators(.hidden)
        .padding(.top, FlintMetrics.Space.s2)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("Suggested replies", tableName: "Assist"))
        .accessibilityIdentifier("thread.quickReplies")
    }
}
