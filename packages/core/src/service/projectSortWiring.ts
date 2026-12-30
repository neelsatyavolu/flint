import { createProjectSorter, type AiEngine, type ProjectSorter } from "../ai";
import type { AiContext } from "../ai/ports";
import type { Store } from "../store";
import type { Settings } from "../types";
import type { EventBus } from "./events";

/** Starts the project sorter and pokes it when mail, projects' mail or the AI connection changes. Idle while no project sorts. */
export function startProjectSorter(w: {
  store: Store;
  bus: EventBus;
  engine: Pick<AiEngine, "complete" | "status" | "usesOnDevice">;
  getSettings: () => Settings;
  now: () => number;
  thread: AiContext["getThreadForAi"];
}): { sorter: ProjectSorter; stop: () => void } {
  const { store, bus } = w;
  const sorter = createProjectSorter({
    now: w.now,
    projects: () => store.sortableProjects(),
    unsorted: (id) => store.unsortedThreads(id),
    thread: w.thread,
    connected: async () => w.getSettings().ai.enabled && (await w.engine.status()).connected,
    complete: (system, user, small) => w.engine.complete(system, user, small),
    onDevice: w.engine.usesOnDevice,
    save: (project, categories, groups) => store.saveProjectGroups(project, categories, groups),
    onChanged: (threadIds) => {
      bus.emit({ type: "projects" });
      const accountId = threadIds.length ? store.getThreadRows(threadIds[0]!)?.accountId : undefined;
      if (accountId) bus.emit({ type: "mail_changed", accountId, threadIds });
    },
  });
  const unsubscribe = bus.subscribe((e) => {
    if (e.type === "new_mail" || e.type === "mail_changed" || e.type === "settings") sorter.poke();
  });
  sorter.poke();
  return { sorter, stop: () => { unsubscribe(); sorter.dispose(); } };
}
