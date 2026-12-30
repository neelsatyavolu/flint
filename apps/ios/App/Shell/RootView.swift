import SwiftUI

/// App root: the launch screen while the service opens, then the shell for the size class, with the toast host and the sheets
/// on top. `-FlintThemeGallery YES` still shows the theme gallery instead.
struct RootView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.horizontalSizeClass) private var sizeClass

    var body: some View {
        Group {
            if FlintDebugFlags.themeGallery() {
                ThemeGallery()
            } else {
                content
            }
        }
        .background(FlintColor.plane1.ignoresSafeArea())
        .background { ViewKeyShortcuts() }
        .background { FindKeyCommand { if model.phase == .ready { model.navigate(to: .search(nil)) } } }
        .overlay { if model.composerPanelRequest != nil { ComposerPanelHost() } }
        .overlay { if model.presented == nil || usesComposerPanel { ToastHost(center: model.toasts, clearance: FlintMetrics.Size.bottomBar) } }
        .sheet(item: sheet) { presented in
            PresentedSheet(presented: presented)
                .presentationBackground(FlintColor.plane1)
                .interactiveDismissDisabled(presented == .onboarding && model.accounts.isEmpty && !model.isDemo)
        }
        .onChange(of: sizeClass, initial: true) { _, size in model.setWide(size == .regular) }
        .onChange(of: model.presented, initial: true) { _, presented in
            // iPad has the sidebar as a column: show it there instead of in a sheet.
            if sizeClass == .regular, presented == .sidebar {
                model.columnVisibility = .all
                model.presented = nil
            }
        }
        .task {
            // The theme gallery is a design check: it opens no mailbox, so onboarding does not cover it.
            guard !FlintDebugFlags.isHostingUnitTests, !FlintDebugFlags.themeGallery() else { return }
            PerfProbe.mark("rootTask")
            await model.bootstrap()
            await model.applyLaunchRoute(LaunchRoute.fromArguments())
        }
    }

    /// iPad writes in the floating bottom-right panel, like the desktop; iPhone uses the sheet. The panel stays up while a
    /// thread, search or settings opens (`AppModel.composerPanelRequest`).
    private var usesComposerPanel: Bool {
        guard model.isWide, case .compose = model.presented else { return false }
        return true
    }

    /// The shell's sheet: everything in `presented` except what iPad shows in place (the composer panel, the sidebar column).
    private var sheet: Binding<Presented?> {
        Binding(
            get: { usesComposerPanel || (model.isWide && model.presented == .sidebar) ? nil : model.presented },
            set: { model.presented = $0 })
    }

    @ViewBuilder private var content: some View {
        switch model.phase {
        case .launching:
            LaunchView()
        case .failed(let message):
            FlintEmptyState(icon: .alert, title: String(localized: "Flint couldn't start", table: "Shell"), message: message, actionTitle: String(localized: "Try again", table: "Shell"), identifier: "shell.failed") {
                Task { await model.bootstrap() }
            }
        case .ready:
            if sizeClass == .regular { PadShell() } else { PhoneShell() }
        }
    }
}

/// The Flint mark on the plane while the service opens.
struct LaunchView: View {
    var body: some View {
        ReaderEmptyView().accessibilityIdentifier("shell.launching")
    }
}

/// The Flint mark at 96 pt in `--fg-4` on the reader plane, nothing else (DESIGN.md "Reader, empty state").
struct ReaderEmptyView: View {
    var body: some View {
        ZStack {
            FlintColor.plane2.ignoresSafeArea()
            FlintMark().frame(width: 96, height: 96)
        }
        .accessibilityIdentifier("shell.empty")
    }
}

/// The Flint mark: an F struck from three pieces of flint, the short one lit when `spark` is set. The app icon has the same shapes.
struct FlintMark: View {
    var color: Color = FlintColor.fg4
    var spark: Color?

    var body: some View {
        ZStack {
            piece([(330, 300), (716, 300), (640, 416), (446, 416)], color)
            piece([(330, 356), (440, 470), (440, 724), (330, 770)], color)
            piece([(492, 486), (640, 486), (580, 590), (492, 590)], spark ?? color)
        }
        .aspectRatio(1, contentMode: .fit)
        .accessibilityHidden(true)
    }

    private func piece(_ points: [(CGFloat, CGFloat)], _ color: Color) -> some View {
        Canvas { context, size in
            let scale = size.width / 512
            var path = Path()
            path.addLines(points.map { CGPoint(x: ($0.0 - 267) * scale, y: ($0.1 - 279) * scale) })
            path.closeSubpath()
            context.fill(path, with: .color(color))
            context.stroke(path, with: .color(color), style: StrokeStyle(lineWidth: 22 * scale, lineJoin: .round))
        }
    }
}
