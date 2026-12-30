import UIKit

/// The light tap an action gives when it is done. The system setting for haptics applies.
@MainActor
enum Haptics {
    static func tap() { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
}
