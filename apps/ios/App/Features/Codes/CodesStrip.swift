import FlintModel
import SwiftUI

/// Codes from the last ten minutes, under the inbox title. One tap copies the code and marks it used. The strip takes no room when
/// there is nothing to show, and re-checks every 15 seconds so an expired code disappears by itself.
struct CodesStrip: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        TimelineView(.periodic(from: .now, by: 15)) { context in
            let nowMs = Int(context.date.timeIntervalSince1970 * 1000)
            let shown = CodesLogic.visible(model.codes, nowMs: nowMs)
            if !shown.isEmpty, model.settings?.codes.enabled ?? true {
                VStack(spacing: 0) {
                    ForEach(shown) { code in
                        CodeRow(code: code, nowMs: nowMs) { Task { await model.copyCode(code) } }
                    }
                }
                .background(FlintColor.plane0, in: RoundedRectangle(cornerRadius: FlintMetrics.Radius.card))
                .padding(.horizontal, FlintMetrics.Space.s3)
                .padding(.vertical, FlintMetrics.Space.s1)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("codes.strip")
            }
        }
    }
}

private struct CodeRow: View {
    let code: VerificationCode
    let nowMs: EpochMs
    let copy: () -> Void

    var body: some View {
        Button(action: copy) {
            HStack(spacing: FlintMetrics.Space.s3) {
                VStack(alignment: .leading, spacing: 0) {
                    Text(code.service.isEmpty ? code.senderDomain : code.service)
                        .flintText(.bodyMedium)
                    Text(CodesLogic.remaining(code, nowMs: nowMs)).flintText(.data, color: FlintColor.fg3)
                }
                Spacer(minLength: FlintMetrics.Space.s2)
                Text(CodesLogic.display(code.code))
                    .flintText(.code, color: code.used ? FlintColor.fg3 : FlintColor.fg)
                    .accessibilityHidden(true)
                FlintIconView(icon: .copy, size: 18, color: FlintColor.fg)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, FlintMetrics.Space.s3)
            .padding(.vertical, FlintMetrics.Space.s2)
            .frame(minHeight: FlintMetrics.Size.touch)
            .contentShape(Rectangle())
        }
        .buttonStyle(FlintPressStyle(radius: FlintMetrics.Radius.card))
        .accessibilityLabel(String(localized: "Copy \(code.service) code", table: "Codes"))
        .accessibilityValue(code.code.map(String.init).joined(separator: " "))
        .accessibilityIdentifier("codes.copy.\(code.id)")
    }
}
