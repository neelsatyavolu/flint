import SwiftUI

/// Spacing, radius and motion from DESIGN.md sections 4 and 7.
enum FlintMetrics {
    /// 4px grid: 4, 8, 12, 16, 20, 24, 32, 48.
    enum Space {
        static let s1: CGFloat = 4
        static let s2: CGFloat = 8
        static let s3: CGFloat = 12
        static let s4: CGFloat = 16
        static let s5: CGFloat = 20
        static let s6: CGFloat = 24
        static let s8: CGFloat = 32
        static let s12: CGFloat = 48
    }

    /// Larger than the desktop's 7 and 12: controls are taller here.
    enum Radius {
        static let control: CGFloat = 10
        static let card: CGFloat = 14
    }

    enum Size {
        /// Touch targets are 44pt on iOS even where desktop controls are 28 or 32.
        static let touch: CGFloat = 44
        static let bar: CGFloat = 52
        /// The bar at the bottom of the list (Search, Compose) and of a conversation (Reply).
        static let bottomBar: CGFloat = 64
        static let rowComfortable: CGFloat = 68
        static let rowCompact: CGFloat = 54
        static let hairline: CGFloat = 1
        /// Left and right edge of every screen. The unread dot sits inside it.
        static let gutter: CGFloat = 20
    }

    /// 150 ms for press and focus. Anything that moves uses the one spring. Nothing moves under Reduce Motion.
    enum Motion {
        static let fast = 0.15
        static let panel = 0.42
        static let spring = Animation.spring(duration: panel, bounce: 0.12)
    }
}

extension View {
    /// Applies `animation` unless Reduce Motion is on.
    func flintAnimation<V: Equatable>(_ duration: Double = FlintMetrics.Motion.fast, value: V) -> some View {
        modifier(FlintAnimationModifier(animation: .timingCurve(0.2, 0, 0, 1, duration: duration), value: value))
    }

    /// The shared spring, for things that move or change size. Still under Reduce Motion.
    func flintSpring<V: Equatable>(value: V) -> some View {
        modifier(FlintAnimationModifier(animation: FlintMetrics.Motion.spring, value: value))
    }
}

private struct FlintAnimationModifier<V: Equatable>: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let animation: Animation
    let value: V

    func body(content: Content) -> some View {
        content.animation(reduceMotion ? nil : animation, value: value)
    }
}
