import SwiftUI

/// Placeholder rows for a list that is loading. Same geometry as `FlintRow`, static, no spinner.
struct SkeletonRows: View {
    var count = 8
    var density: FlintRow.Density = .comfortable

    var body: some View {
        VStack(spacing: 0) {
            ForEach(0..<count, id: \.self) { _ in FlintSkeletonRow(density: density) }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("Loading", tableName: "Shared"))
        .accessibilityIdentifier("shared.skeleton")
    }
}

/// Shows its content only when a wait is long enough to notice, so a quick load never flashes a skeleton.
struct DelayedAppear<Content: View>: View {
    @ViewBuilder let content: Content
    @State private var visible = false

    var body: some View {
        content
            .opacity(visible ? 1 : 0)
            .task {
                try? await Task.sleep(for: .milliseconds(180))
                withAnimation(.easeOut(duration: 0.15)) { visible = true }
            }
    }
}
