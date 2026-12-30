import { at, dateOf, dayOf, dayText } from "./dates";

const CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const ORDINAL = ["first", "second", "third", "fourth", "last"];
const untilOf = (rule: string): string | null => /UNTIL=(\d{4})(\d{2})(\d{2})/.exec(rule)?.slice(1, 4).join("-") ?? null;
const bare = (rule: string): string => rule.split(";").filter((p) => !/^(UNTIL|COUNT|WKST)=/.test(p)).sort().join(";");

/** The repeats people pick, worded for the day the event starts. */
export function repeatChoices(day: string): { value: string; label: string }[] {
  const d = dateOf(day);
  const code = CODES[d.getDay()]!;
  const name = dayText(day, { weekday: "long" });
  const nth = Math.ceil(d.getDate() / 7);
  return [
    { value: "", label: "Doesn't repeat" },
    { value: "FREQ=DAILY", label: "Every day" },
    { value: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", label: "Every weekday" },
    { value: `FREQ=WEEKLY;BYDAY=${code}`, label: `Every ${name}` },
    { value: `FREQ=WEEKLY;INTERVAL=2;BYDAY=${code}`, label: `Every other ${name}` },
    { value: `FREQ=MONTHLY;BYMONTHDAY=${d.getDate()}`, label: `Every month on day ${d.getDate()}` },
    { value: `FREQ=MONTHLY;BYDAY=${nth > 4 ? -1 : nth}${code}`, label: `Every month on the ${ORDINAL[nth - 1]} ${name}` },
    { value: "FREQ=YEARLY", label: `Every year on ${dayText(day, { month: "long", day: "numeric" })}` },
  ];
}
/** The choice a rule matches, or the rule itself when it is something else. */
export const choiceOf = (rule: string | null, day: string): string => (rule ? repeatChoices(day).find((c) => bare(c.value) === bare(rule))?.value ?? rule : "");
export const lastDayOf = (rule: string | null): string | null => {
  if (!rule) return null;
  const stamp = /UNTIL=(\d{8})T(\d{2})(\d{2})(\d{2})Z/.exec(rule);
  const plain = untilOf(rule);
  return stamp && plain ? dayOf(Date.parse(`${plain}T${stamp[2]}:${stamp[3]}:${stamp[4]}Z`)) : plain;
};
/** The rule with its last day set, or without one. */
export function endingOn(rule: string, last: string | null, allDay: boolean): string {
  const open = rule.split(";").filter((p) => !/^(UNTIL|COUNT)=/.test(p)).join(";");
  if (!last) return open;
  return `${open};UNTIL=${allDay ? last.replaceAll("-", "") : `${new Date(at(last, 1439)).toISOString().slice(0, 16).replace(/[-:]/g, "")}59Z`}`;
}
