import { caldavSource } from "../calendar/caldavEvents";
import { googleSource } from "../calendar/googleEvents";
import { macHelper, macSource, type MacHelper } from "../calendar/macEvents";
import type { CalendarSource } from "../calendar/source";
import type { Address } from "../types";
import { hasMailCalendar, IMPLICIT_PREFIX, toCalendarAccount } from "./calendarAccounts";
import { calendarAccessToken, davClientFor } from "./calendarAuth";
import type { ServiceContext } from "./context";
import { accessTokenFor } from "./invites-google";

export function macHelperOf(ctx: ServiceContext): MacHelper | null {
  if (ctx.options.macCalendar) return ctx.options.macCalendar;
  const path = ctx.platform.calendarHelperPath;
  return path ? macHelper(path) : null;
}

/** Every account events are read from. `onLimited` hears about Google sign-ins that may list only their main calendar. */
export function calendarSources(ctx: ServiceContext, onLimited: (sourceId: string, limited: boolean) => void): CalendarSource[] {
  const fetch = (url: string, init?: Parameters<typeof ctx.fetch>[1]) => ctx.fetch(url, init);
  const out: CalendarSource[] = [];
  const emails = new Set<string>();
  const google = (id: string, email: string, token: () => Promise<string>): void => {
    if (emails.has(email.toLowerCase())) return; // the same Google account signed in for mail and for its calendar
    emails.add(email.toLowerCase());
    onLimited(id, false);
    out.push(googleSource({ id, name: email, fetch, token, onLimited: () => onLimited(id, true) }));
  };
  const rows = ctx.store.listCalendarAccountRows();
  for (const row of rows) if (row.kind === "google") google(row.id, row.email, () => calendarAccessToken(ctx, row));
  for (const a of ctx.store.listAccounts()) if (hasMailCalendar(a)) google(`${IMPLICIT_PREFIX}${a.id}`, a.email, () => accessTokenFor(ctx, a));
  for (const row of rows) {
    if (row.kind !== "caldav" || !row.homeUrl) continue;
    const account = toCalendarAccount(row);
    // Servers only send invitations from an address they know as the user's own.
    const address = row.discoveredAddresses.find((a) => a === row.email) ?? row.discoveredAddresses[0] ?? account.email;
    const organizer: Address = { name: ctx.store.listAccounts().find((a) => a.email.toLowerCase() === address)?.name ?? "", address };
    out.push(caldavSource({
      id: row.id, name: account.name, client: () => davClientFor(ctx, row), homeUrl: row.homeUrl, defaultUrl: row.defaultCalendarUrl, addresses: account.addresses, organizer,
      scheduling: row.scheduling, now: ctx.now,
    }));
  }
  const mac = ctx.getSettings().calendar.macCalendars ? macHelperOf(ctx) : null;
  if (mac) {
    const icloud = rows.some((r) => r.preset === "icloud");
    out.push(macSource(mac, (account) => emails.has(account.toLowerCase()) || (icloud && /^icloud$/i.test(account)) || rows.some((r) => r.kind === "caldav" && r.name.toLowerCase() === account.toLowerCase())));
  }
  return out;
}
