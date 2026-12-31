import { useState } from "react";
import type { Project, ProjectSortMode } from "@flint/core";
import { flint } from "../lib/api";
import { PROVIDER_LABEL } from "../features/settings/ai/connectMachine";
import { useAppCore } from "../state/AppContext";
import { Button, Dialog, SegmentedControl, TextArea } from "../ui";
import styles from "./ProjectSortDialog.module.css";

const MODES: { value: ProjectSortMode; label: string }[] = [
  { value: "off", label: "Off" }, { value: "smart", label: "Smart" }, { value: "custom", label: "My instructions" },
];
const EXPLAIN: Record<ProjectSortMode, string> = {
  off: "Conversations are listed by date.",
  smart: "Penfold picks categories from the mail in this project, such as Flights, Lodging and Dining for a trip.",
  custom: "Say which categories you want, and what to split further.",
};
const EXAMPLE = "Categorize by Activities, Dining, Transportation, or Other. Split Dining by city, like Kyoto and Tokyo.";

/** How a project sorts its conversations into categories. Mount it only while open. */
export function ProjectSortDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const { settings } = useAppCore();
  const [mode, setMode] = useState<ProjectSortMode>(project.sort === "off" && project.instructions ? "custom" : project.sort === "off" ? "smart" : project.sort);
  const [instructions, setInstructions] = useState(project.instructions);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const provider = settings.ai.provider ? PROVIDER_LABEL[settings.ai.provider] : "your AI provider";
  const unchanged = mode === project.sort && instructions.trim() === project.instructions;

  const save = async () => {
    setSaving(true);
    try {
      await flint.setProjectSort(project.id, { mode, instructions });
      onClose();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "Couldn't save. Try again.");
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Categories in ${project.name}`}
      width={480}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={() => void save()} disabled={saving || (mode === "custom" && !instructions.trim()) || (mode === "off" && unchanged)}>
            {mode === "off" ? "Turn off" : unchanged ? "Sort again" : "Sort"}
          </Button>
        </>
      }
    >
      <SegmentedControl label="How to sort" options={MODES} value={mode} onChange={(m) => { setMode(m); setError(null); }} />
      <p className={`t-body ${styles.explain}`}>{EXPLAIN[mode]}</p>
      {mode === "custom" ? (
        <TextArea aria-label="Instructions" className={styles.instructions} placeholder={EXAMPLE} value={instructions} maxLength={2000} rows={4} onChange={(e) => { setInstructions(e.target.value); setError(null); }} />
      ) : null}
      {error ? <p role="alert" className={`t-body ${styles.error}`}>{error}</p> : null}
      {mode !== "off" ? <p className={`t-label ${styles.privacy}`}>{settings.ai.provider === "apple" ? "Sorted on this Mac. Nothing is sent anywhere." : <>Sends the sender, subject and opening text of each conversation in this project to {provider}, including ones you add later.</>}</p> : null}
    </Dialog>
  );
}
