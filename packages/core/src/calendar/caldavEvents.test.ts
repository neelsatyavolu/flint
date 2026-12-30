import { describe, expect, it } from "vitest";
import { CalDavClient } from "./caldav";
import { caldavSource } from "./caldavEvents";
import type { CalendarEvent, CalendarEventInput } from "./types";

const at = (s: string): number => Date.parse(s);
const NOW = at("2026-10-01T00:00:00Z");
const HOME = "https://dav.example/home/";

/** A CalDAV server with one calendar, one read-only calendar and a to-do list. */
function server() {
  const files = new Map<string, { ics: string; v: number }>();
  let v = 1;
  const cal = (path: string, name: string, comp: string, rights: string) =>
    `<d:response><d:href>${path}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>${name}</d:displayname><c:supported-calendar-component-set><c:comp name="${comp}"/></c:supported-calendar-component-set><d:current-user-privilege-set><d:privilege><d:${rights}/></d:privilege></d:current-user-privilege-set><cs:getctag>t${v}</cs:getctag><a:calendar-color>#FF2968FF</a:calendar-color></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
  const wrap = (body: string) => `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/" xmlns:a="http://apple.com/ns/ical/">${body}</d:multistatus>`;
  const client = new CalDavClient({
    username: "me", password: "x", serverUrl: HOME,
    fetch: async (url, init) => {
      const reply = (status: number, text = "", headers: Record<string, string> = {}) => ({ status, headers: { get: (n: string) => headers[n.toLowerCase()] ?? null }, text: async () => text });
      const file = files.get(url);
      if (init.method === "PROPFIND") return reply(207, wrap(cal("/home/work/", "Work", "VEVENT", "all") + cal("/home/holidays/", "Holidays", "VEVENT", "read") + cal("/home/todo/", "To do", "VTODO", "all")));
      if (init.method === "REPORT") return reply(207, wrap([...files].map(([u, f]) => `<d:response><d:href>${new URL(u).pathname}</d:href><d:propstat><d:prop><d:getetag>"${f.v}"</d:getetag><c:calendar-data>${f.ics.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</c:calendar-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`).join("")));
      if (init.method === "GET") return file ? reply(200, file.ics, { etag: `"${file.v}"` }) : reply(404);
      if (init.headers["if-match"] && init.headers["if-match"] !== `"${file?.v}"`) return reply(412);
      if (init.headers["if-none-match"] && file) return reply(412);
      if (init.method === "DELETE") files.delete(url);
      else files.set(url, { ics: init.body!, v: ++v });
      return reply(204);
    },
  });
  const source = caldavSource({ id: "c", name: "Work", client: async () => client, homeUrl: HOME, defaultUrl: `${HOME}work`, addresses: ["me@example.com"], organizer: { name: "Me", address: "me@example.com" }, scheduling: true, now: () => NOW });
  return { source, files };
}
const CAL = `${HOME}work/`;
const input: CalendarEventInput = {
  calendarId: "c", title: "Review", start: at("2026-10-06T17:00:00Z"), end: at("2026-10-06T18:00:00Z"), allDay: false, startDate: null, endDate: null, timeZone: "America/Los_Angeles", location: "", description: "", guests: [],
  rrule: "FREQ=WEEKLY", alerts: null, busy: true, meet: false,
};

describe("a CalDAV calendar", () => {
  it("lists calendars that hold events, with their colors and what may be changed", async () => {
    expect((await server().source.calendars()).map((c) => [c.name, c.color, c.writable, c.isPrimary, c.version])).toEqual([["Work", "#ff2968", true, true, "t1"], ["Holidays", "#ff2968", false, false, "t1"]]);
  });
  it("creates, splits, answers and deletes", async () => {
    const { source, files } = server();
    const read = async () => (await source.events(CAL, at("2026-10-05"), at("2026-10-29")))
      .map((e) => ({ ...e, id: e.key, calendarId: "c" }) as CalendarEvent & typeof e).sort((a, b) => a.start - b.start);
    await source.create(CAL, input, true);
    let list = await read();
    expect(list.map((e) => new Date(e.start).toISOString().slice(8, 10))).toEqual(["06", "13", "20", "27"]);
    await source.update(CAL, list[2]!, list[2]!.ref, { title: "Review 2" }, { scope: "following", notify: true });
    list = await read();
    expect(files.size).toBe(2);
    expect(list.map((e) => e.title)).toEqual(["Review", "Review", "Review 2", "Review 2"]);
    await source.remove(CAL, list[0]!, list[0]!.ref, { scope: "all", notify: true });
    expect((await read()).map((e) => e.title)).toEqual(["Review 2", "Review 2"]);
  });
  it("answers an invitation in the calendar's own copy", async () => {
    const { source, files } = server();
    files.set(`${CAL}i.ics`, { v: 1, ics: ["BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:i", "DTSTART:20261007T100000Z", "DTEND:20261007T110000Z", "SUMMARY:Party", "ORGANIZER:mailto:ana@x.example", "ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:me@example.com", "END:VEVENT", "END:VCALENDAR"].join("\r\n") });
    const [e] = await source.events(CAL, at("2026-10-05"), at("2026-10-29"));
    expect(e).toMatchObject({ yourResponse: "needs-action", editable: false });
    await source.respond!(CAL, e as never, e!.ref, "tentative", "all");
    expect((await source.events(CAL, at("2026-10-05"), at("2026-10-29")))[0]!.yourResponse).toBe("tentative");
  });
});
