import { useState, type JSX } from "react";
import { ArrowLeft } from "lucide-react";
import type { Account } from "@flint/core";
import { useFlintQuery } from "../../lib/hooks";
import { Dialog, FlintMark, IconButton } from "../../ui";
import { FirstRun } from "./FirstRun";
import { GoogleStep } from "./GoogleStep";
import { ImapStep } from "./ImapStep";
import { MicrosoftStep } from "./MicrosoftStep";
import type { MarkId } from "./ProviderMark";
import { ProviderList, ProviderRow } from "./ProviderRow";
import { PROVIDERS, presetById, type ProviderId } from "./providers";
import styles from "./onboarding.module.css";

type Choice = "choose" | "google" | "send-only" | ProviderId;

/** The app-password route to Gmail is offered inside the Google step, so Google has one row. */
const ROWS: { id: Exclude<Choice, "choose">; mark: MarkId; label: string; note?: string }[] = [
  { id: "google", mark: "google", label: "Google" },
  ...PROVIDERS.filter((p) => p.id !== "gmail-app").map((p) => ({ id: p.id, mark: p.id, label: p.label, ...(p.note ? { note: p.note } : {}) })),
];

function titleOf(choice: Choice, reauth: Account | undefined): string {
  if (reauth) return "Sign in again";
  if (choice === "choose") return "Add account";
  if (choice === "send-only") return "Add a send-only address";
  return choice === "google" ? "Google" : presetById(choice).label;
}

type Props = {
  onDone: (account: Account) => void;
  /** Closes the dialog. The first-run page has nothing to go back to. */
  onCancel?: () => void;
  welcome?: boolean;
  /** Sign in again to an existing password account. Opens straight at the password form. */
  reauth?: Account;
};

/** Pick a provider, then sign in. A full page on first run, a dialog everywhere else. */
export function AddAccount({ onDone, onCancel, welcome, reauth }: Props): JSX.Element {
  const [choice, setChoice] = useState<Choice>(reauth ? (reauth.provider === "gmail" ? "gmail-app" : "other") : "choose");
  const settings = useFlintQuery((api) => api.getSettings(), [], { mail: false });
  const microsoft = settings.data?.microsoftSignIn === true;
  const title = titleOf(choice, reauth);
  const back = choice === "choose" || reauth ? undefined : () => setChoice(choice === "gmail-app" ? "google" : "choose");

  const body =
    choice === "choose" ? <Choices tiles={welcome} microsoft={microsoft} onPick={setChoice} />
    : choice === "google" ? <GoogleStep onDone={onDone} onSwitch={setChoice} />
    : choice === "outlook" && microsoft ? <MicrosoftStep onDone={onDone} />
    : choice === "send-only" ? <ImapStep key={choice} preset={presetById("other")} sendOnly microsoft={microsoft} onDone={onDone} />
    : <ImapStep key={choice} preset={presetById(choice)} reauth={reauth} onDone={onDone} />;

  if (!welcome) return <Dialog open onClose={() => onCancel?.()} onBack={back} title={title} width={460}>{body}</Dialog>;
  return (
    <FirstRun page={choice}>
      {back ? (
        <header className={styles.stepHead}>
          <IconButton label="Back" onClick={back}><ArrowLeft size={16} strokeWidth={1.5} /></IconButton>
          <h1 className="t-headline-sm">{title}</h1>
        </header>
      ) : (
        <header className={styles.hero}>
          <FlintMark size={44} spark />
          <h1 className="t-display">Welcome to Penfold</h1>
          <p className={styles.lede}>Which email do you use most? You can add the others in a minute. Your mail stays on this Mac, and nothing is sent to us.</p>
        </header>
      )}
      {body}
    </FirstRun>
  );
}

/** The first run shows tiles, and leaves out sending only: it is no way to start. */
function Choices({ tiles, microsoft, onPick }: { tiles?: boolean; microsoft: boolean; onPick: (c: Choice) => void }) {
  return (
    <ProviderList tiles={tiles}>
      {ROWS.map((r) => <ProviderRow key={r.id} mark={r.mark} label={r.label} note={r.id === "outlook" && microsoft ? undefined : r.note} onClick={() => onPick(r.id)} />)}
      {tiles ? null : (
        <>
          <div className={styles.choiceGap} role="separator" />
          <ProviderRow mark="send-only" label="Send-only address" note="Write from it, no inbox" onClick={() => onPick("send-only")} />
        </>
      )}
    </ProviderList>
  );
}
