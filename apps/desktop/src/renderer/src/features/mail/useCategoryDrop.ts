import { useEffect, useMemo, useState, type DragEvent } from "react";
import type { ProjectGroup } from "@flint/core";
import type { DisplayRow } from "../../state/grouping";
import { parseDraggedThreads, THREADS_MIME } from "../../shell/NavItem";

export const NEW_CATEGORY = "new";
export type CategorySection = { key: string; group: ProjectGroup; top: number; height: number };

/** The parts of a sorted project's list that take a drop: each category with its heading and rows. */
export function categorySections(rows: readonly DisplayRow[], offsets: readonly number[], heights: readonly number[]): CategorySection[] {
  const out: CategorySection[] = [];
  let open = false;
  rows.forEach((r, i) => {
    if (r.kind === "label") {
      open = r.group !== undefined;
      if (r.group) out.push({ key: r.key, group: r.group, top: offsets[i] ?? 0, height: heights[i] ?? 0 });
    } else if (open) {
      const last = out[out.length - 1]!;
      out[out.length - 1] = { ...last, height: last.height + (heights[i] ?? 0) };
    }
  });
  return out;
}

/** Drag conversations onto a category, or onto the "New category" strip that shows while dragging. */
export function useCategoryDrop(sections: CategorySection[], canvas: () => HTMLElement | null, active: boolean, onDrop: (ids: number[], to: ProjectGroup | null) => void) {
  const [dragging, setDragging] = useState(false);
  const [over, setOver] = useState<string | null>(null);

  // A row scrolled away mid-drag is gone from the page and never says the drag ended. The pointer only moves again once it has.
  useEffect(() => {
    if (!dragging) return;
    const end = () => { setDragging(false); setOver(null); };
    const events = ["dragend", "drop", "pointermove"] as const;
    events.forEach((e) => window.addEventListener(e, end));
    return () => events.forEach((e) => window.removeEventListener(e, end));
  }, [dragging]);

  const at = (e: DragEvent): string | null => {
    if ((e.target as Element).closest?.("[data-new-category]")) return NEW_CATEGORY;
    const box = canvas()?.getBoundingClientRect();
    if (!box) return null;
    const y = e.clientY - box.top;
    return sections.find((s) => y >= s.top && y < s.top + s.height)?.key ?? null;
  };
  const accepts = (e: DragEvent) => active && e.dataTransfer.types.includes(THREADS_MIME);

  const handlers = {
    // Changing the page during dragstart makes Chromium drop the drag, so the strip comes in just after.
    onDragStart: () => { if (active) setTimeout(() => setDragging(true), 0); },
    onDragOver: (e: DragEvent) => {
      if (!accepts(e)) return;
      const key = at(e);
      setOver(key);
      if (key === null) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
    },
    onDragLeave: (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null); },
    onDrop: (e: DragEvent) => {
      if (!accepts(e)) return;
      const key = at(e);
      setDragging(false);
      setOver(null);
      if (key === null) return;
      e.preventDefault();
      const ids = parseDraggedThreads(e.dataTransfer.getData(THREADS_MIME));
      if (ids.length) onDrop(ids, sections.find((s) => s.key === key)?.group ?? null);
    },
  };
  const target = useMemo(() => sections.find((s) => s.key === over) ?? null, [sections, over]);
  return { dragging: dragging && active, target, overNew: over === NEW_CATEGORY, handlers };
}
