import { differenceInCalendarDays, format, isSameDay, isSameYear } from "date-fns";
import type { Address } from "@flint/core";

/** List time like Spark: "3:49 PM" today, "Tue" within the week, "Oct 23" this year, else "Oct 23, 2024". */
export function formatListTime(ts: number, now: number = Date.now()): string {
  const d = new Date(ts);
  const n = new Date(now);
  if (isSameDay(d, n)) return format(d, "h:mm a");
  const diff = differenceInCalendarDays(n, d);
  if (diff > 0 && diff < 7) return format(d, "EEE");
  if (isSameYear(d, n)) return format(d, "MMM d");
  return format(d, "MMM d, yyyy");
}

/**
 * Relative time for "edited" and "updated" hints: "just now", "12 min ago", "2h ago", "yesterday", "3 days ago",
 * then the date. A time in the future (clock skew) reads as "just now".
 */
export function formatAgo(ts: number, now: number = Date.now()): string {
  const minutes = Math.floor((now - ts) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const days = differenceInCalendarDays(new Date(now), new Date(ts));
  if (days === 0 || minutes < 6 * 60) return `${Math.floor(minutes / 60)}h ago`;
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  return isSameYear(ts, now) ? format(ts, "MMM d") : format(ts, "MMM d, yyyy");
}

/** Message header time: "Oct 23, 2026, 3:49 PM". */
export function formatFullDate(ts: number): string {
  return format(new Date(ts), "MMM d, yyyy, h:mm a");
}

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const;

/**
 * Precomputes local-time epoch boundaries for `now` once so grouping thousands of thread rows
 * does integer comparisons instead of repeated date-fns allocations.
 */
export function createDateGrouper(now: number = Date.now()): (ts: number) => string {
  const n = new Date(now);
  const year = n.getFullYear();
  const month = n.getMonth();
  const date = n.getDate();
  const todayStart = new Date(year, month, date).getTime();
  const tomorrowStart = new Date(year, month, date + 1).getTime();
  const yesterdayStart = new Date(year, month, date - 1).getTime();
  const mondayOffset = (n.getDay() + 6) % 7;
  const weekStart = new Date(year, month, date - mondayOffset).getTime();
  const lastWeekStart = new Date(year, month, date - mondayOffset - 7).getTime();
  const yearStart = new Date(year, 0, 1).getTime();
  const nextYearStart = new Date(year + 1, 0, 1).getTime();

  return (ts: number): string => {
    if (ts >= todayStart && ts < tomorrowStart) return "Today";
    if (ts >= yesterdayStart && ts < todayStart) return "Yesterday";
    if (ts >= weekStart) return "This week";
    if (ts >= lastWeekStart) return "Last week";
    if (ts >= yearStart && ts < nextYearStart) return MONTH_NAMES[new Date(ts).getMonth()]!;
    return String(new Date(ts).getFullYear());
  };
}

/** Group label for list sections, in sentence case (DESIGN.md §3 Label). */
export function dateGroupLabel(ts: number, now: number = Date.now()): string {
  return createDateGrouper(now)(ts);
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  const text = value >= 10 ? Math.round(value).toString() : value.toFixed(1).replace(/\.0$/, "");
  return `${text} ${units[i]}`;
}

/** Name to show for one address: the display name, else the local part. */
export function displayName(addr: Address): string {
  const name = addr.name.trim();
  if (name) return name;
  return addr.address.split("@")[0] ?? addr.address;
}

export function firstName(addr: Address): string {
  return displayName(addr).split(/\s+/)[0] ?? displayName(addr);
}

/**
 * Sender line for a thread row. One participant shows the full display name;
 * several show first names ("Carla, Rodney"), with "+N" when over `max`.
 */
export function formatParticipants(list: Address[], max = 3): string {
  const seen = new Set<string>();
  const unique = list.filter((a) => {
    const k = a.address.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (unique.length === 0) return "";
  if (unique.length === 1) return displayName(unique[0]!);
  const names = unique.slice(0, max).map(firstName);
  const extra = unique.length - max;
  return extra > 0 ? `${names.join(", ")} +${extra}` : names.join(", ");
}

/** "Name <address>" for recipient fields. */
export function formatAddress(addr: Address): string {
  return addr.name.trim() ? `${addr.name.trim()} <${addr.address}>` : addr.address;
}

/** Recipients line: "to me, Carla". */
export function formatRecipients(to: Address[], selfAddresses: string[] = []): string {
  const selves = new Set(selfAddresses.map((s) => s.toLowerCase()));
  const names = to.map((a) => (selves.has(a.address.toLowerCase()) ? "me" : firstName(a)));
  return names.length ? `to ${names.join(", ")}` : "";
}

export function pluralize(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
