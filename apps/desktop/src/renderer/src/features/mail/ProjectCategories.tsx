import { useEffect } from "react";
import clsx from "clsx";
import type { ProjectSortState } from "@flint/core";
import { flint } from "../../lib/api";
import { useSidebar } from "../../state/AppContext";
import { listStore, useList } from "../../state/listStore";
import { navStore, useNav } from "../../state/nav";
import { useToast } from "../../ui";
import styles from "./ProjectCategories.module.css";

const NOTE: Record<Exclude<ProjectSortState, "idle">, string> = {
  sorting: "Sorting into categories…",
  failed: "Couldn't sort the new conversations.",
  no_ai: "Connect +AI to sort this project.",
};

/** The project the list is showing. None while a search covers it. */
function useListedProject() {
  const id = useNav((s) => (s.view === "project" && !(s.searchOpen && s.search.trim()) ? s.projectId : null));
  return useSidebar()?.projects.find((p) => p.id === id);
}

/** The list shows a project that sorts, whether or not anything is sorted yet. */
export const useSortsProject = (): boolean => {
  const project = useListedProject();
  return project !== undefined && project.sort !== "off";
};

/** Keeps the list grouped by the project's categories. Draws nothing, so sidebar updates do not redraw the list. */
export function ProjectOrder() {
  const project = useListedProject();
  // Until something is sorted the list keeps its dates: one "Not sorted yet" heading over everything says less.
  const categories = project && project.sort !== "off" && project.categories.length > 0 ? project.categories : null;
  useEffect(() => listStore.getState().setCategories(categories), [categories]);
  useEffect(() => () => listStore.getState().setCategories(null), []);
  return null;
}

/** Says when sorting is under way or stuck. */
export function ProjectSortNote() {
  const project = useListedProject();
  const toast = useToast();
  const empty = useList((s) => s.entries.length === 0);
  if (!project || project.sort === "off" || project.sortState === "idle" || empty) return null;
  const retry = () => void flint.setProjectSort(project.id, { mode: project.sort, instructions: project.instructions })
    .catch(() => toast.show({ message: "Couldn't start sorting. Try again.", level: "error" }));
  return (
    <div className={clsx("t-label", styles.note)} role="status">
      <span className={project.sortState === "sorting" ? styles.busy : undefined}>{NOTE[project.sortState]}</span>
      {project.sortState === "failed" ? <button type="button" className={styles.action} onClick={retry}>Try again</button> : null}
      {project.sortState === "no_ai" ? <button type="button" className={styles.action} onClick={() => navStore.getState().openSettings("ai")}>Open settings</button> : null}
    </div>
  );
}
