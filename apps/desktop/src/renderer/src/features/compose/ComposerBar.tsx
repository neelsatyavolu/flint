import type { JSX } from "react";
import { Bell, BellRing, Clock, Eye, EyeOff, FileText, Minus, Paperclip, Sparkles, SpellCheck, X } from "lucide-react";
import type { Signature, Template } from "@flint/core";
import { formatPresetTime } from "../../lib/time";
import { DateTimePanel } from "../../ui/DateTimePicker";
import { IconButton } from "../../ui/IconButton";
import { Menu, type MenuItem } from "../../ui/Menu";
import { Popover } from "../../ui/Popover";
import { ReminderPicker } from "./ReminderPicker";
import { signaturesForAccount } from "./signature";
import type { Fields } from "./useComposerSession";
import { PROOFREAD_COMBO } from "./useProofread";
import type { SaveState } from "./autosave";
import styles from "./Composer.module.css";

export const SAVE_LABEL: Record<SaveState, string> = { idle: "", saving: "Saving", saved: "Saved", error: "Couldn't save" };

/** Opens the Send later picker from the composer and the docked reply. */
export const SEND_LATER_COMBO = "mod+shift+Enter";

export const RECEIPTS_ON = "Read receipts on: Penfold tells you when each recipient opens this";
export const RECEIPTS_OFF = "Read receipts off: Penfold won't track opens for this message";

type BarProps = { title: string; onMinimize: () => void; onClose: () => void };

/** Composer top bar: what this is on the left, minimize and close on the right. The tools and Send are in ReplyToolbar, under the text. */
export function ComposerBar({ title, onMinimize, onClose }: BarProps): JSX.Element {
  return (
    <div className={`${styles.bar} drag`}>
      <h2 className={styles.barTitle}>{title}</h2>
      <div className={`${styles.group} no-drag`}>
        <IconButton label="Minimize" onClick={onMinimize}><Minus size={17} strokeWidth={1.6} /></IconButton>
        <IconButton label="Close and save draft" shortcut="esc" onClick={onClose}><X size={17} strokeWidth={1.6} /></IconButton>
      </div>
    </div>
  );
}

type ToolsProps = {
  fields: Fields;
  templates: Template[];
  /** Why a receipt cannot be tracked, or null. The toggle then shows the reason as its tooltip and does nothing. */
  receiptsBlockedReason: string | null;
  aiOpen: boolean;
  onToggleAi: () => void;
  proofreading: boolean;
  onProofread: () => void;
  onAttach: () => void;
  onTemplate: (t: Template) => void;
  onRemind: (at: number | null) => void;
  onSendLater: (at: number) => void;
  /** The Send later picker's open state, so mod+shift+Enter can open it. Uncontrolled when omitted. */
  sendLaterOpen?: boolean;
  onSendLaterOpenChange?: (open: boolean) => void;
  onToggleTrack: () => void;
  /** Where menus and pickers open. The docked reply sits at the bottom of the window, so it passes "top-start". */
  placement?: "bottom-start" | "top-start";
};

/** +AI, proofread, attach, templates, reminder, send later and the receipt toggle. Shared by the full composer bar and the docked reply. */
export function ComposerTools(p: ToolsProps): JSX.Element {
  const { fields } = p;
  const now = Date.now();
  const templateItems: MenuItem[] = p.templates.length
    ? [{ type: "label", label: "Insert template" }, ...p.templates.map((t) => ({ id: `t${t.id}`, label: t.name, onSelect: () => p.onTemplate(t) }))]
    : [{ id: "none", label: "No templates yet", disabled: true, onSelect: () => undefined }];
  const remindLabel = fields.remindAt ? `Reminder: ${formatPresetTime(fields.remindAt, now)}` : "Remind me if no reply";
  return (
    <>
        <IconButton label="+AI" pressed={p.aiOpen} onClick={p.onToggleAi}><Sparkles size={17} strokeWidth={1.6} /></IconButton>
        <IconButton label="Proofread" shortcut={PROOFREAD_COMBO} pressed={p.proofreading} onClick={p.onProofread}><SpellCheck size={17} strokeWidth={1.6} /></IconButton>
        <IconButton label="Attach files" onClick={p.onAttach}><Paperclip size={17} strokeWidth={1.6} /></IconButton>
        <Menu items={templateItems} placement={p.placement === "top-start" ? "top-start" : "bottom-end"} trigger={<IconButton label="Templates"><FileText size={17} strokeWidth={1.6} /></IconButton>} />
        <ReminderPicker
          value={fields.remindAt}
          onPick={p.onRemind}
          trigger={<IconButton label={remindLabel} pressed={fields.remindAt !== null}>{fields.remindAt ? <BellRing size={17} strokeWidth={1.6} /> : <Bell size={17} strokeWidth={1.6} />}</IconButton>}
        />
        <Popover
          label="Send later"
          placement="bottom-start"
          open={p.sendLaterOpen}
          onOpenChange={p.onSendLaterOpenChange}
          trigger={<IconButton label="Send later" shortcut={SEND_LATER_COMBO}><Clock size={17} strokeWidth={1.6} /></IconButton>}
        >
          {(close) => <DateTimePanel title="Send later" onPick={(at) => { p.onSendLater(at); close(); }} />}
        </Popover>
        {p.receiptsBlockedReason ? (
          <IconButton label={p.receiptsBlockedReason} aria-disabled className={styles.receiptsBlocked}>
            <EyeOff size={17} strokeWidth={1.6} />
          </IconButton>
        ) : (
          <IconButton label={fields.track ? RECEIPTS_ON : RECEIPTS_OFF} pressed={fields.track} onClick={p.onToggleTrack}>
            {fields.track ? <Eye size={17} strokeWidth={1.6} /> : <EyeOff size={17} strokeWidth={1.6} />}
          </IconButton>
        )}
    </>
  );
}

/** The signature and discard items of the More menu. */
export function moreMenuItems(p: { fields: Fields; signatures: Signature[]; onSignature: (s: Signature | null) => void; onDiscard: () => void; onSendArchive?: () => void }): MenuItem[] {
  const sigs = signaturesForAccount(p.signatures, p.fields.accountId);
  return [
    ...(p.onSendArchive ? [{ id: "send-archive", label: "Send and archive", shortcut: "mod+alt+Enter", onSelect: p.onSendArchive } as MenuItem, { type: "separator" } as MenuItem] : []),
    { type: "label", label: "Signature" },
    { id: "sig-none", label: "None", checked: p.fields.signatureId === null, onSelect: () => p.onSignature(null) },
    ...sigs.map((s) => ({ id: `sig${s.id}`, label: s.name, checked: p.fields.signatureId === s.id, onSelect: () => p.onSignature(s) })),
    { type: "separator" },
    { id: "discard", label: "Discard draft", danger: true, onSelect: p.onDiscard },
  ];
}
