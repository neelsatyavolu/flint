import SwiftUI

/// Flat switch: a round 46 by 28 track, ink when on. No glass, no shadow. Settings hides the label and lays
/// out its own row; `showsLabel` puts the label at the leading edge and the switch at the trailing edge, and the whole row
/// toggles, like a system toggle.
struct FlintToggleStyle: ToggleStyle {
    var showsLabel = false

    func makeBody(configuration: Configuration) -> some View {
        Button { configuration.isOn.toggle() } label: {
            HStack(spacing: FlintMetrics.Space.s3) {
                if showsLabel { configuration.label.frame(maxWidth: .infinity, alignment: .leading) }
                track(isOn: configuration.isOn)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityRepresentation { Toggle(isOn: configuration.$isOn) { configuration.label } }
    }

    private func track(isOn: Bool) -> some View {
        ZStack(alignment: isOn ? .trailing : .leading) {
            Capsule().fill(isOn ? FlintColor.fg : FlintColor.lineStrong)
            Circle().fill(isOn ? FlintColor.plane1 : FlintColor.knob)
                .frame(width: 22, height: 22)
                .padding(3)
        }
        .frame(width: 46, height: 28)
        .frame(width: FlintMetrics.Size.touch + 4, height: FlintMetrics.Size.touch)
        .flintSpring(value: isOn)
    }
}
