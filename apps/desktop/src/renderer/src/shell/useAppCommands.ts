import { useMemo } from "react";
import { compose, deleteDraftRow, openDraftRow, openMovePicker, openSnooze, replyTo } from "../features/mail/mailCommands";
import type { Category } from "@flint/core";
import type { ReplyMode } from "../state/compose";
import { rangeIds, stepKey, threadIdOf } from "../state/grouping";
import { askDeleteForever } from "../state/deleteForever";
import { listStore } from "../state/listStore";
import type { ThreadAction } from "../state/actions";
import { canArchiveIn, navStore, targetIds, type NavState } from "../state/nav";
import { useThreadActions } from "../state/useActions";
import { useAppCore } from "../state/AppContext";
import { useToast } from "../ui/Toast";

const PURE_MAIL_VIEWS = new Set(["home", "calendar", "receipts", "agent_activity", "scheduled"]);

/**
 * What E, # and ! do in the view on screen. Search spans every folder, so it keeps the plain actions.
 * Returns null when the key does nothing here: E where mail is already out of the Inbox, # in Trash (there it asks to delete forever).
 */
export function triageAction(kind: "archive" | "trash" | "spam", nav: Pick<NavState, "view" | "searchOpen" | "search">): ThreadAction | null {
  const view = nav.searchOpen && nav.search.trim() ? "search" : nav.view;
  switch (kind) {
    case "archive": return canArchiveIn(nav) ? { type: "archive" } : null;
    case "trash": return view === "trash" ? null : { type: "trash" };
    case "spam": return { type: "spam", spam: view !== "spam" };
  }
}

/** Imperative app commands shared by keyboard shortcuts, the native menu and the command palette. */
export function useAppCommands() {
  const { run, undo } = useThreadActions();
  const toast = useToast();
  const { settings, updateSettings, narrow, accounts } = useAppCore();
  const split = settings.appearance.layout === "split";

  return useMemo(() => {
    const targets = () => targetIds(navStore.getState());
    const items = () => {
      const ids = new Set(targets());
      return listStore.getState().raw.filter((i) => ids.has(i.id));
    };
    const soleTarget = (): number | null => {
      const ids = targets();
      return ids.length === 1 ? ids[0]! : null;
    };
    const inMailView = () => !navStore.getState().settingsOpen && !PURE_MAIL_VIEWS.has(navStore.getState().view);

    const openCursor = () => {
      const n = navStore.getState();
      const key = n.cursorKey;
      if (!key) return;
      if (key.startsWith("b:")) {
        n.openCategory(key.slice(2) as "notifications" | "newsletters");
        return;
      }
      const id = threadIdOf(key);
      if (id === null) return;
      const row = listStore.getState().raw.find((i) => i.id === id);
      if (n.view === "drafts" && row) void openDraftRow(row, toast.show);
      else if (n.view !== "drafts") n.openThread(id);
    };

    const step = (delta: 1 | -1, extend = false) => {
      const n = navStore.getState();
      const current = n.cursorKey ?? (n.openId !== null ? `t${n.openId}` : null);
      const key = stepKey(listStore.getState().entries, current, delta, true);
      if (!key) return;
      if (extend) return n.extendTo(key, (from, to) => rangeIds(listStore.getState().entries, from, to));
      const id = threadIdOf(key);
      if (split && id !== null && n.view !== "drafts") n.openThread(id);
      else n.setCursor(key);
    };

    return {
      inMailView,
      /** True when a thread is open, checked or under the cursor, so thread actions have something to act on. */
      hasTarget: () => targets().length > 0,
      compose,
      undo,
      step,
      openCursor,
      archive: () => {
        const action = triageAction("archive", navStore.getState());
        if (action) void run(action);
      },
      trash: () => {
        const action = triageAction("trash", navStore.getState());
        if (!action) return askDeleteForever(targets());
        const drafts = navStore.getState().view === "drafts" ? items().filter((i) => i.draft) : [];
        for (const row of drafts) deleteDraftRow(row, toast.show);
        if (drafts.length === 0) void run(action);
        else navStore.getState().clearSelected();
      },
      /** Marks as spam, or as not spam in the Spam view. */
      spam: () => {
        const action = triageAction("spam", navStore.getState());
        if (action) void run(action);
      },
      snooze: () => openSnooze(targets()),
      move: () => openMovePicker(targets()),
      moveToInbox: () => void run({ type: "inbox" }),
      togglePin: () => {
        const list = items();
        const allPinned = list.length > 0 && list.every((i) => i.pinned);
        void run({ type: "pin", pinned: !allPinned });
      },
      toggleRead: () => {
        const anyUnread = items().some((i) => i.unreadCount > 0);
        void run({ type: "read", read: anyUnread });
      },
      setCategory: (category: Category) => void run({ type: "category", category }),
      /** Categories of the targeted conversations that are not all in the same one are listed as null. */
      targetCategory: (): Category | null => {
        const cats = new Set(items().map((i) => i.category));
        return cats.size === 1 ? [...cats][0]! : null;
      },
      toggleMute: () => {
        const list = items();
        const allMuted = list.length > 0 && list.every((i) => i.muted);
        void run({ type: "mute", muted: !allMuted });
      },
      reply: (mode: ReplyMode) => {
        const id = soleTarget();
        if (id !== null) replyTo(id, mode);
      },
      toggleSelect: () => {
        const n = navStore.getState();
        const id = threadIdOf(n.cursorKey);
        if (id !== null) n.toggleSelected(id);
      },
      toggleSidebar: () => navStore.getState().toggleSidebar(narrow),
      toggleFocused: () => void updateSettings({ inbox: { focused: !settings.inbox.focused } }),
      setLayout: (layout: "split" | "full") => void updateSettings({ appearance: { layout } }),
      goAccount: (index: number) => {
        const a = accounts.filter((x) => !x.sendOnly)[index];
        if (a) navStore.getState().go({ view: "inbox", accountId: a.id }, a.email);
      },
    };
  }, [run, undo, settings.inbox.focused, split, narrow, accounts, updateSettings, toast.show]);
}

export type AppCommands = ReturnType<typeof useAppCommands>;
