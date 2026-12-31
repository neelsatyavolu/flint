import { Archive, BellOff, Bot, Check, Clock, Eye, Folder, List, Pencil, Pin, Search, Send, Settings, ShieldAlert, Trash2, Undo2, type LucideIcon } from "lucide-react";
import { isRead } from "./activityModel";

/** First match wins, so the narrower names come first. */
const ICONS: readonly (readonly [RegExp, LucideIcon])[] = [
  [/settings/i, Settings],
  [/search/i, Search],
  [/^(sendDraft|rsvp|cancelSend)$/, Send],
  [/^(trash|deleteDraft|deleteServerDraft)$/, Trash2],
  [/^archive$/, Archive],
  [/spam|block/i, ShieldAlert],
  [/snooze/i, Clock],
  [/pinned/i, Pin],
  [/muted|unsubscribe/i, BellOff],
  [/^markRead$/, Check],
  [/^undo$/, Undo2],
  [/^list/, List],
];
const CHANGES: readonly (readonly [RegExp, LucideIcon])[] = [[/draft|attachment/i, Pencil], [/moveTo|project|category/i, Folder]];

/** The icon for the kind of thing an agent did. */
export function methodIcon(method: string): LucideIcon {
  const read = isRead(method);
  return [...ICONS, ...(read ? [] : CHANGES)].find(([name]) => name.test(method))?.[1] ?? (read ? Eye : Bot);
}
