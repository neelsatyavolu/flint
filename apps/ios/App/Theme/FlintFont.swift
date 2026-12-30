import SwiftUI
import UIKit

/// Type roles from DESIGN.md sections 3 and 10: one face, Geist, at phone sizes. Geist Mono is only for codes people copy.
/// Every role scales with Dynamic Type relative to a system text style.
enum FlintFontRole: CaseIterable, Sendable {
    case body, bodyMedium, bodyStrong, sender, senderRead, display, pane, title, subject, compose, data, label, prose, message, code

    enum Face: String, CaseIterable, Sendable {
        case geistRegular = "Geist-Regular"
        case geistMedium = "Geist-Medium"
        case geistSemiBold = "Geist-SemiBold"
        case monoMedium = "GeistMono-Medium"
    }

    var face: Face {
        switch self {
        case .body, .message, .data, .prose: .geistRegular
        case .bodyMedium, .senderRead, .label: .geistMedium
        case .bodyStrong, .sender, .display, .pane, .title, .subject, .compose: .geistSemiBold
        case .code: .monoMedium
        }
    }

    var size: CGFloat {
        switch self {
        case .body, .bodyMedium, .bodyStrong: 15
        case .sender, .senderRead, .prose, .message: 16
        case .title, .code: 17
        case .compose: 20
        case .pane, .subject: 24
        case .display: 30
        case .data, .label: 13
        }
    }

    /// Line height in points.
    var lineHeight: CGFloat {
        switch self {
        case .body, .bodyMedium, .bodyStrong: 21
        case .sender, .senderRead: 22
        case .title, .message, .prose, .code: 24
        case .compose: 26
        case .pane, .subject: 30
        case .display: 36
        case .data, .label: 18
        }
    }

    var textStyle: Font.TextStyle {
        switch self {
        case .display: .largeTitle
        case .pane, .subject: .title2
        case .compose: .title3
        case .title: .headline
        case .data, .label: .footnote
        default: .body
        }
    }

    /// Times, counts and the numerals of UI text line up in columns.
    var usesTabularDigits: Bool { true }

    var font: Font { .custom(face.rawValue, size: size, relativeTo: textStyle) }

    /// Extra line spacing so the rendered line box matches `lineHeight` at the default text size.
    fileprivate var extraLineSpacing: CGFloat {
        let natural = UIFont(name: face.rawValue, size: size)?.lineHeight ?? size * 1.2
        return max(0, lineHeight - natural)
    }
}

extension View {
    /// Font and line height for a role. Labels are sentence case and untracked (DESIGN.md section 3). Color is separate: pass one, or inherit.
    func flintText(_ role: FlintFontRole, color: Color? = nil) -> some View {
        modifier(FlintTextModifier(role: role, color: color))
    }
}

private struct FlintTextModifier: ViewModifier {
    let role: FlintFontRole
    let color: Color?
    @ScaledMetric private var lineSpacing: CGFloat

    init(role: FlintFontRole, color: Color?) {
        self.role = role
        self.color = color
        _lineSpacing = ScaledMetric(wrappedValue: role.extraLineSpacing, relativeTo: role.textStyle)
    }

    func body(content: Content) -> some View {
        content
            .font(role.font)
            .monospacedDigit()
            .lineSpacing(lineSpacing)
            .foregroundStyle(color ?? (role == .label ? FlintColor.fg3 : FlintColor.fg))
    }
}
