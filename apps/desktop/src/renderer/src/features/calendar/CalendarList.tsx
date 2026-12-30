import { useMemo } from "react";
import { Check } from "lucide-react";
import type { CalendarInfo } from "@flint/core";
import { Popover } from "../../ui";
import { colorVar } from "./look";
import styles from "./CalendarList.module.css";

/** Tints that stay apart from each other and readable in light and dark (DESIGN.md §5 "Calendar"). */
export const PALETTE: { name: string; value: string }[] = [
  { name: "Blue", value: "#3b7de0" }, { name: "Teal", value: "#22958f" }, { name: "Green", value: "#3f9b4f" }, { name: "Gold", value: "#b98a1d" }, { name: "Orange", value: "#d9702b" },
  { name: "Red", value: "#d0484e" }, { name: "Pink", value: "#c25ba8" }, { name: "Plum", value: "#8c62b8" }, { name: "Slate", value: "#66798c" }, { name: "Brown", value: "#94715a" },
];

/** Every calendar with a switch and its color, by account. */
export function CalendarList({ calendars, onChange }: { calendars: CalendarInfo[]; onChange: (id: string, patch: { visible?: boolean; color?: string }) => void }) {
  const groups = useMemo(() => {
    const map = new Map<string, CalendarInfo[]>();
    for (const c of calendars) { const k = `${c.sourceId}|${c.sourceName}`; map.set(k, [...(map.get(k) ?? []), c]); }
    return [...map];
  }, [calendars]);
  return (
    <div className={styles.lists}>
      {groups.map(([key, list]) => (
        <section key={key}>
          <h3 className={styles.source}>{list[0]!.sourceName}</h3>
          {list.map((c) => (
            <div key={c.id} className={styles.row} style={colorVar(c.color)}>
              <label className={styles.label}><input type="checkbox" checked={c.visible} onChange={(e) => onChange(c.id, { visible: e.target.checked })} /><span className={styles.box}><Check size={10} strokeWidth={3} /></span><span className={styles.name}>{c.name}</span></label>
              <Popover label={`Color of ${c.name}`} placement="bottom-end" className={styles.palette} trigger={<button type="button" className={styles.swatch} aria-label={`Color of ${c.name}`}><i /></button>}>
                {(close) => PALETTE.map((p) => <button key={p.value} type="button" aria-label={p.name} aria-pressed={p.value === c.color} className={styles.pick} style={colorVar(p.value)} onClick={() => { onChange(c.id, { color: p.value }); close(); }}>{p.value === c.color ? <Check size={13} strokeWidth={2.5} /> : null}</button>)}
              </Popover>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}
