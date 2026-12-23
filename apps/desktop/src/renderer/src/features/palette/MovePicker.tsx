import { useMemo } from "react";
import { Archive, Briefcase, Folder, FolderMinus, Inbox, Trash2 } from "lucide-react";
import type { Folder as FolderRow } from "@flint/core";
import { Picker, type PickerItem } from "../../shell/Picker";
import { useApp } from "../../state/AppContext";
import type { ThreadAction } from "../../state/actions";
import { listStore } from "../../state/listStore";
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

/** Move to a project, or to a folder in the account of the first target thread, with typeahead. */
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
  const rows: (PickerItem & { action: ThreadAction })[] = [
    ...projects.filter((p) => p !== current).map((p) => ({ id: `p${p.id}`, label: p.name, icon: <Briefcase {...I} />, group: "Projects", action: { type: "project" as const, projectId: p.id, projectName: p.name } })),
    ...(current ? [{ id: "leave", label: `Remove from ${current.name}`, icon: <FolderMinus {...I} />, group: "Projects", action: { type: "project" as const, projectId: null, projectName: current.name } }] : []),
    ...folders.map((f) => ({
      id: `f${f.id}`, label: f.name, icon: iconFor(f), ...(projects.length ? { group: "Folders" } : {}),
      action: f.role === "inbox" ? { type: "inbox" as const } : { type: "move" as const, folderId: f.id, folderName: f.name },
    })),
  ];
  const close = () => navStore.getState().closeOverlay();

  return (
    <Picker
      label="Move to folder or project"
      placeholder="Move to…"
      items={rows}
      emptyText="No folder or project matches."
      width={420}
      onClose={close}
      onPick={(item) => {
        const action = rows.find((r) => r.id === item.id)?.action;
        close();
        if (action) void run(action, ids);
      }}
    />
  );
}
