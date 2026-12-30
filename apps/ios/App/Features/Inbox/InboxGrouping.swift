import FlintClassify
import FlintModel
import Foundation

/// One line of the list: a conversation, or a bundle that sits where its latest mail falls.
enum InboxEntry: Identifiable, Equatable {
    case thread(ThreadListItem)
    case bundle(InboxBundle)

    var id: String {
        switch self {
        case .thread(let item): "t\(item.id)"
        case .bundle(let bundle): "b\(bundle.category.rawValue)"
        }
    }

    var date: EpochMs {
        switch self {
        case .thread(let item): item.lastDate
        case .bundle(let bundle): bundle.lastDate
        }
    }
}

/// A run of entries under one label: Needs you, Today, Yesterday, This week, a month.
struct InboxSection: Identifiable, Equatable {
    let id: String
    let label: String
    let entries: [InboxEntry]

    var items: [ThreadListItem] {
        entries.compactMap { if case .thread(let item) = $0 { item } else { nil } }
    }
}

enum InboxGrouping {
    /// "Needs you" first, then consecutive runs that share a date label, as the desktop list does.
    static func sections(
        _ items: [ThreadListItem], bundles: [InboxBundle] = [], needsYou: Set<ThreadID> = [], newestFirst: Bool = true,
        time: FlintTime = .current, now: Date = Date()
    ) -> [InboxSection] {
        var sections: [InboxSection] = []
        let lifted = items.filter { needsYou.contains($0.id) }
        if !lifted.isEmpty {
            sections.append(InboxSection(id: "needsYou", label: String(localized: "Needs you", table: "Inbox"), entries: lifted.map(InboxEntry.thread)))
        }
        var label = ""
        var run: [InboxEntry] = []
        func flush() {
            // The label is the identity, so "Needs you" coming or going does not make every later group a new one.
            let id = sections.contains { $0.id == label } ? "\(label):\(sections.count)" : label
            if !run.isEmpty { sections.append(InboxSection(id: id, label: label, entries: run)) }
            run = []
        }
        for entry in merged(items.filter { !needsYou.contains($0.id) }, bundles, newestFirst: newestFirst) {
            let entryLabel = time.dateGroupLabel(entry.date, now: now)
            if entryLabel != label {
                flush()
                label = entryLabel
            }
            run.append(entry)
        }
        flush()
        return sections
    }

    private static func merged(_ items: [ThreadListItem], _ bundles: [InboxBundle], newestFirst: Bool) -> [InboxEntry] {
        bundles.reduce(items.map(InboxEntry.thread)) { entries, bundle in
            let at = entries.firstIndex { newestFirst ? $0.date < bundle.lastDate : $0.date > bundle.lastDate } ?? entries.count
            return entries[..<at] + [.bundle(bundle)] + entries[at...]
        }
    }
}

/// The conversations lifted to the top of the inbox: someone asked something and the user has not answered. Decided on the
/// phone from what the list already shows, by the same rules as the desktop.
enum InboxNeedsYou {
    static let most = 5
    /// Only the first rows are considered, so loading older mail never moves what is on screen.
    private static let within = 40

    static func pick(_ items: [ThreadListItem], now: Date = Date()) -> Set<ThreadID> {
        let briefs = items.prefix(within).filter { $0.category == .people && !$0.muted && !$0.hasDraft }.compactMap { item -> ThreadBrief? in
            guard let last = item.newest else { return nil }
            return ThreadBrief(
                threadId: item.id, subject: item.subject, date: last.date, from: last.from, lastText: last.snippet,
                unreadCount: item.unreadCount, messageCount: item.messageCount, lastFromMe: last.fromMe, answered: last.answered)
        }
        let found = NeedsReply.detect(Array(briefs), now: EpochMs((now.timeIntervalSince1970 * 1000).rounded()), max: most)
        return Set(found.map(\.threadId))
    }
}
