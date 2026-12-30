import type { ProjectGroup } from "./types";

/** Where everything that fits no category goes. Always there, always last, never renamed. */
export const OTHER = "Other";
const MAX_NAME = 40;

/** Category names go into requests to the model, and may come from one that read mail: plain words on one line only. */
export const cleanCategory = (name: string): string => name.replace(/[\p{C}<>{}[\]();|]/gu, " ").replace(/\s+/g, " ").trim().slice(0, MAX_NAME).trim();
export const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** A category (`subcategory` null) or a subcategory the user gave another name. */
export type CategoryRename = { from: ProjectGroup; to: string };

/** What a category or a pair is called now. Later renames build on earlier ones. */
export function renamed(renames: readonly CategoryRename[], group: ProjectGroup): ProjectGroup {
  return renames.reduce<ProjectGroup>((g, r) => {
    if (!sameName(g.category, r.from.category)) return g;
    if (r.from.subcategory === null) return { category: r.to, subcategory: r.to === OTHER ? null : g.subcategory };
    return g.subcategory !== null && sameName(g.subcategory, r.from.subcategory) ? { ...g, subcategory: r.to } : g;
  }, group);
}
