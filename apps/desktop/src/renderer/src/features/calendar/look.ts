import type { CSSProperties } from "react";
import type { CalendarEvent, CalendarInfo } from "@flint/core";

/** An event's color, given to the stylesheet as --c. */
export const colorVar = (color: string | undefined): CSSProperties => ({ "--c": color ?? "var(--fg-3)" }) as CSSProperties;
export const colorsOf = (calendars: CalendarInfo[]): Map<string, string> => new Map(calendars.map((c) => [c.id, c.color]));
/** How an event is drawn: solid, waiting for an answer, unsure or turned down. */
export const toneOf = (e: CalendarEvent): "sure" | "ask" | "maybe" | "no" =>
  e.yourResponse === "declined" || e.status === "cancelled" ? "no" : e.yourResponse === "needs-action" ? "ask" : e.yourResponse === "tentative" || e.status === "tentative" ? "maybe" : "sure";
export const TONE_TEXT = { sure: "", ask: ", waiting for your answer", maybe: ", maybe", no: ", declined" } as const;
export const mapsUrl = (location: string): string => (/^https?:\/\//i.test(location) ? location : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(location)}`);
/** The meeting's own number in its link, for typing into a room system: "845 1234 5678". */
export function meetingId(e: CalendarEvent): string | null {
  const c = e.conference;
  if (!c) return null;
  if (c.code) return c.code;
  const zoom = /\/j\/(\d{9,11})/.exec(c.url ?? "")?.[1];
  return zoom ?? /meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})/.exec(c.url ?? "")?.[1] ?? null;
}
