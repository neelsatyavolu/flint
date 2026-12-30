// A CalDAV account as a source of events. Series are read whole and expanded here, so every server gives the same answer.
import { randomUUID } from "node:crypto";
import { FlintError, type Address, type RsvpResponse } from "../types";
import { listCalendars, putEvent, resourcesBetween, strongEtag, type CalDavClient } from "./caldav";
import { PARTSTAT } from "./contracts";
import { editIcs, eventsFromIcs, newIcs, removeFromIcs } from "./icsEvents";
import { setPartstat } from "./icsEdit";
import type { CalendarSource, EventRef } from "./source";

type DavRef = Extract<EventRef, { kind: "caldav" }>;
const CHANGED = "This event changed somewhere else a moment ago. Try again.";

export type CalDavSourceOptions = {
  id: string; name: string; client: () => Promise<CalDavClient>; homeUrl: string; defaultUrl: string | null;
  /** Every address the user is invited at, and the one invitations go out from. */
  addresses: string[]; organizer: Address;
  /** The server emails guests itself. Without it nobody would hear about an invitation. */
  scheduling: boolean; now: () => number;
};

export function caldavSource(o: CalDavSourceOptions): CalendarSource {
  const write = () => ({ organizer: o.organizer, now: o.now(), newUid: () => `${randomUUID()}@flint` });
  const inside = (calendar: string, uid: string): string => new URL(`${uid.replace(/[^\w.-]/g, "_")}.ics`, calendar.endsWith("/") ? calendar : `${calendar}/`).toString();
  /** The file as it is now: an edit must build on the newest version, never on what was read minutes ago. */
  const load = async (client: CalDavClient, ref: DavRef): Promise<{ ics: string; etag: string | null }> => {
    const r = await client.call("GET", ref.url);
    return { ics: r.text, etag: strongEtag(r.headers.get("etag")) ?? ref.etag };
  };
  const save = async (client: CalDavClient, url: string, ics: string, etag: string | null): Promise<void> => {
    if (!(await putEvent(client, url, ics, { ifMatch: etag })).ok) throw new FlintError("conflict", CHANGED);
  };

  return {
    id: o.id, name: o.name, provider: "caldav",

    async calendars() {
      const list = await listCalendars(await o.client(), o.homeUrl);
      return list.map((c) => ({
        key: c.url, kind: "events" as const, name: c.name, color: c.color ?? "#5b8def", writable: c.writable, canInvite: c.writable && o.scheduling, canMeet: false,
        isPrimary: o.defaultUrl !== null && c.url.replace(/\/+$/, "") === o.defaultUrl.replace(/\/+$/, ""), version: c.version,
      })).sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
    },

    async events(calendar, from, to) {
      const files = await resourcesBetween(await o.client(), calendar, from, to);
      return files.flatMap((f) => eventsFromIcs(f.ics, { url: f.url, etag: f.etag, own: o.addresses, writable: true, from, to, now: o.now() }));
    },

    async create(calendar, input) {
      const { uid, ics } = newIcs(input, write());
      const put = await putEvent(await o.client(), inside(calendar, uid), ics, { ifNoneMatch: true });
      if (!put.ok) throw new FlintError("conflict", CHANGED);
    },

    async update(calendar, event, ref, patch, { scope }) {
      const r = ref as DavRef;
      const client = await o.client();
      const file = await load(client, r);
      const next = editIcs(file.ics, event, r, patch, scope, write());
      // The new half first: if the second write fails the user sees an event twice, never not at all.
      if (next.split && !(await putEvent(client, inside(calendar, next.split.uid), next.split.ics, { ifNoneMatch: true })).ok) throw new FlintError("conflict", CHANGED);
      await save(client, r.url, next.ics, file.etag);
    },

    async remove(_calendar, _event, ref, { scope }) {
      const r = ref as DavRef;
      const client = await o.client();
      const file = await load(client, r);
      const left = removeFromIcs(file.ics, r, scope, o.now());
      if (left !== null) return save(client, r.url, left, file.etag);
      const res = await client.call("DELETE", r.url, { headers: file.etag ? { "if-match": file.etag } : {} }, [404, 412]);
      if (res.status === 412) throw new FlintError("conflict", CHANGED);
    },

    async respond(_calendar, _event, ref, response: RsvpResponse, scope) {
      const r = ref as DavRef;
      const client = await o.client();
      const file = await load(client, r);
      const done = setPartstat(file.ics, { recurrenceId: scope === "this" ? r.recurrenceId : null, addresses: o.addresses, partstat: PARTSTAT[response] });
      if (done.status === "no-attendee" || done.status === "no-occurrence") throw new FlintError("not_found", "You aren't a guest at this event.");
      if (done.status === "updated") await save(client, r.url, done.ics, file.etag);
    },
  };
}
