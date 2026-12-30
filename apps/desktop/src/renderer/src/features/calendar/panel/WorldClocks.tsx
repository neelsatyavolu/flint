import { useState } from "react";
import styles from "./WorldClocks.module.css";

const STEP = 15;
const city = (zone: string): string => zone.split("/").at(-1)!.replaceAll("_", " ");
/** Calendar days between here and there: "tomorrow", "yesterday" or nothing. */
function dayShift(zone: string, at: number): string {
  const key = (timeZone?: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  const [here, there] = [key(), key(zone)];
  return here === there ? "" : there > here ? "tomorrow" : "yesterday";
}
const clock = (at: number, timeZone?: string): string => new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", timeZone }).format(at);

/** The time elsewhere. The slider moves every clock at once, to find an hour that works. */
export function WorldClocks({ zones, now }: { zones: string[]; now: number }) {
  const [shift, setShift] = useState(0);
  const at = shift === 0 ? now : Math.round((now + shift * 60_000) / (STEP * 60_000)) * STEP * 60_000;
  return (
    <footer className={styles.clocks}>
      <div className={styles.row}>
        {[undefined, ...zones].map((z) => <div key={z ?? "here"} className={styles.clock}><span>{z ? city(z) : "Here"}</span><b>{clock(at, z)}</b><small>{z ? dayShift(z, at) : ""}</small></div>)}
      </div>
      <input type="range" min={-720} max={720} step={STEP} value={shift} aria-label="Move the clocks" aria-valuetext={clock(at)} onChange={(e) => setShift(Math.abs(Number(e.target.value)) < 20 ? 0 : Number(e.target.value))} onDoubleClick={() => setShift(0)} />
    </footer>
  );
}
