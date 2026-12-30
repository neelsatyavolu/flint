import FlintModel
import SwiftUI

/// The search sheet: a field, operator chips, suggestions for the word being typed, then results (or recents and the operator
/// list while the field is empty). `model.presented == .search(query)` can arrive with a query already typed.
struct SearchRoot: View {
    @Environment(AppModel.self) private var model
    @State private var viewModel: SearchViewModel?
    @FocusState private var focused: Bool

    var body: some View {
        VStack(spacing: 0) {
            if let viewModel {
                content(viewModel)
            } else {
                Spacer()
            }
        }
        .padding(.top, FlintMetrics.Space.s3)
        .background(FlintColor.plane1)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("search.root")
        .task {
            guard viewModel == nil else { return }
            let query = initialQuery
            if let kept = model.searchSession, !query.isEmpty, kept.text == query {
                viewModel = kept
                return
            }
            let made = SearchViewModel(backend: SearchBackend(model: model), text: query)
            model.searchSession = made
            viewModel = made
            focused = true
        }
    }

    private var initialQuery: String {
        if case .search(let query) = model.presented { return query ?? "" }
        return ""
    }

    private func content(_ vm: SearchViewModel) -> some View {
        @Bindable var vm = vm
        return VStack(spacing: 0) {
            HStack(spacing: FlintMetrics.Space.s1) {
                SearchField(text: $vm.text, focused: $focused) { model.recordSearch(vm.text) }
                FlintIconButton(icon: .close, label: String(localized: "Close", table: "Shared"), identifier: "search.close") { model.navigate(to: .dismiss) }
            }
            .padding(.leading, FlintMetrics.Space.s4)
            .padding(.trailing, FlintMetrics.Space.s2)
            // While the field is empty the same filters are listed below, with what they do.
            if !vm.isEmptyQuery { SearchChips(text: vm.text) { vm.text = SearchText.toggling($0, in: vm.text) } }
            if let error = vm.error { ErrorBanner(error: error, identifier: "search.error") }
            ScrollViewReader { proxy in
            ScrollView {
                VStack(spacing: 0) {
                    ForEach(vm.suggestions) { suggestion in
                        SearchLine(
                            icon: suggestion.kind == .person ? .user : .search, title: suggestion.title, detail: suggestion.detail,
                            identifier: "search.suggestion.\(suggestion.title)"
                        ) { vm.text = suggestion.replacement }
                    }
                    if vm.isEmptyQuery {
                        SearchStart(
                            recents: model.recentSearches, onPick: { vm.text = $0 }, onClear: { model.clearRecentSearches() },
                            onOperator: { vm.text = SearchText.appending($0, to: vm.text) })
                    } else {
                        SearchResults(viewModel: vm) { item in
                            model.recordSearch(vm.text)
                            vm.opened = item.id
                            model.openFromSearch(item.id, query: vm.text)
                        }
                    }
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .task(id: vm.text) { await vm.refresh() }
            .onAppear {
                guard let id = vm.opened else { return }
                vm.opened = nil
                proxy.scrollTo(id, anchor: .center)
            }
            }
        }
    }
}
