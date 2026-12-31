import { useRef, useState } from "react";
import { ExternalLink } from "lucide-react";
import type { Account, AddAccountInput, ServerConfig } from "@flint/core";
import { flint } from "../../lib/api";
import { openExternal } from "../../lib/host";
import { Button, Input } from "../../ui";
import { EMPTY_SERVER, connectionProblems, describeServer, toInput, validateForm, type FormErrors } from "./imapFlow";
import { PROTON_BRIDGE_HINT, type ProviderPreset } from "./providers";
import { ServerFields } from "./ServerFields";
import styles from "./onboarding.module.css";

type Detect = { kind: "idle" } | { kind: "checking" } | { kind: "found" } | { kind: "missing" };

type Props = {
  preset: ProviderPreset;
  onDone: (a: Account) => void;
  /** Re-entering a password for an existing account: address, name and servers are fixed. */
  reauth?: Account;
  /** Set up sending only: the incoming server is neither asked for nor checked. */
  sendOnly?: boolean;
  /** This build can sign in with Microsoft. */
  microsoft?: boolean;
};

const SEND_ONLY_HINT = "Penfold sends from this address and keeps a copy in Sent on this computer. It never reads the inbox, so replies arrive wherever you read that mail. With Gmail it also reads Sent, so what you send there shows in the same conversation.";

export function ImapStep({ preset, onDone, reauth, sendOnly: adding = false, microsoft = false }: Props) {
  const sendOnly = reauth?.sendOnly ?? adding;
  const [email, setEmail] = useState(reauth?.email ?? "");
  const [name, setName] = useState(reauth?.name ?? "");
  const [password, setPassword] = useState("");
  // Presets with fixed servers (Proton Bridge, iCloud, ...) show them right away; the username follows the address.
  const [server, setServer] = useState<ServerConfig | null>(reauth ?? (preset.servers ? preset.servers("") : null));
  const [detect, setDetect] = useState<Detect>(preset.servers && !reauth ? { kind: "found" } : { kind: "idle" });
  const [editServers, setEditServers] = useState(false);
  const [errors, setErrors] = useState<FormErrors>({});
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState<"testing" | "adding" | null>(null);
  const [synced, setSynced] = useState<string | null>(null);
  const [bridge, setBridge] = useState(preset.id === "proton-bridge");
  const touched = useRef(false);
  const seq = useRef(0);

  const lookup = async (address: string) => {
    const trimmed = address.trim();
    if (reauth || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return;
    if (preset.servers) {
      if (!touched.current) setServer(preset.servers(trimmed));
      setDetect({ kind: "found" });
      return;
    }
    const id = ++seq.current;
    setDetect({ kind: "checking" });
    try {
      const found = await flint.autoconfig(trimmed);
      if (id !== seq.current) return;
      if (found && !touched.current) {
        setServer(found);
        setBridge(found.hint === "proton_bridge");
        setDetect({ kind: "found" });
      } else if (!found) {
        setServer((s) => s ?? { ...EMPTY_SERVER, username: trimmed });
        setDetect({ kind: "missing" });
        setEditServers(true);
      }
    } catch {
      if (id !== seq.current) return;
      setServer((s) => s ?? { ...EMPTY_SERVER, username: trimmed });
      setDetect({ kind: "missing" });
      setEditServers(true);
    }
  };

  const changeServer = (s: ServerConfig) => {
    touched.current = true;
    setServer(s);
  };

  const connect = async () => {
    const form = { email, name, password, server };
    const found = validateForm(form, sendOnly);
    setErrors(found);
    setProblems([]);
    if (Object.keys(found).length > 0) {
      if (found.server) setEditServers(true);
      return;
    }
    const input: AddAccountInput = { ...toInput(form, reauth?.provider ?? preset.provider), ...(reauth ? {} : { sendOnly }) };
    setBusy("testing");
    try {
      const result = await flint.testConnection(input);
      const bad = connectionProblems(result, input.server ?? null);
      if (bad.length > 0) {
        setProblems(bad);
        return;
      }
      setBusy("adding");
      const account = await flint.addAccount(input);
      setSynced(account.email);
      onDone(account);
    } catch (err) {
      setProblems([err instanceof Error && err.message ? err.message : "Couldn't connect. Check the details and try again."]);
    } finally {
      setBusy(null);
    }
  };

  /** Gmail takes a password only with 2-Step Verification and Microsoft hardly ever, so their own sign-in is offered too. */
  const browserSend = !sendOnly || reauth ? null
    : server?.smtpHost === "smtp.gmail.com" ? "Google"
    : microsoft && server?.smtpHost === "smtp.office365.com" ? "Microsoft"
    : null;
  const sendWithBrowser = async () => {
    setProblems([]);
    setBusy("adding");
    try {
      onDone(await (browserSend === "Microsoft" ? flint.addMicrosoftAccount({ sendOnly: true }) : flint.addGoogleAccount({ sendOnly: true })));
    } catch (err) {
      setProblems([err instanceof Error && err.message ? err.message : `${browserSend} sign-in didn't finish. Try again.`]);
      setBusy(null);
    }
  };

  if (synced && sendOnly) return <p role="status">You can send from {synced}</p>;
  if (synced) {
    return <div className={styles.wait} role="status"><span className={styles.pulse} aria-hidden /><span>Syncing your mail for {synced}</span></div>;
  }

  const emailLocked = reauth !== undefined;
  return (
    <form className={styles.step} onSubmit={(e) => { e.preventDefault(); void connect(); }} noValidate>
      <p className={styles.hint}>{bridge ? PROTON_BRIDGE_HINT : sendOnly && !reauth ? SEND_ONLY_HINT : preset.passwordHint}</p>
      {preset.steps && !reauth && !sendOnly ? <ol className={styles.steps}>{preset.steps.map((s) => <li key={s}>{s}</li>)}</ol> : null}
      {preset.helpUrl ? <div><Button variant="ghost" size="sm" icon={<ExternalLink size={14} strokeWidth={1.5} />} onClick={() => openExternal(preset.helpUrl!)}>{preset.helpLabel ?? "Open"}</Button></div> : null}
      <label className={styles.field}>
        <span className={`t-label ${styles.label}`}>Email</span>
        <Input type="email" autoComplete="email" value={email} readOnly={emailLocked} invalid={!!errors.email} placeholder="you@example.com" onChange={(e) => { setEmail(e.target.value); setErrors((x) => ({ ...x, email: undefined })); }} onBlur={() => void lookup(email)} />
        {errors.email ? <span role="alert" className={styles.err}>{errors.email}</span> : null}
      </label>
      <label className={styles.field}>
        <span className={`t-label ${styles.label}`}>Name</span>
        <Input autoComplete="name" value={name} invalid={!!errors.name} placeholder="How your name appears to others" onChange={(e) => setName(e.target.value)} />
        {errors.name ? <span role="alert" className={styles.err}>{errors.name}</span> : null}
      </label>
      <label className={styles.field}>
        <span className={`t-label ${styles.label}`}>{preset.steps && !reauth && !sendOnly && preset.id !== "proton-bridge" ? "App password" : "Password"}</span>
        <Input type="password" autoComplete="current-password" value={password} invalid={!!errors.password} onChange={(e) => setPassword(e.target.value)} />
        {errors.password ? <span role="alert" className={styles.err}>{errors.password}</span> : null}
      </label>

      <div aria-live="polite">
        {detect.kind === "checking" ? <span className={styles.muted}>Looking up your mail servers…</span> : null}
        <div className={styles.detected}>
          {server && (reauth || detect.kind === "found") ? (
            <div>
              <div className={styles.muted}>{reauth ? "Using the saved servers" : "Servers found"}</div>
              <div className={styles.mono}>{describeServer(server, sendOnly)}</div>
            </div>
          ) : null}
          {reauth ? null : <Button variant="ghost" size="sm" className={styles.editServers} aria-expanded={editServers} onClick={() => { setEditServers((v) => !v); setServer((s) => s ?? { ...EMPTY_SERVER, username: email.trim() }); }}>
            {editServers ? "Hide servers" : "Edit servers"}
          </Button>}
        </div>
        {detect.kind === "missing" ? <span className={styles.err}>Couldn't find the servers for this address. Enter them below.</span> : null}
      </div>
      {errors.server ? <span role="alert" className={styles.err}>{errors.server}</span> : null}

      {!reauth && editServers && server ? <ServerFields server={server} onChange={changeServer} sendOnly={sendOnly} /> : null}

      {problems.length > 0 ? (
        <div role="alert" className={styles.problems}>{problems.map((p) => <span key={p} className={styles.err}>{p}</span>)}</div>
      ) : null}
      <div className={styles.actions}>
        {browserSend ? <Button variant="ghost" disabled={busy !== null} onClick={() => void sendWithBrowser()}>Sign in with {browserSend} instead</Button> : null}
        <Button type="submit" variant="primary" className={styles.go} disabled={busy !== null}>
          {busy === "testing" ? "Checking the servers…" : busy === "adding" ? "Adding…" : "Connect"}
        </Button>
      </div>
    </form>
  );
}
