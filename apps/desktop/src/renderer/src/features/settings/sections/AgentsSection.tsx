import { useState } from "react";
import { Bot, MessageSquare, Pencil, Send, Sparkles, Terminal } from "lucide-react";
import type { AgentSkillStatus } from "@flint/core";
import { flint } from "../../../lib/api";
import { getHost } from "../../../lib/host";
import { useFlintQuery } from "../../../lib/hooks";
import { Button, SectionLabel, SettingsRow } from "../../../ui";
import { CopyButton } from "../CopyButton";
import { ExemptAgents } from "./ExemptAgents";
import { SectionPage, SelectRow, ToggleRow } from "../fields";
import { useSettingsStore } from "../settingsStore";
import { errorText } from "../useAccounts";
import styles from "../settings.module.css";

export const QUICK_START = `penfold list --unread --json
penfold read <id>
penfold draft --to cindy@example.com --subject "Hello" --body "Draft text"`;

export function AgentsSection() {
  const { settings: s, save } = useSettingsStore();
  const info = useFlintQuery((api) => api.agentInfo(), [], { mail: false });
  const [installing, setInstalling] = useState(false);
  const [installMsg, setInstallMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const install = async () => {
    setInstalling(true);
    setInstallMsg(null);
    try {
      const { path } = await flint.installCli();
      setInstallMsg({ ok: true, text: `Installed at ${path}.` });
      info.refetch();
    } catch (err) {
      setInstallMsg({ ok: false, text: errorText(err, "Couldn't install the penfold command.") });
    } finally {
      setInstalling(false);
    }
  };

  const skill = useFlintQuery((api) => api.agentSkillStatus(), [], { mail: false });
  const [skillBusy, setSkillBusy] = useState(false);
  const [skillMsg, setSkillMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const changeSkill = async (action: "install" | "remove") => {
    setSkillBusy(true);
    setSkillMsg(null);
    try {
      const next = action === "install" ? await flint.installAgentSkill() : await flint.removeAgentSkill();
      setSkillMsg({ ok: true, text: action === "install" ? skillSummary(next) : "Removed the penfold skill from your agents." });
      skill.refetch();
      info.refetch();
    } catch (err) {
      setSkillMsg({ ok: false, text: errorText(err, action === "install" ? "Couldn't add the skill." : "Couldn't remove the skill.") });
    } finally {
      setSkillBusy(false);
    }
  };

  const [claudeMsg, setClaudeMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const claudeDesktop = async (what: "extension" | "skill") => {
    setClaudeMsg(null);
    try {
      const host = getHost();
      if (!host?.claudeDesktop) throw new Error("Do this from the Penfold app.");
      // The extension runs the command, so it has to be there first.
      if (what === "extension" && !info.data?.cliInstalled) {
        await flint.installCli();
        info.refetch();
      }
      await host.claudeDesktop(what);
      setClaudeMsg({ ok: true, text: what === "extension" ? "Choose Install in Claude, then come back for the skill." : "In Claude, open Customize, then Skills, and upload penfold-skill.zip." });
    } catch (err) {
      setClaudeMsg({ ok: false, text: errorText(err, "Couldn't open it.") });
    }
  };

  const a = s.agents;
  const d = info.data;
  const sk = skill.data;
  return (
    <SectionPage title="Agents" description="Let coding agents on this Mac work with your mail. Every call is logged in Agent activity.">
      <ToggleRow icon={<Bot size={18} strokeWidth={1.5} />} title="Allow local agents" description="Turns the command line tool and the local agent API on or off." checked={a.enabled} onChange={(v) => void save({ agents: { enabled: v } })} />
      <SelectRow
        icon={<Pencil size={18} strokeWidth={1.5} />}
        title="Changing mail"
        description="Archive, move, flag and write drafts."
        value={a.modify}
        disabled={!a.enabled}
        choices={[{ value: "allow", label: "Allow" }, { value: "deny", label: "Deny" }]}
        onChange={(v) => void save({ agents: { modify: v } })}
      />
      <SelectRow
        icon={<Send size={18} strokeWidth={1.5} />}
        title="Sending mail"
        description="Ask means the send waits in Agent activity until you approve it."
        value={a.send}
        disabled={!a.enabled}
        choices={[{ value: "allow", label: "Allow" }, { value: "ask", label: "Ask me first" }, { value: "deny", label: "Deny" }]}
        onChange={(v) => void save({ agents: { send: v } })}
      />
      {a.enabled && a.send === "ask" ? (
        <ExemptAgents names={a.sendWithoutAsking} known={d?.knownAgents ?? []} onChange={(names) => void save({ agents: { sendWithoutAsking: names } })} />
      ) : null}
      <SettingsRow icon={<Terminal size={18} strokeWidth={1.5} />} title="penfold command" description={d ? (d.cliInstalled ? `Installed${d.cliPath ? ` at ${d.cliPath}` : ""}.` : "Not installed. Installing links it into your path.") : "Checking…"}>
        <Button variant={d?.cliInstalled ? "ghost" : "primary"} onClick={() => void install()} disabled={installing || !d}>
          {d?.cliInstalled ? "Reinstall" : "Install penfold command"}
        </Button>
      </SettingsRow>
      {installMsg ? <p role="status" className={installMsg.ok ? styles.ok : styles.err} style={{ paddingTop: "var(--s-2)" }}>{installMsg.text}</p> : null}
      <SettingsRow
        icon={<MessageSquare size={18} strokeWidth={1.5} />}
        title="Claude Desktop"
        description="Add the extension so Claude can run the penfold command on this Mac, then upload the skill that teaches it how."
      >
        <div className={styles.inline}>
          <Button variant="ghost" onClick={() => void claudeDesktop("skill")}>Show skill</Button>
          <Button variant="ghost" onClick={() => void claudeDesktop("extension")} disabled={!d}>Add extension</Button>
        </div>
      </SettingsRow>
      {claudeMsg ? <p role="status" className={claudeMsg.ok ? styles.ok : styles.err} style={{ paddingTop: "var(--s-2)" }}>{claudeMsg.text}</p> : null}
      <SettingsRow
        icon={<Sparkles size={18} strokeWidth={1.5} />}
        title="Skill for AI agents"
        description="Teaches Claude Code, Codex and the other agents on this Mac to use the penfold command. Penfold keeps it up to date."
      >
        <div className={styles.inline}>
          {sk?.installed ? <Button variant="ghost" onClick={() => void changeSkill("remove")} disabled={skillBusy}>Remove</Button> : null}
          <Button variant={sk?.installed || !d?.cliInstalled ? "ghost" : "primary"} onClick={() => void changeSkill("install")} disabled={skillBusy || !sk || !sk.targets.some((t) => t.present)}>
            {sk?.installed ? "Update" : "Add to all agents"}
          </Button>
        </div>
      </SettingsRow>
      {skillMsg ? <p role="status" className={skillMsg.ok ? styles.ok : styles.err} style={{ paddingTop: "var(--s-2)" }}>{skillMsg.text}</p> : null}
      {sk ? (
        <details className={styles.more}>
        <summary className={styles.disclosure}>Agents that get the skill</summary>
        <div aria-label="Agents that get the skill">
          {sk.targets.map((t) => (
            <div key={t.id} className={styles.row}>
              <div className={styles.rowGrow}>
                <div className={styles.fieldLabel}>{t.label}</div>
                <div className={`${styles.mono} ${styles.rowSub}`} style={{ userSelect: "text" }}>{t.path}</div>
              </div>
              <span className={`${styles.mono} ${t.installed ? styles.ok : styles.muted}`}>{t.installed ? "Added" : t.note ? "Skipped" : t.present ? "Not added" : "Not on this Mac"}</span>
            </div>
          ))}
          {sk.targets.filter((t) => t.note).map((t) => <p key={t.id} className={styles.muted}>{t.label}: {t.note}</p>)}
        </div>
        </details>
      ) : null}
      <details className={sk ? undefined : styles.more}>
        <summary className={styles.disclosure}>Socket and token files</summary>
        <div>
          <PathLine label="Socket" value={d?.socketPath} />
          <PathLine label="Token" value={d?.tokenPath} />
        </div>
      </details>

      <div className={styles.group}>
        <div className={styles.inline} style={{ justifyContent: "space-between" }}>
          <SectionLabel>Quick start</SectionLabel>
          <CopyButton text={QUICK_START} />
        </div>
        <code className={styles.code} style={{ marginTop: "var(--s-2)" }}>{QUICK_START}</code>
      </div>
    </SectionPage>
  );
}

function skillSummary(s: AgentSkillStatus): string {
  const added = s.targets.filter((t) => t.installed).map((t) => t.label);
  return added.length ? `Added for ${added.join("; ")}.` : "No coding agents were found on this Mac.";
}

function PathLine({ label, value }: { label: string; value?: string }) {
  return (
    <div className={styles.row}>
      <div className={styles.rowGrow}>
        <div className={styles.fieldLabel}>{label}</div>
        <div className={`${styles.mono} ${styles.rowSub}`} style={{ userSelect: "text" }}>{value ?? "…"}</div>
      </div>
      {value ? <CopyButton text={value} /> : null}
    </div>
  );
}
