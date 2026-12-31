// FlintCalendars: reads and changes the calendars and reminders set up in macOS (EventKit). One JSON request on stdin, one JSON
// reply on stdout ({"result"} or {"error","message"}), then it exits.
import EventKit
import Foundation
import AppKit

struct Failure: Error { var code: String; var message: String }
nonisolated(unsafe) let store = EKEventStore()

struct Patch: Decodable {
    var title: String?; var start: Double?; var end: Double?; var allDay: Bool?; var startDate: String?; var endDate: String?; var timeZone: String?
    var location: String?; var description: String?; var alerts: [Int]?; var busy: Bool?
    /// Present means "change the rule"; null ends the repeating.
    var rrule: String?; var hasRule = false
    enum CodingKeys: String, CodingKey { case title, start, end, allDay, startDate, endDate, timeZone, location, description, alerts, busy, rrule }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        title = try c.decodeIfPresent(String.self, forKey: .title); start = try c.decodeIfPresent(Double.self, forKey: .start); end = try c.decodeIfPresent(Double.self, forKey: .end)
        allDay = try c.decodeIfPresent(Bool.self, forKey: .allDay); startDate = try c.decodeIfPresent(String.self, forKey: .startDate); endDate = try c.decodeIfPresent(String.self, forKey: .endDate)
        timeZone = try c.decodeIfPresent(String.self, forKey: .timeZone); location = try c.decodeIfPresent(String.self, forKey: .location)
        description = try c.decodeIfPresent(String.self, forKey: .description); alerts = try c.decodeIfPresent([Int].self, forKey: .alerts); busy = try c.decodeIfPresent(Bool.self, forKey: .busy)
        rrule = try c.decodeIfPresent(String.self, forKey: .rrule); hasRule = c.contains(.rrule)
    }
}
struct ReminderPatch: Decodable {
    var key: String?; var title: String?; var due: Double?; var hasDue = false; var dueHasTime: Bool?; var done: Bool?
    enum CodingKeys: String, CodingKey { case key, title, due, dueHasTime, done }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        key = try c.decodeIfPresent(String.self, forKey: .key); title = try c.decodeIfPresent(String.self, forKey: .title); due = try c.decodeIfPresent(Double.self, forKey: .due)
        hasDue = c.contains(.due); dueHasTime = try c.decodeIfPresent(Bool.self, forKey: .dueHasTime); done = try c.decodeIfPresent(Bool.self, forKey: .done)
    }
}
struct Request: Decodable {
    var op: String; var calendar: String?; var from: Double?; var to: Double?; var id: String?; var occurrence: Double?; var scope: String?
    var patch: Patch?; var reminder: ReminderPatch?
}

let ms = { (d: Date) -> Double in (d.timeIntervalSince1970 * 1000).rounded() }
let date = { (v: Double) -> Date in Date(timeIntervalSince1970: v / 1000) }
let days: DateFormatter = { let f = DateFormatter(); f.calendar = Calendar(identifier: .gregorian); f.locale = Locale(identifier: "en_US_POSIX"); f.dateFormat = "yyyy-MM-dd"; return f }()
let utcMidnight = { (day: String) -> Double in
    let f = DateFormatter(); f.calendar = Calendar(identifier: .gregorian); f.locale = Locale(identifier: "en_US_POSIX"); f.timeZone = TimeZone(identifier: "UTC"); f.dateFormat = "yyyy-MM-dd"
    return ms(f.date(from: day) ?? Date())
}

// MARK: Permission

func word(_ s: EKAuthorizationStatus) -> String {
    if #available(macOS 14.0, *), s == .writeOnly { return "ask" }
    switch s.rawValue { case 3: return "granted"; case 0: return "ask"; default: return "denied" }
}
func access() -> [String: String] { ["events": word(EKEventStore.authorizationStatus(for: .event)), "reminders": word(EKEventStore.authorizationStatus(for: .reminder))] }
func request() async {
    if #available(macOS 14.0, *) {
        _ = try? await store.requestFullAccessToEvents()
        _ = try? await store.requestFullAccessToReminders()
    } else {
        _ = try? await store.requestAccess(to: .event)
        _ = try? await store.requestAccess(to: .reminder)
    }
}
func need(_ type: EKEntityType) throws {
    guard word(EKEventStore.authorizationStatus(for: type)) == "granted" else {
        throw Failure(code: "denied", message: "Penfold isn't allowed to use \(type == .event ? "Calendars" : "Reminders"). Turn it on in System Settings, Privacy & Security.")
    }
}

// MARK: Repeating rules

let dayNames = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"]
func text(_ r: EKRecurrenceRule) -> String {
    var out = ["FREQ=" + ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"][r.frequency.rawValue]]
    if r.interval > 1 { out.append("INTERVAL=\(r.interval)") }
    if let d = r.daysOfTheWeek, !d.isEmpty { out.append("BYDAY=" + d.map { ($0.weekNumber == 0 ? "" : "\($0.weekNumber)") + dayNames[$0.dayOfTheWeek.rawValue - 1] }.joined(separator: ",")) }
    if let d = r.daysOfTheMonth, !d.isEmpty { out.append("BYMONTHDAY=" + d.map { "\($0)" }.joined(separator: ",")) }
    if let m = r.monthsOfTheYear, !m.isEmpty { out.append("BYMONTH=" + m.map { "\($0)" }.joined(separator: ",")) }
    if let p = r.setPositions, !p.isEmpty { out.append("BYSETPOS=" + p.map { "\($0)" }.joined(separator: ",")) }
    if let e = r.recurrenceEnd {
        if e.occurrenceCount > 0 { out.append("COUNT=\(e.occurrenceCount)") } else if let d = e.endDate {
            let f = DateFormatter(); f.locale = Locale(identifier: "en_US_POSIX"); f.timeZone = TimeZone(identifier: "UTC"); f.dateFormat = "yyyyMMdd'T'HHmmss'Z'"
            out.append("UNTIL=" + f.string(from: d))
        }
    }
    return out.joined(separator: ";")
}
func rule(_ s: String) throws -> EKRecurrenceRule {
    var p: [String: String] = [:]
    for part in s.split(separator: ";") { let kv = part.split(separator: "=", maxSplits: 1); if kv.count == 2 { p[kv[0].uppercased()] = String(kv[1]).uppercased() } }
    guard let f = ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].firstIndex(of: p["FREQ"] ?? ""), let freq = EKRecurrenceFrequency(rawValue: f) else { throw Failure(code: "invalid", message: "That way of repeating isn't supported here.") }
    func numbers(_ k: String) -> [NSNumber]? { p[k]?.split(separator: ",").compactMap { Int($0) }.map { NSNumber(value: $0) } }
    let byday = p["BYDAY"]?.split(separator: ",").compactMap { d -> EKRecurrenceDayOfWeek? in
        guard let i = dayNames.firstIndex(of: String(d.suffix(2))), let w = EKWeekday(rawValue: i + 1) else { return nil }
        return EKRecurrenceDayOfWeek(w, weekNumber: Int(d.dropLast(2)) ?? 0)
    }
    var end: EKRecurrenceEnd?
    if let c = p["COUNT"].flatMap(Int.init), c > 0 { end = EKRecurrenceEnd(occurrenceCount: c) } else if let u = p["UNTIL"] {
        let f = DateFormatter(); f.locale = Locale(identifier: "en_US_POSIX"); f.timeZone = TimeZone(identifier: "UTC"); f.dateFormat = u.count > 8 ? "yyyyMMdd'T'HHmmss'Z'" : "yyyyMMdd"
        if let d = f.date(from: u) { end = EKRecurrenceEnd(end: d) }
    }
    return EKRecurrenceRule(recurrenceWith: freq, interval: max(1, Int(p["INTERVAL"] ?? "") ?? 1), daysOfTheWeek: byday, daysOfTheMonth: numbers("BYMONTHDAY"), monthsOfTheYear: numbers("BYMONTH"),
                            weeksOfTheYear: nil, daysOfTheYear: nil, setPositions: numbers("BYSETPOS"), end: end)
}

// MARK: Reading

func hex(_ c: NSColor?) -> String {
    guard let c = c?.usingColorSpace(.sRGB) else { return "#8e8e93" }
    return String(format: "#%02x%02x%02x", Int((c.redComponent * 255).rounded()), Int((c.greenComponent * 255).rounded()), Int((c.blueComponent * 255).rounded()))
}
func calendars() -> [[String: Any]] {
    var out: [[String: Any]] = []
    for (type, reminders) in [(EKEntityType.event, false), (.reminder, true)] where word(EKEventStore.authorizationStatus(for: type)) == "granted" {
        let main = reminders ? store.defaultCalendarForNewReminders() : store.defaultCalendarForNewEvents
        for c in store.calendars(for: type) {
            out.append(["id": c.calendarIdentifier, "name": c.title, "color": hex(c.color), "writable": c.allowsContentModifications, "account": c.source?.title ?? "", "reminders": reminders,
                        "primary": c.calendarIdentifier == main?.calendarIdentifier, "subscribed": c.type == .subscription || c.type == .birthday])
        }
    }
    return out
}
func calendar(_ id: String?) throws -> EKCalendar {
    guard let id, let c = store.calendar(withIdentifier: id) else { throw Failure(code: "not_found", message: "That calendar is no longer on this Mac.") }
    return c
}
func person(_ p: EKParticipant) -> [String: Any] {
    let address = p.url.absoluteString.replacingOccurrences(of: "mailto:", with: "", options: [.anchored, .caseInsensitive]).removingPercentEncoding ?? ""
    let answer: String
    switch p.participantStatus { case .accepted: answer = "accepted"; case .declined: answer = "declined"; case .tentative: answer = "tentative"; default: answer = "needs-action" }
    return ["name": p.name ?? "", "address": address.contains("@") ? address.lowercased() : "", "response": answer, "optional": p.participantRole == .optional, "you": p.isCurrentUser]
}
func describe(_ e: EKEvent) -> [String: Any] {
    var out: [String: Any] = [
        "id": e.eventIdentifier ?? e.calendarItemIdentifier, "uid": e.calendarItemExternalIdentifier ?? e.calendarItemIdentifier, "title": e.title ?? "", "allDay": e.isAllDay,
        "occurrence": ms(e.occurrenceDate ?? e.startDate), "busy": e.availability != .free, "writable": e.calendar.allowsContentModifications,
        "alerts": (e.alarms ?? []).filter { $0.absoluteDate == nil && $0.relativeOffset <= 0 }.map { Int((-$0.relativeOffset / 60).rounded()) },
        "status": e.status == .canceled ? "cancelled" : e.status == .tentative ? "tentative" : "confirmed",
    ]
    if e.isAllDay {
        // EventKit ends an all-day event a second before midnight of its last day.
        let first = days.string(from: e.startDate)
        let after = Calendar.current.date(byAdding: .day, value: 1, to: Calendar.current.startOfDay(for: max(e.startDate, e.endDate.addingTimeInterval(-1))))!
        out["startDate"] = first; out["endDate"] = days.string(from: after); out["start"] = utcMidnight(first); out["end"] = utcMidnight(days.string(from: after))
    } else {
        out["start"] = ms(e.startDate); out["end"] = ms(e.endDate); out["zone"] = (e.timeZone ?? .current).identifier
    }
    if let l = e.location, !l.isEmpty { out["location"] = l }
    if let n = e.notes, !n.isEmpty { out["notes"] = n }
    if let u = e.url { out["url"] = u.absoluteString }
    if let r = e.recurrenceRules?.first { out["rrule"] = text(r) }
    let organizer = e.organizer.map(person)
    if let organizer { out["organizer"] = organizer }
    out["guests"] = (e.attendees ?? []).filter { $0.participantType != .room && $0.participantType != .resource }.map { p -> [String: Any] in
        var g = person(p); g["organizer"] = (g["address"] as? String) == (organizer?["address"] as? String); return g
    }
    return out
}
func events(_ q: Request) throws -> [[String: Any]] {
    try need(.event)
    let c = try calendar(q.calendar)
    // EventKit answers at most four years at a time.
    return store.events(matching: store.predicateForEvents(withStart: date(q.from ?? 0), end: date(q.to ?? 0), calendars: [c])).map(describe)
}

// MARK: Writing

func occurrence(_ q: Request) throws -> EKEvent {
    try need(.event)
    guard let id = q.id, let first = store.event(withIdentifier: id) else { throw Failure(code: "not_found", message: "That event is no longer on this Mac.") }
    guard q.scope != "all", first.hasRecurrenceRules || first.isDetached, let at = q.occurrence else { return first }
    let near = store.predicateForEvents(withStart: date(at - 86_400_000 * 40), end: date(at + 86_400_000 * 40), calendars: [first.calendar])
    guard let hit = store.events(matching: near).first(where: { $0.eventIdentifier == id && abs(ms($0.occurrenceDate ?? $0.startDate) - at) < 1000 }) else {
        throw Failure(code: "not_found", message: "That event is no longer on this Mac.")
    }
    return hit
}
func moved(_ base: Date, from: Date, to: Date, _ cal: Calendar) -> Date {
    // As many days as the edited occurrence moved, at its new clock time, so summer and winter both stay right.
    let shift = cal.dateComponents([.day], from: cal.startOfDay(for: from), to: cal.startOfDay(for: to)).day ?? 0
    let clock = cal.dateComponents([.hour, .minute, .second], from: to)
    let day = cal.date(byAdding: .day, value: shift, to: cal.startOfDay(for: base))!
    return cal.date(bySettingHour: clock.hour ?? 0, minute: clock.minute ?? 0, second: clock.second ?? 0, of: day) ?? day
}
func save(_ q: Request) throws {
    guard let p = q.patch else { throw Failure(code: "invalid", message: "Nothing to save.") }
    let event: EKEvent
    if q.id != nil { event = try occurrence(q) } else {
        try need(.event)
        event = EKEvent(eventStore: store)
        event.calendar = try calendar(q.calendar)
    }
    if let v = p.title { event.title = v }
    if let v = p.location { event.location = v }
    if let v = p.description { event.notes = v }
    if let v = p.busy { event.availability = v ? .busy : .free }
    if let v = p.alerts { event.alarms = v.map { EKAlarm(relativeOffset: -Double($0) * 60) } }
    if p.start != nil || p.end != nil || p.allDay != nil || p.startDate != nil || p.endDate != nil {
        let zone = p.timeZone.flatMap(TimeZone.init(identifier:)) ?? event.timeZone ?? .current
        var cal = Calendar.current
        let allDay = p.allDay ?? event.isAllDay
        let was: Date? = q.id == nil ? nil : (q.scope == "all" ? q.occurrence.map(date) : event.startDate)
        let start: Date, end: Date
        if allDay {
            guard let a = days.date(from: p.startDate ?? days.string(from: event.startDate)), let b = days.date(from: p.endDate ?? "") ?? cal.date(byAdding: .day, value: 1, to: a) else { throw Failure(code: "invalid", message: "Those dates don't work.") }
            start = a; end = b.addingTimeInterval(-1)
        } else {
            cal.timeZone = zone
            start = date(p.start ?? ms(event.startDate)); end = date(p.end ?? ms(event.endDate))
        }
        let length = end.timeIntervalSince(start)
        let begin = was.map { moved(event.startDate, from: $0, to: start, cal) } ?? start
        event.isAllDay = allDay
        event.timeZone = allDay ? nil : zone
        event.startDate = begin
        event.endDate = begin.addingTimeInterval(length)
    }
    if p.hasRule {
        for r in event.recurrenceRules ?? [] { event.removeRecurrenceRule(r) }
        if let r = p.rrule { event.addRecurrenceRule(try rule(r)) }
    }
    try store.save(event, span: q.scope == nil || q.scope == "this" ? .thisEvent : .futureEvents, commit: true)
}

// MARK: Reminders

func reminders(_ q: Request) async throws -> [[String: Any]] {
    try need(.reminder)
    let list = [try calendar(q.calendar)]
    let month = Date().addingTimeInterval(-86_400 * 30)
    func fetch(_ p: NSPredicate) async -> [[String: Any]] {
        await withCheckedContinuation { done in
            store.fetchReminders(matching: p) { found in
                done.resume(returning: (found ?? []).prefix(2000).map { r in
                    var out: [String: Any] = ["id": r.calendarItemIdentifier, "title": r.title ?? "", "done": r.isCompleted, "repeats": r.hasRecurrenceRules, "dueHasTime": r.dueDateComponents?.hour != nil]
                    if let n = r.notes, !n.isEmpty { out["notes"] = n }
                    if var c = r.dueDateComponents { if c.calendar == nil { c.calendar = .current }; if let d = c.date { out["due"] = ms(d) } }
                    return out
                })
            }
        }
    }
    let open = await fetch(store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: list))
    return open + (await fetch(store.predicateForCompletedReminders(withCompletionDateStarting: month, ending: nil, calendars: list)))
}
func reminder(_ id: String?) throws -> EKReminder {
    try need(.reminder)
    guard let id, let r = store.calendarItem(withIdentifier: id) as? EKReminder else { throw Failure(code: "not_found", message: "That reminder is no longer on this Mac.") }
    return r
}
func saveReminder(_ q: Request) throws {
    guard let p = q.reminder else { throw Failure(code: "invalid", message: "Nothing to save.") }
    let r: EKReminder
    if p.key != nil { r = try reminder(p.key) } else {
        try need(.reminder)
        r = EKReminder(eventStore: store)
        r.calendar = try calendar(q.calendar)
    }
    if let v = p.title { r.title = v }
    if p.hasDue {
        r.dueDateComponents = p.due.map { Calendar.current.dateComponents(p.dueHasTime == false ? [.year, .month, .day] : [.year, .month, .day, .hour, .minute], from: date($0)) }
        r.alarms = p.dueHasTime == false ? nil : p.due.map { [EKAlarm(absoluteDate: date($0))] }
    }
    if let v = p.done { r.isCompleted = v }
    try store.save(r, commit: true)
}

// MARK: Main

func answer(_ q: Request) async throws -> Any {
    switch q.op {
    case "access": return access()
    case "request": await request(); return access()
    case "calendars": return calendars()
    case "events": return try events(q)
    case "save": try save(q); return true
    case "delete": try store.remove(try occurrence(q), span: q.scope == nil || q.scope == "this" ? .thisEvent : .futureEvents, commit: true); return true
    case "reminders": return try await reminders(q)
    case "saveReminder": try saveReminder(q); return true
    case "deleteReminder": try store.remove(try reminder(q.id), commit: true); return true
    default: throw Failure(code: "invalid", message: "Unknown request.")
    }
}
func reply(_ o: [String: Any]) -> Never {
    FileHandle.standardOutput.write((try? JSONSerialization.data(withJSONObject: o)) ?? Data())
    exit(0)
}

// MARK: The blur behind the reminder bar

/// `--soften x y width height dark|light`, in points from the top left of the main screen. Blurs what is there, fully at the bottom and
/// not at all at the top, lets every click through, and leaves when stdin closes.
@MainActor func soften(_ a: [String]) -> Never {
    guard a.count == 5, let x = Double(a[0]), let y = Double(a[1]), let w = Double(a[2]), let h = Double(a[3]), w > 0, h > 0, let main = NSScreen.screens.first else { exit(2) }
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let win = NSPanel(contentRect: NSRect(x: x, y: main.frame.height - y - h, width: w, height: h), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    win.isOpaque = false; win.backgroundColor = .clear; win.hasShadow = false; win.ignoresMouseEvents = true; win.hidesOnDeactivate = false
    // Just under the bar.
    win.level = NSWindow.Level(rawValue: NSWindow.Level.popUpMenu.rawValue - 1)
    win.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
    win.appearance = NSAppearance(named: a[4] == "light" ? .aqua : .darkAqua)
    let blur = NSVisualEffectView(frame: NSRect(x: 0, y: 0, width: w, height: h))
    blur.material = .fullScreenUI; blur.blendingMode = .behindWindow; blur.state = .active
    blur.maskImage = NSImage(size: NSSize(width: 8, height: h), flipped: false) { r in
        // Whole up to the bar's middle, then eased, so neither end shows an edge.
        let full: CGFloat = 0.4
        let steps = (0...12).map { CGFloat($0) / 12 }
        NSGradient(colors: steps.map { NSColor(white: 0, alpha: 1 - $0 * $0 * (3 - 2 * $0)) }, atLocations: steps.map { full + $0 * (1 - full) }, colorSpace: .deviceRGB)?.draw(in: r, angle: 90)
        return true
    }
    win.contentView = blur
    win.alphaValue = 0
    win.orderFrontRegardless()
    NSAnimationContext.runAnimationGroup { $0.duration = 0.45; win.animator().alphaValue = 1 }
    DispatchQueue.global().async {
        while !FileHandle.standardInput.availableData.isEmpty {}
        DispatchQueue.main.async {
            NSAnimationContext.runAnimationGroup({ $0.duration = 0.25; win.animator().alphaValue = 0 }, completionHandler: { exit(0) })
        }
    }
    app.run()
    exit(0)
}
if let i = CommandLine.arguments.firstIndex(of: "--soften") { soften(Array(CommandLine.arguments[(i + 1)...])) }

if CommandLine.arguments.contains("--self-test") {
    // Rules survive the trip through EventKit. Touches no calendar.
    for s in ["FREQ=DAILY", "FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH", "FREQ=MONTHLY;BYDAY=-1FR;COUNT=5", "FREQ=YEARLY;BYMONTH=11;UNTIL=20271101T000000Z", "FREQ=MONTHLY;BYMONTHDAY=15"] {
        guard let r = try? rule(s), text(r) == s else { print("self-test failed: \(s)"); exit(1) }
    }
    var cal = Calendar(identifier: .gregorian); cal.timeZone = TimeZone(identifier: "America/Los_Angeles")!
    let at = { (y: Int, m: Int, d: Int, h: Int) in cal.date(from: DateComponents(year: y, month: m, day: d, hour: h))! }
    guard moved(at(2026, 1, 6, 9), from: at(2026, 7, 7, 9), to: at(2026, 7, 8, 11), cal) == at(2026, 1, 7, 11) else { print("self-test failed: moved"); exit(1) }
    print("self-test ok")
    exit(0)
}
do {
    let q = try JSONDecoder().decode(Request.self, from: FileHandle.standardInput.readDataToEndOfFile())
    reply(["result": try await answer(q)])
} catch let e as Failure {
    reply(["error": e.code, "message": e.message])
} catch is DecodingError {
    reply(["error": "invalid", "message": "Unreadable request."])
} catch {
    reply(["error": "failed", "message": error.localizedDescription])
}
