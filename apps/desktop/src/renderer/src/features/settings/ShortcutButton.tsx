import { useState } from "react";
import { Button } from "../../ui";
import { acceleratorFromEvent, formatAccelerator } from "./accelerator";

/** Records a shortcut that works in every app. Delete turns it off. */
export function ShortcutButton({ label, value, disabled, onChange }: { label: string; value: string; disabled?: boolean; onChange: (accelerator: string) => void }) {
  const [on, setOn] = useState(false);
  const key = (e: React.KeyboardEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape") return setOn(false);
    const next = e.key === "Backspace" || e.key === "Delete" ? "" : acceleratorFromEvent(e.nativeEvent);
    if (next === null) return;
    setOn(false);
    onChange(next);
  };
  return on
    ? <Button variant="ghost" autoFocus aria-label={label} onKeyDown={key} onBlur={() => setOn(false)}>Press keys… (Delete turns it off)</Button>
    : <Button variant="ghost" aria-label={label} disabled={disabled} onClick={() => setOn(true)}>{value ? formatAccelerator(value) : "Off"}</Button>;
}
