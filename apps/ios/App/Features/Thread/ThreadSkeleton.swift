import SwiftUI

/// The shape of a conversation while it is read.
struct ThreadSkeleton: View {
    var body: some View {
        VStack(alignment: .leading, spacing: FlintMetrics.Space.s4) {
            bar(0.72, height: 22)
            HStack(spacing: FlintMetrics.Space.s3) {
                Circle().fill(FlintColor.active).frame(width: 32, height: 32)
                bar(0.4, height: 12)
            }
            ForEach([0.9, 0.96, 0.6], id: \.self) { bar($0, height: 12) }
            Spacer(minLength: 0)
        }
        .padding(FlintMetrics.Size.gutter)
        .frame(maxWidth: 808, maxHeight: .infinity, alignment: .topLeading)
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(String(localized: "Loading conversation", table: "Thread"))
    }

    private func bar(_ width: CGFloat, height: CGFloat) -> some View {
        GeometryReader { proxy in
            RoundedRectangle(cornerRadius: 3).fill(FlintColor.active).frame(width: proxy.size.width * width)
        }
        .frame(height: height)
    }
}
