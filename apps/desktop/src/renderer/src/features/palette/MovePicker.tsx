import { useMemo } from "react";
import { Archive, Briefcase, Folder, FolderMinus, Inbox, Plus, Tag, Trash2 } from "lucide-react";
import type { Folder as FolderRow } from "@flint/core";
import { Picker, type PickerItem } from "../../shell/Picker";
import { useApp } from "../../state/AppContext";
import type { ThreadAction } from "../../state/actions";
import { groupName, parseGroup, sameGroup } from "../../state/grouping";
import { listStore, useList } from "../../state/listStore";
import { navStore, useNav } from "../../state/nav";
import { useThreadActions } from "../../state/useActions";
import { moveTargets } from "./moveTargets";

const I = { size: 14, strokeWidth: 1.5 } as const;

function iconFor(f: FolderRow) {
  if (f.role === "inbox") return <Inbox {...I} />;
  if (f.role === "archive") return <Archive {...I} />;
  if (f.role === "trash") return <Trash2 {...I} />;
  return <Folder {...I} />;
}

/** Move to a category of the sorted project on screen (or a new one, typed), to a project, or to a folder in the account of the first target thread. */
export function MovePicker() {
  const { sidebar, accounts } = useApp();
  const ids = useNav((s) => s.overlayIds);
  const { run } = useThreadActions();

  const folders = useMemo(() => {
    const accountId = listStore.getState().raw.find((i) => i.id === ids[0])?.accountId ?? accounts[0]?.id;
    return moveTargets(sidebar, accountId);
  }, [sidebar, accounts, ids]);

  const projects = sidebar?.projects ?? [];
  const openProject = useNav((s) => (s.view === "project" && !(s.searchOpen && s.search.trim()) ? s.projectId : undefined));
  const current = projects.find((p) => p.id === openProject);
  const raw = useList((s) => s.raw);
  const sorted = current && current.sort !== "off" ? current : null;
  const groups = useMemo(() => {
    if (!sorted) return [];
    const moving = raw.filter((i) => ids.includes(i.id));
    const used = raw.flatMap((i) => (i.group ? [i.group] : []));
    return sorted.categories
      .flatMap((category) => [{ category, subcategory: null }, ...used.filter((g) => g.category === category && g.subcategory).sort((a, b) => a.subcategory!.localeCompare(b.subcategory!))])
      .filter((g, i, all) => all.findIndex((x) => sameGroup(x, g)) === i && !(moving.length > 0 && moving.every((m) => sameGroup(m.group, g))));
  }, [sorted, raw, ids]);
  const rows: (PickerItem & { action: ThreadAction })[] = [
    ...(sorted ? groups.map((group) => ({ id: `c${groupName(group)}`, label: groupName(group), icon: <Tag {...I} />, group: "Categories", action: { type: "projectCategory" as const, projectId: sorted.id, group } })) : []),
    ...projects.filter((p) => p !== current).map((p) => ({ id: `p${p.id}`, label: p.name, icon: <Briefcase {...I} />, group: "Projects", action: { type: "project" as const, projectId: p.id, projectName: p.name } })),
    ...(current ? [{ id: "leave", label: `Remove from ${current.name}`, icon: <FolderMinus {...I} />, group: "Projects", action: { type: "project" as const, projectId: null, projectName: current.name } }] : []),
    ...folders.map((f) => ({
      id: `f${f.id}`, label: f.name, icon: iconFor(f), ...(projects.length ? { group: "Folders" } : {}),
      action: f.role === "inbox" ? { type: "inbox" as const } : { type: "move" as const, folderId: f.id, folderName: f.name },
    })),
  ];
  /** "Hotels" or "Dining / Osaka", unless there is one by that name. */
  const create = (query: string): (PickerItem & { action: ThreadAction }) | null => {
    const group = parseGroup(query);
    if (!sorted || !group || groups.some((g) => groupName(g).toLowerCase() === groupName(group).toLowerCase())) return null;
    return { id: "new", label: `New category \u201c${groupName(group)}\u201d`, icon: <Plus {...I} />, action: { type: "projectCategory", projectId: sorted.id, group } };
  };
  const close = () => navStore.getState().closeOverlay();

  return (
    <Picker
      label={sorted ? "Move to category, project or folder" : "Move to folder or project"}
      placeholder={sorted ? "Move to, or name a new category…" : "Move to…"}
      items={rows}
      emptyText="No folder or project matches."
      width={420}
      onClose={close}
      create={create}
      onPick={(item) => {
        const action = (item as (typeof rows)[number]).action;
        close();
        void run(action, ids);
      }}
    />
  );
}
