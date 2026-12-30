import SwiftUI

/// A settings page: an opaque bar with a back button, a title, and a scrolling body. The shell hides the system bar.
struct SettingsPage<Content: View, Trailing: View>: View {
    let title: String
    let identifier: String
    var showsBack = true
    /// There are changes that leaving would lose: Back asks first.
    var unsaved = false
    @ViewBuilder var trailing: Trailing
    @ViewBuilder var content: Content
    @Environment(\.dismiss) private var dismiss
    @State private var asksToLeave = false

    var body: some View {
        VStack(spacing: 0) {
            FlintBar(
                title: title,
                leading: {
                    if showsBack {
                        FlintIconButton(icon: .arrowLeft, label: sl("Back"), identifier: "settings.back") { if unsaved { asksToLeave = true } else { dismiss() } }
                    }
                },
                trailing: { trailing })
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    content
                }
                .padding(.bottom, FlintMetrics.Space.s12)
                .frame(maxWidth: 640, alignment: .leading)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .background(FlintColor.plane1.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        .interactiveDismissDisabled(unsaved)
        .alert(sl("Discard your changes?"), isPresented: $asksToLeave) {
            Button(sl("Keep editing"), role: .cancel) {}
            Button(sl("Discard"), role: .destructive) { dismiss() }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("settings.\(identifier).root")
    }
}

extension SettingsPage where Trailing == EmptyView {
    init(title: String, identifier: String, showsBack: Bool = true, unsaved: Bool = false, @ViewBuilder content: () -> Content) {
        self.init(title: title, identifier: identifier, showsBack: showsBack, unsaved: unsaved, trailing: { EmptyView() }, content: content)
    }
}

/// A group label with an optional line of explanation under it.
struct SettingsGroup<Content: View>: View {
    let title: String
    var note: String?
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(title)
                .flintText(.label)
                .accessibilityAddTraits(.isHeader)
                .padding(.horizontal, FlintMetrics.Size.gutter)
                .padding(.top, FlintMetrics.Space.s6)
                .padding(.bottom, note == nil ? FlintMetrics.Space.s2 : FlintMetrics.Space.s1)
            if let note {
                Text(note)
                    .flintText(.body, color: FlintColor.fg3)
                    .padding(.horizontal, FlintMetrics.Size.gutter)
                    .padding(.bottom, FlintMetrics.Space.s2)
            }
            Group(subviews: content) { rows in
                ForEach(rows) { row in
                    row
                    if row.id != rows.last?.id { FlintHairline().padding(.leading, FlintMetrics.Size.gutter) }
                }
            }
        }
    }
}

/// A row: optional icon, title and description on the left, a control on the right. The group draws the line between rows.
struct SettingsRowLayout<Trailing: View>: View {
    var icon: FlintIcon?
    let title: String
    var detail: String?
    var titleColor: Color = FlintColor.fg
    @ViewBuilder var trailing: Trailing

    var body: some View {
        HStack(alignment: .center, spacing: FlintMetrics.Space.s3) {
            if let icon { FlintIconView(icon: icon, size: 20, color: FlintColor.fg2).frame(width: 24) }
            VStack(alignment: .leading, spacing: 2) {
                Text(title).flintText(.bodyMedium, color: titleColor).fixedSize(horizontal: false, vertical: true)
                if let detail {
                    Text(detail).flintText(.data, color: FlintColor.fg3).fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: FlintMetrics.Space.s2)
            trailing
        }
        .padding(.horizontal, FlintMetrics.Size.gutter)
        .padding(.vertical, FlintMetrics.Space.s2)
        .frame(maxWidth: .infinity, minHeight: 56, alignment: .leading)
    }
}

/// A row with a flat on/off switch.
struct SettingsToggleRow: View {
    var icon: FlintIcon?
    let title: String
    var detail: String?
    @Binding var isOn: Bool
    let identifier: String
    var disabled = false

    var body: some View {
        SettingsRowLayout(icon: icon, title: title, detail: detail) {
            Toggle(title, isOn: $isOn)
                .labelsHidden()
                .toggleStyle(FlintToggleStyle())
                .accessibilityIdentifier(identifier)
        }
        .opacity(disabled ? 0.4 : 1)
        .disabled(disabled)
    }
}


/// A row that opens a menu of choices; the current choice shows on the right.
struct SettingsChoiceRow<Value: Hashable>: View {
    var icon: FlintIcon?
    let title: String
    var detail: String?
    @Binding var selection: Value
    let choices: [(value: Value, label: String)]
    let identifier: String

    var body: some View {
        SettingsRowLayout(icon: icon, title: title, detail: detail) {
            Menu {
                Picker(title, selection: $selection) {
                    ForEach(choices.indices, id: \.self) { Text(choices[$0].label).tag(choices[$0].value) }
                }
            } label: {
                HStack(spacing: FlintMetrics.Space.s1) {
                    Text(currentLabel).flintText(.body, color: FlintColor.fg2)
                    FlintIconView(icon: .chevronDown, size: 14, color: FlintColor.fg3)
                }
                .frame(minHeight: FlintMetrics.Size.touch)
                .contentShape(Rectangle())
            }
            .accessibilityLabel(title)
            .accessibilityValue(currentLabel)
            .accessibilityIdentifier(identifier)
        }
    }

    private var currentLabel: String { choices.first { $0.value == selection }?.label ?? "" }
}

/// A row that pushes another screen.
struct SettingsLinkRow<Destination: Hashable>: View {
    var icon: FlintIcon?
    let title: String
    var detail: String?
    var value: String?
    let destination: Destination
    let identifier: String

    var body: some View {
        NavigationLink(value: destination) {
            SettingsRowLayout(icon: icon, title: title, detail: detail) {
                HStack(spacing: FlintMetrics.Space.s1) {
                    if let value { Text(value).flintText(.body, color: FlintColor.fg3) }
                    FlintIconView(icon: .chevronRight, size: 16, color: FlintColor.fg3)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(FlintPressStyle(radius: 0))
        .accessibilityIdentifier(identifier)
    }
}

/// A text field with a label above it.
struct SettingsField: View {
    let label: String
    @Binding var text: String
    var prompt = ""
    var keyboard: UIKeyboardType = .default
    var invalid = false
    let identifier: String

    var body: some View {
        VStack(alignment: .leading, spacing: FlintMetrics.Space.s1) {
            Text(label).flintText(.label)
            TextField("", text: $text, prompt: Text(prompt).foregroundStyle(FlintColor.fg4))
                .flintText(.body)
                .keyboardType(keyboard)
                .textInputAutocapitalization(keyboard == .default ? .sentences : .never)
                .autocorrectionDisabled(keyboard != .default)
                .padding(.horizontal, FlintMetrics.Space.s3)
                .frame(minHeight: FlintMetrics.Size.touch)
                .background(FlintColor.plane1, in: RoundedRectangle(cornerRadius: FlintMetrics.Radius.control))
                .overlay { RoundedRectangle(cornerRadius: FlintMetrics.Radius.control).stroke(invalid ? FlintColor.danger : FlintColor.field, lineWidth: 1) }
                .accessibilityLabel(label)
                .tint(FlintColor.accent)
                .accessibilityIdentifier(identifier)
        }
        .padding(.horizontal, FlintMetrics.Size.gutter)
        .padding(.top, FlintMetrics.Space.s3)
    }
}

/// A multi-line text box styled like `SettingsField`.
struct SettingsTextBox: View {
    let label: String
    @Binding var text: String
    var minHeight: CGFloat = 160
    let identifier: String

    var body: some View {
        VStack(alignment: .leading, spacing: FlintMetrics.Space.s1) {
            Text(label).flintText(.label)
            TextEditor(text: $text)
                .flintText(.body)
                .scrollContentBackground(.hidden)
                .padding(.horizontal, FlintMetrics.Space.s2)
                .padding(.vertical, FlintMetrics.Space.s1)
                .frame(minHeight: minHeight)
                .background(FlintColor.plane1, in: RoundedRectangle(cornerRadius: FlintMetrics.Radius.control))
                .overlay { RoundedRectangle(cornerRadius: FlintMetrics.Radius.control).stroke(FlintColor.field, lineWidth: 1) }
                .accessibilityLabel(label)
                .tint(FlintColor.accent)
                .accessibilityIdentifier(identifier)
        }
        .padding(.horizontal, FlintMetrics.Size.gutter)
        .padding(.top, FlintMetrics.Space.s3)
    }
}

/// An inline message in the error color under a field.
struct SettingsFieldError: View {
    let message: String?

    var body: some View {
        if let message {
            Text(message)
                .flintText(.body, color: FlintColor.danger)
                .padding(.horizontal, FlintMetrics.Size.gutter)
                .padding(.top, FlintMetrics.Space.s1)
                .accessibilityIdentifier("settings.fieldError")
        }
    }
}

/// A full-width flat button row for save and destructive actions.
struct SettingsButton: View {
    enum Kind { case primary, ghost, danger }
    let title: String
    var kind: Kind = .ghost
    var disabled = false
    let identifier: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title)
                .flintText(.bodyStrong, color: kind == .danger ? FlintColor.danger : nil)
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(FlintButtonStyle(kind: kind == .primary ? .primary : .ghost))
        .disabled(disabled)
        .accessibilityIdentifier(identifier)
    }
}
