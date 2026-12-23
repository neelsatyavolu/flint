import { useState } from "react";
import { Briefcase, Plus } from "lucide-react";
import type { Project, SidebarData } from "@flint/core";
import type { NavTarget } from "../state/nav";
import { ContextMenu, IconButton } from "../ui";
import { NavItem } from "./NavItem";
import { DeleteProjectDialog, ProjectNameDialog } from "./ProjectDialogs";
import { Section } from "./SidebarSection";

const ICON = { size: 16, strokeWidth: 1.5 } as const;
type Open = { kind: "new" } | { kind: "rename" | "delete"; project: Project } | null;

type Props = {
  projects: SidebarData["projects"];
  rail: boolean;
  isActive: (target: NavTarget) => boolean;
  go: (target: NavTarget) => void;
  onDropThreads: (project: Project, ids: number[]) => void;
};

/** The Projects section: one row per project (a drop target), + to add one, right-click to rename or delete. */
export function SidebarProjects({ projects, rail, isActive, go, onDropThreads }: Props) {
  const [open, setOpen] = useState<Open>(null);
  const close = () => setOpen(null);
  const create = () => setOpen({ kind: "new" });

  const rows = projects.map((p) => {
    const target: NavTarget = { view: "project", projectId: p.id };
    return (
      <ContextMenu
        key={p.id}
        items={[
          { id: "rename", label: "Rename…", onSelect: () => setOpen({ kind: "rename", project: p }) },
          { id: "delete", label: "Delete…", danger: true, onSelect: () => setOpen({ kind: "delete", project: p }) },
        ]}
      >
        <NavItem icon={<Briefcase {...ICON} />} label={p.name} count={p.unread} active={isActive(target)} onClick={() => go(target)} onDropThreads={(ids) => onDropThreads(p, ids)} rail={rail} />
      </ContextMenu>
    );
  });

  return (
    <>
      {rail ? rows : (
        <Section title="Projects" action={<IconButton label="New project" size={24} onClick={create}><Plus size={14} strokeWidth={1.5} /></IconButton>}>
          {rows.length > 0 ? rows : <NavItem icon={<Plus {...ICON} />} label="Add a project" onClick={create} />}
        </Section>
      )}
      {open?.kind === "new" ? <ProjectNameDialog onClose={close} /> : null}
      {open?.kind === "rename" ? <ProjectNameDialog project={open.project} onClose={close} /> : null}
      {open?.kind === "delete" ? <DeleteProjectDialog project={open.project} onClose={close} /> : null}
    </>
  );
}
