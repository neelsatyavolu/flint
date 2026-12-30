import SwiftUI

/// Small caption above a group of rows.
struct SearchSectionHeader<Trailing: View>: View {
    let title: String
    @ViewBuilder var trailing: Trailing

    var body: some View {
        HStack {
            Text(title).flintText(.label, color: FlintColor.fg3)
                .accessibilityAddTraits(.isHeader)
            Spacer()
            trailing
        }
        .padding(.horizontal, FlintMetrics.Size.gutter)
        .padding(.bottom, FlintMetrics.Space.s1)
        .frame(minHeight: FlintMetrics.Size.touch, alignment: .bottomLeading)
    }
}

extension SearchSectionHeader where Trailing == EmptyView {
    init(title: String) { self.init(title: title, trailing: { EmptyView() }) }
}

/// One line the user can tap: an icon, a title and a detail.
struct SearchLine: View {
    var icon: FlintIcon?
    let title: String
    var detail = ""
    let identifier: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: FlintMetrics.Space.s3) {
                if let icon { FlintIconView(icon: icon, size: 18, color: FlintColor.fg3) }
                Text(title)
                    .flintText(.bodyMedium)
                    .lineLimit(1)
                if !detail.isEmpty {
                    Text(detail).flintText(.body, color: FlintColor.fg3).lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, FlintMetrics.Size.gutter)
            .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(identifier)
    }
}

/// Recent searches and the operator list, shown while the field is empty.
struct SearchStart: View {
    let recents: [String]
    let onPick: (String) -> Void
    let onClear: () -> Void
    let onOperator: (SearchOperator) -> Void

    var body: some View {
        LazyVStack(spacing: 0) {
            if !recents.isEmpty {
                SearchSectionHeader(title: String(localized: "Recent", table: "Search")) {
                    Button(String(localized: "Clear", table: "Search"), action: onClear)
                        .flintText(.bodyMedium, color: FlintColor.fg)
                        .frame(minHeight: FlintMetrics.Size.touch)
                        .accessibilityIdentifier("search.recents.clear")
                }
                ForEach(recents, id: \.self) { recent in
                    SearchLine(icon: .clock, title: recent, identifier: "search.recent.\(recent)") { onPick(recent) }
                }
            }
            SearchSectionHeader(title: String(localized: "Narrow with", table: "Search"))
            ForEach(SearchOperator.all) { op in
                SearchLine(title: op.token, detail: op.hint, identifier: "search.operator.\(op.token)") {
                    onOperator(op)
                }
            }
        }
    }
}
