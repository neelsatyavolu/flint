import { useState, type FormEvent } from "react";
import type { ProjectGroup, ProjectId, ThreadId } from "@flint/core";
import { flint } from "../../lib/api";
import { groupName, parseGroup } from "../../state/grouping";
import { listStore } from "../../state/listStore";
import { navStore } from "../../state/nav";
import { useThreadActions } from "../../state/useActions";
import { Button, Dialog, Input, useToast } from "../../ui";

const FORM_ID = "category-form";
const MAX_NAME = 40;

export type CategoryDialogState = { projectId: ProjectId } & ({ kind: "new"; ids: ThreadId[] } | { kind: "rename"; group: ProjectGroup });

/** Names a new category for conversations dropped on it, or renames one. A name already in use joins the two. */
export function CategoryDialog({ state, onClose }: { state: CategoryDialogState; onClose: () => void }) {
  const from = state.kind === "rename" ? state.group : null;
  const [name, setName] = useState(from?.subcategory ?? from?.category ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { run } = useThreadActions();
  const toast = useToast();
  const clean = name.trim();
  const same = clean === (from?.subcategory ?? from?.category);

  const joins = from && !same && listStore.getState().raw.some(({ group: g }) => g && (from.subcategory
    ? g.category === from.category && g.subcategory?.toLowerCase() === clean.toLowerCase() && g.subcategory !== from.subcategory
    : g.category.toLowerCase() === clean.toLowerCase() && g.category !== from.category));

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!clean || same || saving) return;
    if (state.kind === "new") {
      const group = parseGroup(clean);
      if (!group) return;
      onClose();
      void run({ type: "projectCategory", projectId: state.projectId, group }, state.ids);
      return;
    }
    setSaving(true);
    try {
      const { undoToken } = await flint.renameProjectCategory(state.projectId, state.group, clean);
      navStore.getState().setLastUndo(undoToken);
      onClose();
      toast.show({
        message: `${joins ? "Joined" : "Renamed"} ${groupName(state.group)} ${joins ? "with" : "to"} ${clean}`,
        action: { label: "Undo", onClick: () => void flint.undo(undoToken).then(() => listStore.getState().refresh(), () => toast.show({ message: "Too late to undo that.", level: "error" })) },
      });
      await listStore.getState().refresh();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "Couldn't rename the category. Try again.");
      setSaving(false);
    }
  };

  const hint = error ?? (joins ? `There is already a category by that name. The two will be joined.` : state.kind === "new" ? "Add a slash for a subcategory, like Dining / Osaka." : null);
  return (
    <Dialog
      open
      onClose={onClose}
      title={from ? `Rename ${groupName(from)}` : "New category"}
      width={400}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form={FORM_ID} disabled={!clean || same || saving}>{from ? (joins ? "Join" : "Rename") : "Move here"}</Button>
        </>
      }
    >
      <form id={FORM_ID} onSubmit={(e) => void save(e)}>
        <Input
          autoFocus
          aria-label="Category name"
          placeholder="Hotels"
          value={name}
          maxLength={from ? MAX_NAME : MAX_NAME * 2 + 3}
          invalid={error !== null}
          aria-describedby={hint ? `${FORM_ID}-hint` : undefined}
          onChange={(e) => { setName(e.target.value); setError(null); }}
        />
        {hint ? <p id={`${FORM_ID}-hint`} role={error ? "alert" : undefined} className="t-body" style={{ color: error ? "var(--danger)" : "var(--fg-3)", marginTop: 8 }}>{hint}</p> : null}
      </form>
    </Dialog>
  );
}
