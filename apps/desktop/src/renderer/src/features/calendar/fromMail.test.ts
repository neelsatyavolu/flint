import type { ThreadDetail } from "@flint/core";
import { describe, expect, it } from "vitest";
import { eventFrom } from "./fromMail";

const sent = new Date(2026, 9, 5, 9).getTime(); // a Monday
const me = { name: "Sam", address: "sam@x.example" };
const ana = { name: "Ana", address: "Ana@y.example" };
const thread = (text: string, answered = true) => ({
  subject: "Re: Fwd: Site visit",
  messages: [...(answered ? [{ isFromMe: true, from: [me], to: [ana], cc: [], date: sent - 1, text: "When?" }] : []), { isFromMe: false, from: [ana], to: [me], cc: [{ name: "Bo", address: "bo@y.example" }], date: sent, text }],
}) as unknown as ThreadDetail;

describe("an event from a conversation", () => {
  it("takes the subject, the time it names and the people in it", () => {
    const e = eventFrom(thread("Hi Sam,\nLet's meet Thursday at 2pm.\nBring the plans.\n> earlier: Friday at 9am"), 30);
    expect(e).toMatchObject({ title: "Site visit", guests: [{ address: "ana@y.example", name: "Ana" }, { address: "bo@y.example" }], start: new Date(2026, 9, 8, 14).getTime(), end: new Date(2026, 9, 8, 14, 30).getTime() });
  });
  it("leaves the time open when there are several or none", () => {
    for (const text of ["Tuesday at 2pm or Thursday at 10am?", "Tuesday at 2pm works.\nSo does Thursday at 10am.", "Sounds good. Thanks!"]) expect([text, eventFrom(thread(text), 30).start]).toEqual([text, undefined]);
  });
  it("adds no guests from mail the user never answered", () => {
    expect(eventFrom(thread("Doors open Friday at 8pm.", false), 60).guests).toEqual([]);
  });
});
