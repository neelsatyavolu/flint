import { useState, type FormEvent } from "react";
import type { Project } from "@flint/core";
import { flint } from "../lib/api";
import { navStore } from "../state/nav";
import { Button, Dialog, Input, useToast } from "../ui";

const messageOf = (err: unknown, fallback: string): string => (err instanceof Error && err.message ? err.message : fallback);
const FORM_ID = "project-name-form";

/** Names a new project, or renames `project`. Mount it only while open so it starts from the current name. */
export function ProjectNameDialog({ project, onClose }: { project?: Project; onClose: () => void }) {
  const [name, setName] = useState(project?.name ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || saving) return;
    setSaving(true);
    try {
      if (project) await flint.renameProject(project.id, name);
      else navStore.getState().go({ view: "project", projectId: (await flint.createProject(name)).id });
      onClose();
    } catch (err) {
      setError(messageOf(err, "Couldn't save the project. Try again."));
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={project ? "Rename project" : "New project"}
      width={400}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form={FORM_ID} disabled={!name.trim() || saving}>{project ? "Rename" : "Create"}</Button>
        </>
      }
    >
      <form id={FORM_ID} onSubmit={(e) => void save(e)}>
        <Input
          autoFocus
          aria-label="Project name"
          placeholder="Japan trip"
          value={name}
          maxLength={80}
          invalid={error !== null}
          aria-describedby={error ? `${FORM_ID}-error` : undefined}
          onChange={(e) => { setName(e.target.value); setError(null); }}
        />
        {error ? <p id={`${FORM_ID}-error`} role="alert" className="t-body" style={{ color: "var(--danger)", marginTop: 8 }}>{error}</p> : null}
      </form>
    </Dialog>
  );
}

export function DeleteProjectDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const toast = useToast();
  const remove = async () => {
    onClose();
    try {
      await flint.deleteProject(project.id);
      const n = navStore.getState();
      if (n.view === "project" && n.projectId === project.id) n.go({ view: "inbox" });
    } catch (err) {
      toast.show({ message: messageOf(err, "Couldn't delete the project. Try again."), level: "error" });
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Delete ${project.name}?`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="danger" onClick={() => void remove()}>Delete project</Button>
        </>
      }
    >
      <p className="t-body">No mail is deleted. Conversations you haven't archived go back to the inbox.</p>
    </Dialog>
  );
}
