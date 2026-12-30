import { useState } from "react";
import { ArrowLeft, Bot, Check, Languages, Laptop, ListChecks, MessageSquareReply, Sparkles, UserRound } from "lucide-react";
import type { OnDeviceAiState } from "@flint/core";
import { flint } from "../../../lib/api";
import { useFlintQuery } from "../../../lib/hooks";
import { Button, SectionLabel, SettingsRow, useToast } from "../../../ui";
import { AiConnectPanel } from "../ai/AiConnectPanel";
import { AssistantPage, AutomationPage, PersonalizationPage, TranslationPage, WritingPage } from "../ai/AiPages";
import { PROVIDER_LABEL } from "../ai/connectMachine";
import { useAiConnect } from "../ai/useAiConnect";
import { ChoiceSelect, LinkRow, SectionPage, ToggleRow } from "../fields";
import { useSettingsStore } from "../settingsStore";
import { errorText } from "../useAccounts";
import styles from "../settings.module.css";

export const AI_PAGES = ["personalization", "writing", "automation", "translation", "assistant"] as const;
export type AiPage = (typeof AI_PAGES)[number];

const PAGES: Record<AiPage, () => React.JSX.Element> = {
  personalization: PersonalizationPage,
  writing: WritingPage,
  automation: AutomationPage,
  translation: TranslationPage,
  assistant: AssistantPage,
};

export function AiSection({ page: initial }: { page?: string }) {
  const [page, setPage] = useState<AiPage | null>(AI_PAGES.find((p) => p === initial) ?? null);
  if (page) {
    const Page = PAGES[page];
    return (
      <div>
        <Button variant="ghost" size="sm" icon={<ArrowLeft size={14} strokeWidth={1.5} />} className={styles.back} onClick={() => setPage(null)}>+AI</Button>
        <Page />
      </div>
    );
  }
  return <AiHome onOpen={setPage} />;
}

const ON_THIS_MAC: Record<OnDeviceAiState, string> = {
  ready: "Private and free. Your mail stays on this Mac, and it works offline.",
  off: "Private and free. To use it, turn on Apple Intelligence in System Settings → Apple Intelligence & Siri.",
  downloading: "Private and free. macOS is still downloading Apple Intelligence. Come back in a few minutes.",
  unsupported: "Private and free, but it needs a Mac with Apple silicon and macOS 26 or later.",
};

function InUse() {
  return <span className={`t-body ${styles.inUse}`}><Check size={16} strokeWidth={1.75} aria-hidden />In use</span>;
}

function AiHome({ onOpen }: { onOpen: (p: AiPage) => void }) {
  const toast = useToast();
  const { settings: s, save } = useSettingsStore();
  const status = useFlintQuery((api) => api.aiStatus(), [], { mail: false });
  const connect = useAiConnect(() => status.refetch());
  const st = status.data;

  const run = async (fn: () => Promise<unknown>, failure: string) => {
    try {
      await fn();
      status.refetch();
    } catch (err) {
      toast.show({ message: errorText(err, failure), level: "error" });
    }
  };

  return (
    <SectionPage title="+AI" description="Summaries, replies, rewriting and questions about your mail.">
      <ToggleRow
        icon={<Sparkles size={18} strokeWidth={1.5} />}
        title="Enable +AI"
        description="Works when you ask, and in the background for what you turn on below and the brief on Home."
        checked={s.ai.enabled}
        onChange={(v) => void save({ ai: { enabled: v } })}
      />

      <div className={styles.group}>
        <SectionLabel className={styles.groupLabel}>Who answers</SectionLabel>
        <SettingsRow icon={<Laptop size={18} strokeWidth={1.5} />} title="This Mac" description={st ? ON_THIS_MAC[st.onDevice] : "Checking…"}>
          {st?.provider === "apple" ? <InUse />
            : <Button variant={st?.connected ? "ghost" : "primary"} disabled={st?.onDevice !== "ready"} onClick={() => void run(() => flint.aiUseOnDevice(true), "Couldn't switch. Try again.")}>Use this Mac</Button>}
        </SettingsRow>
        <SettingsRow
          icon={<Bot size={18} strokeWidth={1.5} />}
          title={st?.signedIn ? PROVIDER_LABEL[st.signedIn] : "ChatGPT or Grok"}
          description={`Stronger with long threads and careful writing. Uses ${st?.signedIn ? "your" : "the"} plan you ${st?.signedIn ? "signed in with" : "already pay for"}, and sends the mail you ask about to ${st?.signedIn ? PROVIDER_LABEL[st.signedIn] : "that provider"}.`}
        >
          {st?.signedIn && st.provider === "apple" ? <Button variant="ghost" onClick={() => void run(() => flint.aiUseOnDevice(false), "Couldn't switch. Try again.")}>Use {PROVIDER_LABEL[st.signedIn]}</Button> : null}
          {st?.signedIn && st.provider !== "apple" ? (
            <>
              <ChoiceSelect
                label="Model"
                value={st.model ?? ""}
                choices={[...(st.model ? [] : [{ value: "", label: "Default" }]), ...st.models.map((m) => ({ value: m.id, label: m.label }))]}
                onChange={(m) => void run(() => flint.aiSetModel(m), "Couldn't change the model. Try again.")}
              />
              <Button variant="ghost" onClick={() => void run(() => flint.aiDisconnect(), "Couldn't disconnect. Try again.")}>Disconnect</Button>
            </>
          ) : null}
        </SettingsRow>
        {st && !st.signedIn ? <AiConnectPanel connect={connect} quiet={st.onDevice === "ready"} /> : null}
      </div>

      <div className={styles.group}>
        <SectionLabel className={styles.groupLabel}>What it does</SectionLabel>
        <LinkRow icon={<UserRound size={18} strokeWidth={1.5} />} title="Personalization" description="How you write" onClick={() => onOpen("personalization")} />
        <LinkRow icon={<MessageSquareReply size={18} strokeWidth={1.5} />} title="Writing and replies" description="Smart replies, reply language" onClick={() => onOpen("writing")} />
        <LinkRow icon={<ListChecks size={18} strokeWidth={1.5} />} title="Inbox automation" description="Categorization and summaries" onClick={() => onOpen("automation")} />
        <LinkRow icon={<Languages size={18} strokeWidth={1.5} />} title="Translation" description="Automatic translation and default language" onClick={() => onOpen("translation")} />
        <LinkRow icon={<Sparkles size={18} strokeWidth={1.5} />} title="Assistant" description="Ask anything about your mail" onClick={() => onOpen("assistant")} />
      </div>
    </SectionPage>
  );
}
