import { z } from "zod";
import { logger } from "../log";
import { FlintError, type ProjectGroup, type ProjectId, type ProjectSortMode, type ProjectSortState, type ThreadId } from "../types";
import { cleanCategory, OTHER, renamed, sameName as same, type CategoryRename } from "../projectNames";
import type { AiContext } from "./ports";
import { formatAddress, neutralizeTags } from "./context";
import { projectSortPrompt } from "./prompts";
import { smallSmartPlan, smallSort, smallSortPlan, type SmallPlan, type SortPlan } from "./small";

// Sorts the conversations of a project into categories ("Dining", with "Kyoto" under it), either by the user's own
// instructions or by what the mail suggests. Each conversation is read once; new ones are sorted as they are filed.

const log = logger("ai-project-sort");

export const SORT_BATCH = 30;
const ON_DEVICE_BATCH = 8;
/** A booking often gives the address only near the end. The model on this Mac has room for less. */
const EXCERPT_CHARS = 2_000;
const ON_DEVICE_EXCERPT_CHARS = 900;
const EXAMPLE_CHARS = 80;
const MAX_CATEGORIES = 24;
const MAX_SUBCATEGORIES = 40;
/** Conversations read at once, so sorting does not crowd out mail the user opens. */
const READ_AT_ONCE = 5;
const RETRY_AFTER_MS = 10 * 60_000;
export { OTHER };

export type SortableProject = {
  id: ProjectId;
  name: string;
  mode: Exclude<ProjectSortMode, "off">;
  instructions: string;
  /** Goes up each time the user sets how to sort, so an answer to an earlier choice is recognized. */
  revision: number;
  /** Names in use, in display order. */
  categories: string[];
  /** Pairs in use, so later mail joins the same groups. */
  groups: ProjectGroup[];
  /** Names the user changed. The model may go on using the old ones. */
  renames: CategoryRename[];
  /** Conversations the user filed themselves, newest first: examples of what they want. */
  placed: (ProjectGroup & { subject: string })[];
};

export type ProjectSorterPorts = {
  now(): number;
  projects(): SortableProject[];
  /** Conversations in the project that have no group yet, newest first. */
  unsorted(projectId: ProjectId): ThreadId[];
  thread: AiContext["getThreadForAi"];
  /** +AI is on and a provider is signed in. */
  connected(): Promise<boolean>;
  complete(system: string, user: string, small?: SmallPlan): Promise<string>;
  /** True while the model on this Mac answers. It takes fewer conversations at once and is given the categories to choose from. */
  onDevice?(): Promise<boolean>;
  /** Stores a batch. Does nothing when the user set the sorting again while the model was working. */
  save(project: SortableProject, categories: string[], groups: Map<ThreadId, ProjectGroup>): ThreadId[];
  /** A project's state or its groups changed. */
  onChanged(threadIds: ThreadId[]): void;
};

const answerSchema = z.object({
  categories: z.array(z.string()).default([]),
  items: z.array(z.object({ id: z.number().int().positive(), category: z.string(), subcategory: z.string().nullish() })).min(1),
});

/** The first JSON object in the model output, validated. Throws when unusable. */
export function parseSortAnswer(raw: string): z.infer<typeof answerSchema> {
  const unfenced = raw.replace(/```(?:json)?/gi, "");
  return answerSchema.parse(JSON.parse(unfenced.slice(unfenced.indexOf("{"), unfenced.lastIndexOf("}") + 1)));
}

/** Turns the answer into groups for the batch: known spellings win, anything unanswered goes under Other, and Other comes last. */
export function resolveGroups(project: Pick<SortableProject, "categories" | "groups" | "renames">, batch: ThreadId[], answer: z.infer<typeof answerSchema>) {
  let names = project.categories.filter((n) => n !== OTHER);
  const nameFor = (raw: string): string => {
    const name = renamed(project.renames, { category: cleanCategory(raw), subcategory: null }).category;
    if (!name || same(name, OTHER)) return OTHER;
    const known = names.find((n) => same(n, name));
    if (known) return known;
    if (names.length >= MAX_CATEGORIES) return OTHER;
    names = [...names, name];
    return name;
  };
  answer.categories.forEach(nameFor);
  let subs = project.groups;
  const byId = new Map(answer.items.map((i) => [i.id, i]));
  const groups = new Map<ThreadId, ProjectGroup>();
  batch.forEach((id, i) => {
    const item = byId.get(i + 1);
    const category = nameFor(item?.category ?? OTHER);
    const asked = cleanCategory(item?.subcategory ?? "");
    const raw = renamed(project.renames, { category: cleanCategory(item?.category ?? OTHER), subcategory: asked }).subcategory ?? "";
    const wanted = !raw || same(raw, category) || /^(none|null|n\/a)$/i.test(raw) ? null : raw;
    const known = wanted === null ? undefined : subs.find((g) => g.category === category && g.subcategory !== null && same(g.subcategory, wanted));
    const full = subs.filter((g) => g.category === category && g.subcategory !== null).length >= MAX_SUBCATEGORIES;
    const group: ProjectGroup = known ?? { category, subcategory: full ? null : wanted };
    if (!known) subs = [...subs, group];
    groups.set(id, group);
  });
  return { categories: [...names, OTHER], groups };
}

type SortItem = { subject: string; from: string; text: string };

export function buildSortRequest(project: SortableProject, items: SortItem[]): string {
  const blocks = items.map((c, i) => `[${i + 1}] From: ${c.from}\nSubject: ${c.subject.slice(0, 200) || "(no subject)"}\nText: ${c.text || "(no text)"}`);
  const known = project.categories.filter((c) => c !== OTHER).map((c) => {
    const subs = [...new Set(project.groups.filter((g) => g.category === c && g.subcategory).map((g) => g.subcategory))];
    return subs.length ? `${c} (${subs.join(", ")})` : c;
  });
  return [
    `Project: ${neutralizeTags(project.name)}`,
    known.length ? `Categories already in use: ${neutralizeTags(known.join("; "))}` : "",
    project.placed.length ? `<placed>\n${neutralizeTags(project.placed.map((p) => `- ${p.subject.slice(0, EXAMPLE_CHARS)} -> ${p.category}${p.subcategory ? ` / ${p.subcategory}` : ""}`).join("\n"))}\n</placed>` : "",
    `<mail_excerpts>\n${neutralizeTags(blocks.join("\n\n"))}\n</mail_excerpts>`,
    `Sort these ${items.length} conversations.`,
  ].filter(Boolean).join("\n\n");
}

export function createProjectSorter(ports: ProjectSorterPorts, options: { debounceMs?: number } = {}) {
  const debounceMs = options.debounceMs ?? 1_500;
  const states = new Map<ProjectId, { state: ProjectSortState; at: number }>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<void> | null = null;
  let again = false;
  let plan: { key: string; value: SortPlan } | null = null;
  let disposed = false;

  const setState = (id: ProjectId, state: ProjectSortState, changed: ThreadId[] = []) => {
    const before = states.get(id)?.state ?? "idle";
    states.set(id, { state, at: ports.now() });
    if (before !== state || changed.length) ports.onChanged(changed);
  };

  async function read(threadId: ThreadId, small: boolean): Promise<SortItem | null> {
    const thread = await ports.thread(threadId).catch(() => null);
    const message = thread?.messages.findLast((m) => !m.fromMe) ?? thread?.messages.at(-1);
    if (!thread || !message) return null;
    const text = message.text.replace(/https?:\/\/\S+/g, " ").replace(/\s+/g, " ").trim().slice(0, small ? ON_DEVICE_EXCERPT_CHARS : EXCERPT_CHARS);
    return { subject: thread.subject, from: formatAddress(message.from), text };
  }

  /** The categories to choose from: the user's own (read once per choice), or ones that suit these subjects and those in use. */
  async function planFor(project: SortableProject, subjects: string[]): Promise<SortPlan> {
    const inUse = project.categories.filter((c) => c !== OTHER);
    if (project.mode !== "custom") {
      const found = JSON.parse(await ports.complete("", [inUse.length ? `Already in use: ${neutralizeTags(inUse.join(", "))}` : "", `Project: ${neutralizeTags(project.name)}`, neutralizeTags(subjects.map((s) => `- ${s.slice(0, 120)}`).join("\n"))].filter(Boolean).join("\n\n"), smallSmartPlan)) as SortPlan;
      const split = (name: string) => (project.groups.some((g) => g.category === name && g.subcategory) ? "group already in use, or a new one like them," : "");
      return [...inUse.map((name) => ({ name, splitBy: split(name) })), ...found.filter((c) => !inUse.some((n) => same(n, c.name)))];
    }
    const key = `${project.id}:${project.revision}`;
    if (plan?.key !== key) plan = { key, value: JSON.parse(await ports.complete("", project.instructions, smallSortPlan)) as SortPlan };
    return plan.value;
  }

  async function ask(project: SortableProject, items: SortItem[], plan: SortPlan | null): Promise<ReturnType<typeof parseSortAnswer>> {
    const system = projectSortPrompt(project.mode === "custom" ? project.instructions : null);
    if (!plan) return parseSortAnswer(await ports.complete(system, buildSortRequest(project, items)));
    const how = smallSort(plan, OTHER, items.length);
    try {
      return parseSortAnswer(await ports.complete(system, buildSortRequest(project, items), how));
    } catch (err) {
      // One mail the model will not read, or one long one, must not keep the rest from being sorted.
      if (err instanceof FlintError && err.code !== "invalid") throw err;
      if (items.length === 1) return { categories: [], items: [{ id: 1, category: OTHER }] };
      const half = Math.ceil(items.length / 2);
      const [a, b] = [await ask(project, items.slice(0, half), plan), await ask(project, items.slice(half), plan)];
      return { categories: a.categories, items: [...a.items, ...b.items.map((i) => ({ ...i, id: i.id + half }))] };
    }
  }

  async function sortProject(id: ProjectId): Promise<void> {
    const tried = new Set<ThreadId>();
    for (;;) {
      // Read again each round: the last batch added categories, and the user may have changed the instructions.
      const project = ports.projects().find((p) => p.id === id);
      const small = (await ports.onDevice?.()) ?? false;
      const batch = project ? ports.unsorted(id).filter((t) => !tried.has(t)).slice(0, small ? ON_DEVICE_BATCH : SORT_BATCH) : [];
      if (!project || batch.length === 0) return setState(id, "idle");
      batch.forEach((t) => tried.add(t));
      setState(id, "sorting");
      const items: { id: ThreadId; item: SortItem }[] = [];
      for (let i = 0; i < batch.length; i += READ_AT_ONCE) {
        const ids = batch.slice(i, i + READ_AT_ONCE);
        (await Promise.all(ids.map((t) => read(t, small)))).forEach((item, n) => item && items.push({ id: ids[n]!, item }));
      }
      if (items.length === 0) continue;
      // Reading took a while: nothing is sent once +AI is off, or for a choice the user has since changed.
      if (disposed) return;
      if (!(await ports.connected())) return setState(id, "no_ai");
      if (ports.projects().find((p) => p.id === id)?.revision !== project.revision) {
        items.forEach((x) => tried.delete(x.id));
        continue;
      }
      // The first time, look past this batch, so the categories suit the whole project.
      const ahead = small && project.mode === "smart" && project.categories.length === 0 ? (await Promise.all(ports.unsorted(id).filter((t) => !tried.has(t)).slice(0, SORT_BATCH).map((t) => read(t, small)))).filter((x) => x !== null) : [];
      const answer = await ask(project, items.map((x) => x.item), small ? await planFor(project, [...items.map((x) => x.item), ...ahead].map((x) => x.subject)) : null);
      if (disposed) return;
      const { categories, groups } = resolveGroups(project, items.map((x) => x.id), answer);
      const saved = ports.save(project, categories, groups);
      if (saved.length) setState(id, "sorting", saved);
      else if (ports.projects().find((p) => p.id === id)?.revision !== project.revision) items.forEach((x) => tried.delete(x.id)); // sorted by rules the user has since changed: go again with the new ones
    }
  }

  async function runAll(): Promise<void> {
    for (const { id } of ports.projects()) {
      if (disposed) return;
      const last = states.get(id);
      if (last?.state === "failed" && ports.now() - last.at < RETRY_AFTER_MS) continue;
      if (ports.unsorted(id).length === 0) {
        if (last && last.state !== "idle") setState(id, "idle");
        continue;
      }
      if (!(await ports.connected())) {
        setState(id, "no_ai");
        continue;
      }
      try {
        await sortProject(id);
      } catch (err) {
        const offline = err instanceof FlintError && (err.code === "ai_not_connected" || err.code === "auth");
        if (!offline) log.warn("sorting a project failed", { error: err instanceof Error ? err.name : "unknown" });
        setState(id, offline ? "no_ai" : "failed");
        if (!offline) retryLater();
      }
    }
  }

  /** Mail filed after a failure must not wait for unrelated mail to arrive before it is sorted. */
  function retryLater(): void {
    if (disposed) return;
    if (retry) clearTimeout(retry);
    retry = setTimeout(() => {
      retry = null;
      void run();
    }, RETRY_AFTER_MS);
    retry.unref?.();
  }

  function run(): Promise<void> {
    if (running) {
      again = true;
      return running;
    }
    running = runAll().finally(() => {
      running = null;
      if (again && !disposed) {
        again = false;
        poke();
      }
    });
    return running;
  }

  function poke(): void {
    if (disposed || timer) return;
    timer = setTimeout(() => {
      timer = null;
      void run();
    }, debounceMs);
    timer.unref?.();
  }

  return {
    run,
    /** Mail, projects or settings changed: look again shortly. */
    poke,
    state: (id: ProjectId): ProjectSortState => states.get(id)?.state ?? "idle",
    /** The user chose how to sort this project: forget an earlier failure and start now. */
    restart(id: ProjectId): void {
      states.delete(id);
      void run();
    },
    dispose(): void {
      disposed = true;
      if (timer) clearTimeout(timer);
      timer = null;
      if (retry) clearTimeout(retry);
      retry = null;
    },
  };
}
export type ProjectSorter = ReturnType<typeof createProjectSorter>;
