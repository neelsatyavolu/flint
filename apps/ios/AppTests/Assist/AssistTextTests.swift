@testable import Flint
import FlintModel
import Foundation
import Testing

private func mail(_ id: Int, _ text: String, from: String = "ana@x.com", mine: Bool = false) -> MessageView {
    MessageView(
        id: id, accountId: "acc", threadId: 1, from: [Address(name: "Ana", address: from)], to: [Address(address: "me@x.com")],
        subject: "Lunch", date: id * 1000, seen: true, isFromMe: mine, text: text, bodyLoaded: true)
}

@Suite("On-device AI text")
struct AssistTextTests {
    @Test("a summary only for long mail from people and long conversations")
    func worth() {
        #expect(!AssistText.deservesSummary([mail(1, "See you at 5.")]))
        #expect(AssistText.deservesSummary([mail(1, String(repeating: "word ", count: 700))]))
        #expect(!AssistText.deservesSummary([mail(1, String(repeating: "word ", count: 700), from: "news@shop.com")]))
        #expect(!AssistText.deservesSummary([mail(1, "a"), mail(2, "b"), mail(3, "c"), mail(4, "d")]))
        #expect(AssistText.deservesSummary((1...4).map { mail($0, String(repeating: "word ", count: 90)) }))
    }

    @Test("replies are suggested only when a person wrote last")
    func replies() {
        #expect(AssistText.deservesReplies([mail(1, "Can you make it on Friday?")]))
        #expect(!AssistText.deservesReplies([mail(1, "Can you?"), mail(2, "Yes", mine: true)]))
        #expect(!AssistText.deservesReplies([mail(1, "Your order shipped", from: "no-reply@shop.com")]))
        #expect(!AssistText.deservesReplies([mail(1, "Big sale. Unsubscribe here.")]))
    }

    @Test("a long conversation keeps its newest messages")
    func material() {
        let text = AssistText.material(subject: "Lunch", (1...30).map { mail($0, "number \($0) " + String(repeating: "x", count: 900)) })
        #expect(text.count < AssistText.maxCharacters + 2500)
        #expect(text.contains("number 30 "))
        #expect(!text.contains("number 1 "))
    }

    @Test("a summary drops actions when nothing is open")
    func summary() {
        #expect(AssistText.summary(text: " Done. ", ask: "nothing", newest: "Thanks, all booked.", actions: ["thank Ana"]) == AssistSummary(text: "Done.", actions: []))
        #expect(AssistText.summary(text: "Pay.", ask: "Please pay the invoice", newest: "Hi! Please pay the invoice by Friday.", actions: ["- pay by Friday", "None"]).actions == ["Pay by Friday"])
        #expect(AssistText.summary(text: "Merged.", ask: "do we back off on every 429?", newest: "Merging the change now.", actions: ["Confirm"]).actions.isEmpty)
    }

    @Test("reply text is cleaned and escaped")
    func clean() {
        #expect(AssistText.replies(["\"Sounds good.\"", "Sounds good.", "", "• Not this week."]) == ["Sounds good.", "Not this week."])
        #expect(AssistText.replyHTML("a < b & c") == "<p>a &lt; b &amp; c</p>")
        #expect(ThreadLogic.quickReply("Yes", to: mail(4, "ok?"), selfAddresses: ["me@x.com"]) == .reply(messageId: 4, html: "<p>Yes</p>"))
    }
}
