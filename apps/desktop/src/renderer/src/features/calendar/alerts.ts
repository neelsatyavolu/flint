export const ALERT_CHOICES = [0, 5, 10, 15, 30, 60, 120, 1440, 2880, 10080] as const;
/** "10 minutes before". */
export function alertText(minutes: number): string {
  if (minutes === 0) return "When it starts";
  const [n, unit] = minutes % 10080 === 0 ? [minutes / 10080, "week"] : minutes % 1440 === 0 ? [minutes / 1440, "day"] : minutes % 60 === 0 ? [minutes / 60, "hour"] : [minutes, "minute"];
  return `${n} ${unit}${n === 1 ? "" : "s"} before`;
}
/** "30 minutes, 5 minutes before"; "No alert" for none. */
export function alertsText(list: readonly number[]): string {
  if (!list.length) return "No alert";
  const all = [...list].sort((a, b) => b - a).map(alertText);
  return all.map((t, i) => (i < all.length - 1 && all[i + 1]!.endsWith(" before") ? t.replace(/ before$/, "") : i ? t[0]!.toLowerCase() + t.slice(1) : t)).join(", ");
}
/** As many as Google keeps on one event. */
export const ALERTS_MAX = 5;
export const toggleAlert = (list: readonly number[], m: number): number[] => (list.includes(m) ? list.filter((x) => x !== m) : list.length < ALERTS_MAX ? [...list, m].sort((a, b) => a - b) : [...list]);
