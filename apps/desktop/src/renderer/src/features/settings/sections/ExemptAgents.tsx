import { ShieldCheck } from "lucide-react";
import { Button, SettingsRow } from "../../../ui";
import { ChoiceSelect } from "../fields";
import styles from "../settings.module.css";

type Props = { names: string[]; known: string[]; onChange: (names: string[]) => void };

/** Agents whose sends skip approval while sending is on "Ask me first". */
export function ExemptAgents({ names, known, onChange }: Props) {
  const options = known.filter((n) => !names.includes(n));
  return (
    <>
      <SettingsRow
        icon={<ShieldCheck size={18} strokeWidth={1.5} />}
        title="Send without asking"
        description="These agents send, unsubscribe and answer invitations without your approval. Agents go by the name they give, and another agent could use the same one, so only add names you trust."
      >
        <ChoiceSelect
          label="Add an agent that sends without asking"
          value=""
          disabled={options.length === 0}
          choices={[{ value: "", label: options.length ? "Add agent…" : "No agents to add" }, ...options.map((n) => ({ value: n, label: n }))]}
          onChange={(n) => { if (n) onChange([...names, n]); }}
        />
      </SettingsRow>
      {names.map((n) => (
        <div key={n} className={styles.row}>
          <div className={styles.rowGrow}>
            <div className={styles.rowTitle}>{n}</div>
          </div>
          <Button variant="ghost" size="sm" aria-label={`Remove ${n}`} onClick={() => onChange(names.filter((x) => x !== n))}>Remove</Button>
        </div>
      ))}
    </>
  );
}
