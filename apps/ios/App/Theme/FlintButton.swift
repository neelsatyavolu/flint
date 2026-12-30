import SwiftUI

/// Buttons. One primary per view, 44 pt tall. `primary` is ink; `send` is the orange one and belongs to Send alone.
/// Disabled is `--fg-4` text on `--active`, never an opacity fade.
struct FlintButtonStyle: ButtonStyle {
    enum Kind: Sendable { case send, primary, ghost }

    var kind: Kind = .primary
    /// As wide as the column it is in.
    var fills = false
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .flintText(.bodyStrong, color: foreground)
            .padding(.horizontal, FlintMetrics.Space.s4)
            .frame(maxWidth: fills ? .infinity : nil, minHeight: FlintMetrics.Size.touch)
            .background(background(pressed: configuration.isPressed), in: shape)
            .overlay { if kind == .ghost { shape.stroke(FlintColor.lineStrong, lineWidth: 1) } }
            .contentShape(shape)
            .flintAnimation(value: configuration.isPressed)
    }

    private var shape: RoundedRectangle { RoundedRectangle(cornerRadius: FlintMetrics.Radius.control) }

    private var foreground: Color {
        guard isEnabled else { return FlintColor.fg4 }
        return switch kind {
        case .send: FlintColor.accentFg
        case .primary: FlintColor.plane1
        case .ghost: FlintColor.fg
        }
    }

    private func background(pressed: Bool) -> Color {
        guard isEnabled else { return kind == .ghost ? .clear : FlintColor.active }
        return switch kind {
        case .send: pressed ? FlintColor.accent.opacity(0.85) : FlintColor.accent
        case .primary: pressed ? FlintColor.fg.opacity(0.85) : FlintColor.fg
        case .ghost: pressed ? FlintColor.active : FlintColor.plane3
        }
    }
}
