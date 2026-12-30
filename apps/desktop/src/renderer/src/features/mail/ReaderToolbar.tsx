import type { ReactNode } from "react";
import { Archive, ArrowLeft, Clock, FolderInput, Inbox, MoreHorizontal, Reply, ShieldCheck, Trash2 } from "lucide-react";
import type { ThreadDetail, ThreadId } from "@flint/core";
import { flint } from "../../lib/api";
import { IconButton, Menu, Tooltip, useToast } from "../../ui";
import type { MenuItem } from "../../ui";
import { useAppCore } from "../../state/AppContext";
import { askDeleteForever } from "../../state/deleteForever";
import { navStore, useNav } from "../../state/nav";
import { useThreadActions } from "../../state/useActions";
import { replyTarget } from "../../state/compose";
import { useInlineReply } from "../../state/inlineReply";
import type { InlineReplyMode } from "../compose/inlineReplyTypes";
import { openMovePicker, openSnooze } from "./mailCommands";
import { categoryMenuItems } from "./rowMenu";
import { blockSender } from "./blockSender";
import { addToCalendar } from "../calendar/fromMail";
import { moveInThread } from "./threadMoves";
import { PRINT_EVENT } from "./printThread";
import styles from "./Reader.module.css";

const ICON = { size: 17, strokeWidth: 1.6 } as const;
export const OUT_OF_INBOX = new Set(["archive", "trash", "spam", "blocked", "folder", "project"]);

type ToolProps = { icon: ReactNode; text: string; label?: string; shortcut?: string; onClick: () => void; "data-snooze-anchor"?: boolean };

/** An icon with its word. The word goes when the reader is narrow; `label` stays as the name and tooltip. */
function Tool({ icon, text, label = text, shortcut, onClick, ...rest }: ToolProps) {
  return (
    <Tooltip label={label} shortcut={shortcut}>
      <button type="button" className={styles.tool} aria-label={label} onClick={onClick} {...rest}>
        {icon}
        <span className={styles.toolText} aria-hidden>{text}</span>
      </button>
    </Tooltip>
  );
}

/** `openId`: the thread being opened. While it loads, `thread` is still the one before, so the bar and its focus stay; its actions already go to the new one. */
export function ReaderToolbar({ thread, openId = thread?.id ?? null }: { thread: ThreadDetail | undefined; openId?: ThreadId | null }) {
  const { settings } = useAppCore();
  const view = useNav((s) => s.view);
  const { run } = useThreadActions();
  const toast = useToast();
  const full = settings.appearance.layout === "full";
  const ids = thread && openId !== null ? [openId] : [];
  const target = thread && thread.id === openId ? replyTarget(thread.messages) : undefined;
  const reply = (mode: InlineReplyMode) => target && useInlineReply.getState().open({ threadId: target.threadId, messageId: target.id, mode });
  const leaveInbox = OUT_OF_INBOX.has(view);
  const inSpam = view === "spam";
  const sender = thread?.messages.findLast((m) => !m.isFromMe)?.from[0];

  const moreItems: MenuItem[] = thread && thread.id === openId
    ? [
        ...(target
          ? [
              { id: "replyAll", label: "Reply all", shortcut: "a", onSelect: () => reply("replyAll") } as MenuItem,
              { id: "forward", label: "Forward", shortcut: "f", onSelect: () => reply("forward") } as MenuItem,
              { type: "separator", id: "sep-reply" } as MenuItem,
            ]
          : []),
        { id: "pin", label: thread.pinned ? "Unpin" : "Pin", shortcut: "s", onSelect: () => void run({ type: "pin", pinned: !thread.pinned }, ids) },
        { id: "unread", label: "Mark as unread", shortcut: "u", onSelect: () => void run({ type: "read", read: false }, ids) },
        ...(OUT_OF_INBOX.has(view) ? [] : [...categoryMenuItems(thread.category, (action) => void run(action, ids)), { type: "separator", id: "sep-cat" } as MenuItem]),
        { id: "mute", label: thread.muted ? "Unmute" : "Mute", shortcut: "m", onSelect: () => void run({ type: "mute", muted: !thread.muted }, ids) },
        inSpam
          ? { id: "spam", label: "Not spam", shortcut: "!", onSelect: () => void run({ type: "spam", spam: false }, ids) }
          : { id: "spam", label: "Mark as spam", shortcut: "!", onSelect: () => void run({ type: "spam", spam: true }, ids) },
        ...(thread.messages.length > 1
          ? [
              { id: "expand", label: "Expand all messages", shortcut: ";", onSelect: () => moveInThread("expand") } as MenuItem,
              { id: "collapse", label: "Collapse all messages", shortcut: ":", onSelect: () => moveInThread("collapse") } as MenuItem,
            ]
          : []),
        { id: "event", label: "Add to calendar\u2026", onSelect: () => void addToCalendar(thread, settings.calendar) },
        { id: "print", label: "Print\u2026", shortcut: "mod+p", onSelect: () => window.dispatchEvent(new Event(PRINT_EVENT)) },
        ...(sender
          ? [
              { type: "separator", id: "sep" } as MenuItem,
              view === "blocked"
                ? ({
                    id: "unblock",
                    label: "Unblock sender",
                    onSelect: () =>
                      void flint.unblockSender(sender.address).then(
                        () => toast.show({ message: `Unblocked ${sender.address}` }),
                        () => toast.show({ message: `Couldn't unblock ${sender.address}. Try again.`, level: "error" }),
                      ),
                  } as MenuItem)
                : ({ id: "block", label: "Block sender", danger: true, onSelect: () => void blockSender(flint, toast, sender.address) } as MenuItem),
            ]
          : []),
      ]
    : [];

  const back = full ? <IconButton label="Back to list" shortcut="Escape" onClick={() => navStore.getState().openThread(null)}><ArrowLeft {...ICON} /></IconButton> : null;
  // Nothing to act on: a strip that still drags the window, and still leads back while a thread loads or fails.
  if (!thread) return <div className={`${styles.toolbar} drag`}>{back ? <div className={`${styles.cluster} no-drag`}>{back}</div> : null}</div>;

  return (
    <div className={`${styles.toolbar} drag`} role="toolbar" aria-label="Conversation actions">
      <div className={`${styles.cluster} no-drag`}>
        {back}
        {inSpam ? (
          <Tool icon={<ShieldCheck {...ICON} />} text="Not spam" shortcut="!" onClick={() => void run({ type: "spam", spam: false }, ids)} />
        ) : leaveInbox ? (
          <Tool icon={<Inbox {...ICON} />} text="Move to Inbox" onClick={() => void run({ type: "inbox" }, ids)} />
        ) : (
          <Tool icon={<Archive {...ICON} />} text="Archive" shortcut="e" onClick={() => void run({ type: "archive" }, ids)} />
        )}
        <Tool icon={<Clock {...ICON} />} text="Snooze" shortcut="h" data-snooze-anchor onClick={() => openSnooze(ids)} />
        <Tool icon={<FolderInput {...ICON} />} text="Move" label="Move to folder or project" shortcut="v" onClick={() => openMovePicker(ids)} />
        <Tool icon={<Trash2 {...ICON} />} text={view === "trash" ? "Delete" : "Trash"} label={view === "trash" ? "Delete forever" : "Trash"} shortcut="#" onClick={() => (view === "trash" ? askDeleteForever(ids) : void run({ type: "trash" }, ids))} />
      </div>
      <span className={styles.grow} />
      <div className={`${styles.cluster} no-drag`}>
        <IconButton label="Reply" shortcut="r" disabled={!target} onClick={() => reply("reply")}><Reply {...ICON} /></IconButton>
        <Menu items={moreItems} placement="bottom-end" trigger={<IconButton label="More"><MoreHorizontal {...ICON} /></IconButton>} />
      </div>
    </div>
  );
}
