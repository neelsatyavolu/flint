// Turns "Lunch with Ana tomorrow 12:30 at Tartine" into an event. Reads English; what it can't place stays in the title.
import { addDays } from "./days";

export type QuickEvent = {
  title: string;
  /** Local day and minutes after midnight. `minutes` null: an all-day event. */
  date: string; minutes: number | null; length: number;
  /** All-day only: how many days. */
  days: number;
  rrule: string | null; location: string | null; guests: string[]; alerts: number[] | null; meet: boolean;
  /** Something in the text was a day or a time. */
  dated: boolean;
  /** Which of them the text itself named; the rest is filled in from the context. */
  says: { day: boolean; time: boolean; length: boolean };
};
export type QuickContext = {
  today: string; nowMinutes: number; defaultMinutes: number;
  /** Reads only the day and time, and leaves everything else in the title (reminders hold nothing else). */
  whenOnly?: boolean;
};

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const DAY = "sun(?:day)?s?|mon(?:day)?s?|tue(?:s(?:day)?)?s?|wed(?:nesday)?s?|thu(?:r(?:s(?:day)?)?)?s?|fri(?:day)?s?|sat(?:urday)?s?";
const MONTH = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const CLOCK = String.raw`(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a|p)?|noon|midnight`;
const WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, half: 0.5 };
const CODE = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

const dayIndex = (w: string): number => DAYS.findIndex((d) => d.startsWith(w.toLowerCase().slice(0, 3)));
const monthIndex = (w: string): number => MONTHS.findIndex((m) => m.startsWith(w.toLowerCase().slice(0, 3)));
const weekdayOf = (date: string): number => new Date(`${date}T00:00:00Z`).getUTCDay();
const amount = (w: string): number => WORDS[w.toLowerCase()] ?? Number(w);
const real = (y: number, m: number, d: number): string | null => {
  const at = new Date(Date.UTC(y, m, d));
  return at.getUTCMonth() === m && at.getUTCDate() === d ? at.toISOString().slice(0, 10) : null;
};

type Clock = { minutes: number; sure: boolean };
function clock(text: string): Clock | null {
  const t = text.trim().toLowerCase();
  if (t === "noon") return { minutes: 720, sure: true };
  if (t === "midnight") return { minutes: 0, sure: true };
  const m = /^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a|p)?$/.exec(t);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (h > 24 || min > 59 || (m[3] && (h > 12 || h === 0))) return null;
  if (m[3]?.startsWith("p") && h < 12) h += 12;
  if (m[3]?.startsWith("a") && h === 12) h = 0;
  return { minutes: (h % 24) * 60 + min, sure: Boolean(m[3]) || h > 12 || h === 0 || /^0\d/.test(t) };
}
/** "at 3" is the afternoon and "at 9" the morning, unless it is dinner. */
const guess = (c: Clock, evening = false): number => (!c.sure && c.minutes < 720 && (c.minutes < 7 * 60 || evening) ? c.minutes + 720 : c.minutes);
const EVENING = /\b(dinner|drinks|supper|party|movie|concert|date night)\b/i;

export function parseQuickEvent(text: string, ctx: QuickContext): QuickEvent {
  let rest = ` ${text.replace(/\s+/g, " ")} `;
  const take = (re: RegExp): RegExpExecArray | null => {
    const m = re.exec(rest);
    if (m) rest = `${rest.slice(0, m.index)} ${rest.slice(m.index + m[0].length)}`.replace(/\s+/g, " ");
    return m;
  };
  /** For what a reminder has no field for. */
  const takeMore = (re: RegExp): RegExpExecArray | null => (ctx.whenOnly ? null : take(re));
  const guests: string[] = [];
  for (let m = takeMore(/\s(?:with |invite |and |,\s?)*([\w.+-]+@[\w-]+(?:\.[\w-]+)+)(?=[\s,;])/i); m; m = takeMore(/\s(?:with |invite |and |,\s?)*([\w.+-]+@[\w-]+(?:\.[\w-]+)+)(?=[\s,;])/i)) guests.push(m[1]!.toLowerCase());
  const meet = takeMore(/\s(?:on |over |via |with )?(?:a )?(?:google meet|video ?call link|meet link)(?=\s)/i) !== null;

  // Alerts: "alert 10 minutes before", "remind me 1 hour before".
  const alert = takeMore(/\s(?:alert|remind(?: me)?|reminder|notify me)\s+(\d+|an?|half an)\s*(m(?:in(?:ute)?s?)?|h(?:(?:ou)?rs?)?|d(?:ays?)?)(?:\s+(?:before|early|earlier))?(?=\s)/i);
  const alerts = alert ? [Math.round(amount(alert[1]!.split(" ")[0]!) * (/^m/i.test(alert[2]!) ? 1 : /^h/i.test(alert[2]!) ? 60 : 1440))] : null;

  // Repeats.
  let rrule: string | null = null;
  let repeatDay: number | null = null;
  const until = takeMore(new RegExp(String.raw`\suntil\s+(${MONTH})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?(?=\s)`, "i"));
  const times = takeMore(/\s(?:for\s+)?(\d{1,3})\s+times(?=\s)/i);
  const every = takeMore(new RegExp(String.raw`\s(?:every|each)\s+(?:(other|\d+|two|three|four)\s+)?((?:${DAY})(?:(?:\s*,\s*|\s+and\s+|\s*&\s*)(?:${DAY}))*|weekdays?|weekends?|days?|weeks?|months?|years?|morning|afternoon|evening|night)(?=[\s,])`, "i"));
  if (every) {
    const gap = every[1] ? (every[1].toLowerCase() === "other" ? 2 : amount(every[1])) : 1;
    const unit = every[2]!.toLowerCase();
    const interval = gap > 1 ? `;INTERVAL=${gap}` : "";
    if (/^weekday/.test(unit)) rrule = "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR";
    else if (/^weekend/.test(unit)) rrule = "FREQ=WEEKLY;BYDAY=SA,SU";
    else if (/^(day|morning|afternoon|evening|night)/.test(unit)) rrule = `FREQ=DAILY${interval}`;
    else if (/^week/.test(unit)) rrule = `FREQ=WEEKLY${interval}`;
    else if (/^month/.test(unit)) rrule = `FREQ=MONTHLY${interval}`;
    else if (/^year/.test(unit)) rrule = `FREQ=YEARLY${interval}`;
    else {
      const list = [...unit.matchAll(new RegExp(DAY, "gi"))].map((m) => dayIndex(m[0]));
      rrule = `FREQ=WEEKLY${interval};BYDAY=${list.map((d) => CODE[d]).join(",")}`;
      const from = weekdayOf(ctx.today);
      repeatDay = [...list].sort((a, b) => ((a - from + 7) % 7) - ((b - from + 7) % 7))[0]!;
    }
    // "every morning" still names a time of day.
    if (/^(morning|afternoon|evening|night)$/.test(unit)) rest += `${unit} `;
  } else {
    const word = takeMore(/\s(daily|weekly|biweekly|monthly|yearly|annually)(?=\s)/i)?.[1]!.toLowerCase();
    if (word) rrule = word === "biweekly" ? "FREQ=WEEKLY;INTERVAL=2" : `FREQ=${word === "annually" ? "YEARLY" : word.toUpperCase()}`;
  }

  // Length, then times: "for 45 min" must not be read as a clock.
  const span = takeMore(/\sfor\s+(?:(\d+(?:\.\d+)?|an?|one|two|three|four|five|six|half an)\s*(hours?|hrs?|h|minutes?|mins?|m|days?)(?:\s*(?:and\s*)?(?:(\d+)\s*(?:minutes?|mins?|m)|(a half)))?)(?=\s)/i)
    ?? takeMore(/(?<!\sin)\s(\d+(?:\.\d+)?)\s?(hours?|hrs?|h|minutes?|mins?)(?:\s*(\d+)\s*(?:minutes?|mins?|m))?(?=\s)/i);
  let length: number | null = null;
  let days = 1;
  if (span) {
    const n = amount(span[1]!.split(" ")[0]!);
    if (/^d/i.test(span[2]!)) days = Math.max(1, Math.round(n));
    else length = Math.round(/^h/i.test(span[2]!) ? n * 60 + Number(span[3] ?? 0) + (span[4] ? 30 : 0) : n);
  }
  let minutes: number | null = null;
  const range = take(new RegExp(String.raw`\s(?:from |at |@\s?)?(${CLOCK})\s*(?:-|–|—|to|until|till)\s*(${CLOCK})(?=[\s,])`, "i"));
  if (range) {
    const parts = range[0].trim().replace(/^(?:from |at |@\s?)/i, "").split(/\s*(?:-|–|—|\bto\b|\buntil\b|\btill\b)\s*/i);
    const [a, b] = [clock(parts[0]!), clock(parts[1]!)];
    // "10-12 people" or "3-4" with nothing else around is not a time.
    if (a && b && (a.sure || b.sure || /:|from |at |@/.test(range[0]))) {
      let end = b.sure ? b.minutes : guess(b);
      let start = a.sure ? a.minutes : b.sure && a.minutes < 720 && b.minutes >= 720 && a.minutes + 720 < b.minutes + (b.minutes === 720 ? 720 : 0) ? a.minutes + 720 : a.minutes;
      if (!a.sure && !b.sure) start = guess(a);
      if (end <= start && !b.sure) end += 720;
      if (end <= start) end += 1440;
      minutes = start;
      length = end - start;
    } else rest += `${range[0].trim()} `;
  }
  if (minutes === null) {
    const at = take(/\s(?:at |@\s?|by )(\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm|a|p)?|noon|midnight)(?=[\s,])/i) ?? take(/\s(\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)|\d{1,2}:\d{2}|noon|midnight)(?=[\s,])/i);
    const c = at ? clock(at[1]!) : null;
    if (c) minutes = guess(c, EVENING.test(text));
  }

  // The day.
  let date: string | null = null;
  const year = Number(ctx.today.slice(0, 4));
  const later = (m: number, d: number, y?: string): string | null => {
    const day = real(y ? Number(y.length === 2 ? `20${y}` : y) : year, m, d);
    return day && !y && day < ctx.today ? real(year + 1, m, d) : day;
  };
  const named = take(new RegExp(String.raw`\s(?:on )?(?:(?:${DAY}),? )?(${MONTH})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s*(?:-|–|to|through)\s*(\d{1,2})(?:st|nd|rd|th)?)?(?:,?\s+(\d{4}))?(?=[\s,])`, "i"));
  if (named) {
    date = later(monthIndex(named[1]!), Number(named[2]), named[4]);
    if (named[3] && Number(named[3]) > Number(named[2])) days = Number(named[3]) - Number(named[2]) + 1;
  }
  if (!date) {
    const flipped = take(new RegExp(String.raw`\s(?:on )?(?:the )?(\d{1,2})(?:st|nd|rd|th)?\s+(?:of )?(${MONTH})(?:,?\s+(\d{4}))?(?=[\s,])`, "i"));
    if (flipped) date = later(monthIndex(flipped[2]!), Number(flipped[1]), flipped[3]);
  }
  if (!date) {
    const slash = take(/\s(?:on )?(?:(\d{4})-(\d{2})-(\d{2})|(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?)(?=[\s,])/i);
    if (slash) date = slash[1] ? real(Number(slash[1]), Number(slash[2]) - 1, Number(slash[3])) : later(Number(slash[4]) - 1, Number(slash[5]), slash[6]);
  }
  if (!date) {
    const near = take(/\s(?:the )?(day after tomorrow|today|tonight|tomorrow|tmrw?|tmw)(?=[\s,])/i)?.[1]!.toLowerCase();
    if (near) {
      date = near === "today" || near === "tonight" ? ctx.today : addDays(ctx.today, near.startsWith("day") ? 2 : 1);
      if (near === "tonight") rest += "evening ";
    }
  }
  if (!date) {
    const ahead = take(/\sin (\d+|an?|two|three|four) (days?|weeks?|months?|hours?|minutes?|mins?)(?=[\s,])/i);
    if (ahead) {
      const n = amount(ahead[1]!);
      const unit = ahead[2]!.toLowerCase();
      if (/^[hm](our|in)/.test(unit)) {
        const at = ctx.nowMinutes + n * (unit.startsWith("h") ? 60 : 1);
        date = addDays(ctx.today, Math.floor(at / 1440));
        minutes = at % 1440;
      } else if (unit.startsWith("month")) {
        const [y, m, d] = ctx.today.split("-").map(Number) as [number, number, number];
        date = real(y, m - 1 + n, 1)!.slice(0, 8) + String(Math.min(d, new Date(Date.UTC(y, m + n, 0)).getUTCDate())).padStart(2, "0");
      } else date = addDays(ctx.today, n * (unit.startsWith("w") ? 7 : 1));
    }
  }
  if (!date) {
    const week = take(/\snext week(?=[\s,])/i) !== null;
    const day = take(new RegExp(String.raw`\s(?:(next|this|on|coming) )?(${DAY})(?=[\s,])`, "i"));
    const today = weekdayOf(ctx.today);
    if (day) {
      const ahead = (dayIndex(day[2]!) - today + 7) % 7 || 7;
      // "next Friday" is the one in the coming week, not the one two days away.
      const monday = (today + 6) % 7;
      date = week || /^next$/i.test(day[1] ?? "") ? addDays(ctx.today, 7 - monday + ((dayIndex(day[2]!) + 6) % 7)) : addDays(ctx.today, ahead);
    } else if (week) date = addDays(ctx.today, 7 - ((today + 6) % 7));
  }
  const allDay = take(/\sall[- ]day(?=\s)/i) !== null;
  const part = take(/\s(?:in the |this )?(morning|afternoon|evening|night)(?=[\s,])/i)?.[1]!.toLowerCase();
  if (part) {
    if (minutes === null && !allDay) minutes = { morning: 540, afternoon: 840, evening: 1140, night: 1200 }[part as "morning"]!;
    else if (minutes !== null && part !== "morning" && minutes < 720 && minutes >= 60) minutes += 720;
  }

  const says = { day: date !== null || repeatDay !== null, time: minutes !== null && !allDay, length: length !== null || days > 1 };
  const dated = date !== null || minutes !== null || rrule !== null || allDay;
  if (date === null) date = repeatDay !== null ? addDays(ctx.today, (repeatDay - weekdayOf(ctx.today) + 7) % 7) : ctx.today;
  if (dated && minutes !== null && !/\d{4}/.test(text) && date === ctx.today && minutes <= ctx.nowMinutes && !/\b(today|tonight|this)\b/i.test(text)) date = addDays(date, repeatDay !== null ? 7 : 1);
  if (allDay) minutes = null;
  if (rrule && until) {
    const end = later(monthIndex(until[1]!), Number(until[2]), until[3]);
    if (end) rrule += `;UNTIL=${end.replaceAll("-", "")}${minutes === null ? "" : "T235959Z"}`;
  } else if (rrule && times) rrule += `;COUNT=${times[1]}`;

  const place = takeMore(/\s@\s*([^\s,@][^,@]*?)\s*(?=,|\s(?:with|for|on)\s|\s$)/i) ?? takeMore(/\s(?:at|in)\s+((?:the\s+)?[A-Z0-9][^,]*?)\s*(?=,|\s(?:with|for|on)\s|\s$)/) ?? takeMore(/\sat\s+([^,]+?)\s*(?=,|\s(?:with|for|on)\s|\s$)/i);
  const location = place?.[1]?.trim() || null;
  const title = rest.replace(/\s+([,;])/g, "$1").replace(/^[\s,;:-]+|[\s,;:-]+$/g, "").replace(/\s+(?:on|at|from|for|with|,)$/i, "").replace(/\s+/g, " ").trim();
  return {
    title: title ? title[0]!.toUpperCase() + title.slice(1) : "", date, minutes, length: length ?? (minutes === null ? 1440 : ctx.defaultMinutes), days, rrule, location, guests: [...new Set(guests)], alerts, meet, dated, says,
  };
}
