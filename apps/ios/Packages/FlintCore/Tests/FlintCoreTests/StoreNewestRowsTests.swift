import FlintModel
import Foundation
import Testing
@testable import FlintStore

/// The quick path for archive and state-only searches must give the same page as reading everything.
@Suite("Store newest page shortcut")
struct StoreNewestRowsTests {
    @Test(arguments: 1...4) func givesTheSamePageAsReadingEverything(seed: Int) async throws {
        var x = seed
        func random(_ n: Int) -> Int { x = (x &* 1_103_515_245 &+ 12345) % 2_147_483_648; return (x >> 8) % n }
        let store = try StoreTestKit.makeStore()
        let s = try await StoreTestKit.seedImap(store)
        let archive = try await store.upsertFolder(s.account.id, FolderInput(path: "Archive", role: .archive))
        var batches: [Int: [IngestMessage]] = [:]
        for uid in 1...900 {
            let thread = random(400), folder = [archive.id, archive.id, archive.id, s.inbox.id, s.sent.id][random(5)]
            let date = StoreTestKit.t0 + random(1_000_000) * 1000, seen = random(10) > 3, draft = random(100) > 96
            batches[folder, default: []].append(StoreTestKit.msg(uid) {
                $0.messageId = "m\(uid)@x"; $0.references = ["root\(thread)@x"]; $0.subject = "Thread \(thread)"
                $0.date = date; $0.flags = MessageFlags(seen: seen, draft: draft)
            })
        }
        for (folder, list) in batches { _ = try await store.ingestMessages(s.account.id, folder, list, context: IngestContext(evaluate: false)) }
        if seed % 2 == 0 { try await StoreTestKit.exec(store, "UPDATE threads SET resurfaced_at = ? WHERE id % 97 = 0", [StoreTestKit.t0 + 2_000_000_000]) }
        let now = StoreTestKit.t0 + 60 * StoreTestKit.day
        let queries = [ThreadQuery(view: .archive)] + ["is:unread", "is:read", "in:archive is:unread"].map { ThreadQuery(view: .search, search: $0) }
        for var query in queries {
            query.limit = 20
            let quick = try await store.listThreads(query, now: now)
            query.limit = 200
            let all = try await store.listThreads(query, now: now)
            #expect(quick.items.count == 20 && quick.items == Array(all.items.prefix(20)), "\(query.search ?? "archive")")
        }
    }
}
