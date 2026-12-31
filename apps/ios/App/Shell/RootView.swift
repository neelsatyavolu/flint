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
            FlintEmptyState(icon: .alert, title: String(localized: "Penfold couldn't start", table: "Shell"), message: message, actionTitle: String(localized: "Try again", table: "Shell"), identifier: "shell.failed") {
                Task { await model.bootstrap() }
            }
        case .ready:
            if sizeClass == .regular { PadShell() } else { PhoneShell() }
        }
    }
}

/// The Penfold mark on the plane while the service opens.
struct LaunchView: View {
    var body: some View {
        ReaderEmptyView().accessibilityIdentifier("shell.launching")
    }
}

/// The Penfold mark at 96 pt in `--fg-4` on the reader plane, nothing else (DESIGN.md "Reader, empty state").
struct ReaderEmptyView: View {
    var body: some View {
        ZStack {
            FlintColor.plane2.ignoresSafeArea()
            FlintMark().frame(width: 96, height: 96)
        }
        .accessibilityIdentifier("shell.empty")
    }
}

/// The Penfold mark: an envelope whose flap is a pen nib, the nib lit when `spark` is set. The app icon has the same shapes.
struct FlintMark: View {
    var color: Color = FlintColor.fg4
    var spark: Color?

    var body: some View {
        Canvas { context, size in
            context.scaleBy(x: size.width / 512, y: size.width / 512)
            let flap = Self.flap
            context.clip(to: Path(roundedRect: CGRect(x: 56, y: 96, width: 400, height: 320), cornerRadius: 64))
            context.drawLayer { layer in
                layer.fill(Path(CGRect(x: 56, y: 96, width: 400, height: 320)), with: .color(color))
                layer.blendMode = .clear
                layer.fill(flap, with: .color(.black))
                layer.stroke(flap, with: .color(.black), style: StrokeStyle(lineWidth: 30, lineJoin: .round))
            }
            context.drawLayer { layer in
                layer.fill(flap, with: .color(spark ?? color))
                layer.blendMode = .clear
                layer.fill(Path(ellipseIn: CGRect(x: 230, y: 172, width: 52, height: 52)), with: .color(.black))
                layer.fill(Path(CGRect(x: 248.5, y: 198, width: 15, height: 162)), with: .color(.black))
            }
        }
        .aspectRatio(1, contentMode: .fit)
        .accessibilityHidden(true)
    }

    private static let flap = Path { p in
        p.move(to: CGPoint(x: 0, y: 0))
        p.addLine(to: CGPoint(x: 512, y: 0))
        p.addLine(to: CGPoint(x: 512, y: 96))
        p.addLine(to: CGPoint(x: 404, y: 166))
        p.addCurve(to: CGPoint(x: 366, y: 204), control1: CGPoint(x: 388, y: 177), control2: CGPoint(x: 378, y: 188))
        p.addCurve(to: CGPoint(x: 264, y: 333), control1: CGPoint(x: 336, y: 246), control2: CGPoint(x: 302, y: 292))
        p.addQuadCurve(to: CGPoint(x: 248, y: 333), control: CGPoint(x: 256, y: 341))
        p.addCurve(to: CGPoint(x: 146, y: 204), control1: CGPoint(x: 210, y: 292), control2: CGPoint(x: 176, y: 246))
        p.addCurve(to: CGPoint(x: 108, y: 166), control1: CGPoint(x: 134, y: 188), control2: CGPoint(x: 124, y: 177))
        p.addLine(to: CGPoint(x: 0, y: 96))
        p.closeSubpath()
    }
}
