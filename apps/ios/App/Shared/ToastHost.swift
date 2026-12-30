import SwiftUI

/// Shows the current toast at the bottom of the screen: full width on iPhone, bottom right on iPad. Put it in an overlay
/// at the app root. Only the toast takes touches; everything else passes through.
struct ToastHost: View {
    let center: ToastCenter
    /// Room for the bar at the bottom of the screen below, so a toast never covers Reply, Search or Compose.
    var clearance: CGFloat = 0
    @Environment(\.horizontalSizeClass) private var sizeClass

    var body: some View {
        ZStack(alignment: sizeClass == .regular ? .bottomTrailing : .bottom) {
            Color.clear.allowsHitTesting(false)
            if let toast = center.current {
                ToastView(toast: toast, undo: { Task { await center.performUndo() } }, dismiss: center.dismiss)
                    .padding(FlintMetrics.Space.s4)
                    .padding(.bottom, clearance)
                    .transition(.opacity.combined(with: .offset(y: 24)))
                    .id(toast.id)
            }
        }
        .flintSpring(value: center.current?.id)
    }
}

struct ToastView: View {
    let toast: ToastCenter.Toast
    let undo: () -> Void
    let dismiss: () -> Void

    var body: some View {
        HStack(spacing: FlintMetrics.Space.s3) {
            if toast.kind == .error {
                FlintIconView(icon: .alert, size: 16, color: FlintColor.danger)
            }
            message
                .flintText(.body)
                .lineLimit(3)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier("toast.message")
            if toast.undo != nil {
                Button(action: undo) {
                    Text("Undo", tableName: "Shared")
                        .flintText(.bodyStrong, color: FlintColor.fg)
                        .frame(minWidth: FlintMetrics.Size.touch, minHeight: FlintMetrics.Size.touch)
                        .contentShape(Rectangle())
                }
                .buttonStyle(FlintPressStyle())
                .accessibilityIdentifier("toast.undo")
            }
        }
        .padding(.leading, FlintMetrics.Space.s4)
        .padding(.trailing, toast.undo == nil ? FlintMetrics.Space.s4 : FlintMetrics.Space.s2)
        .padding(.vertical, FlintMetrics.Space.s1)
        .frame(minHeight: 52)
        .frame(maxWidth: 420)
        .overlay(alignment: .bottom) {
            if let countdown = toast.countdown { SendCountdownBar(countdown: countdown).padding(.horizontal, 1) }
        }
        .background(FlintColor.plane3, in: RoundedRectangle(cornerRadius: FlintMetrics.Radius.card))
        .clipShape(RoundedRectangle(cornerRadius: FlintMetrics.Radius.card))
        .overlay(RoundedRectangle(cornerRadius: FlintMetrics.Radius.card).stroke(FlintColor.lineStrong, lineWidth: 1))
        .shadow(color: .black.opacity(0.12), radius: 16, y: 6)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("toast.root")
        .onTapGesture(perform: dismiss)
    }

    /// The toast text; a send's toast counts down ("Sending in 9s") once a second.
    @ViewBuilder private var message: some View {
        if let countdown = toast.countdown {
            TimelineView(.periodic(from: .now, by: 1)) { context in Text(countdown.message(at: context.date)) }
        } else {
            Text(toast.message)
        }
    }
}
