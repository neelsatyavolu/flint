import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import clsx from "clsx";
import { MoreHorizontal, Plus } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import type { AccountId, Bundle, ProjectGroup, SidebarAccount, ThreadListItem } from "@flint/core";
import { AnchoredMenu, EmptyState, IconButton, SkeletonRows, Button } from "../../ui";
import type { MenuItem } from "../../ui";
import { useAppCore, useSidebar } from "../../state/AppContext";
import { groupByDate, OTHER, rangeIds, sameGroup, type LabelRow } from "../../state/grouping";
import { askDeleteForever } from "../../state/deleteForever";
import { listStore, useList } from "../../state/listStore";
import { filterable, navStore, useNav, type ListFilter } from "../../state/nav";
import { LABEL_ROW_HEIGHT, rowHeight } from "../../state/rowMetrics";
import { emptyCopy } from "../../state/viewMeta";
import { useThreadActions } from "../../state/useActions";
import { flint } from "../../lib/api";
import { describeEvent, detectMac } from "../../lib/shortcuts";
import { singleKeyShortcutsOn } from "../../shell/useGlobalShortcuts";
import { BundleRow } from "./BundleRow";
import { ListFooter } from "./ListFooter";
import { useBundleTriage } from "./ListHeader";
import { ThreadRow, rowDomId } from "./ThreadRow";
import { blockSender } from "./blockSender";
import { deleteDraftRow, openDraftRow, openMovePicker, openSnooze, replyTo, selectAll } from "./mailCommands";
import { rowMenuItems } from "./rowMenu";
import { activeLabelIndex, rowOffsets } from "./stickyLabel";
import { useToast } from "../../ui/Toast";
import { CategoryDialog, type CategoryDialogState } from "./CategoryDialog";
import { categorySections, useCategoryDrop } from "./useCategoryDrop";
import { useSortsProject } from "./ProjectCategories";
import { LEAVE_MS, useListMotion } from "./useListMotion";
import { canAnimate } from "../../lib/motion";
import styles from "./ThreadList.module.css";

const OVERSCAN = 8;
/** A list that loads faster than this never shows its skeleton, so quick view changes do not flash. */
const SKELETON_DELAY_MS = 140;
/** Drag payload: a JSON array of thread ids. The sidebar's folder and mailbox rows accept it. */
export const THREADS_MIME = "application/x-flint-threads";

function useDelayedFlag(on: boolean, ms: number): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!on) {
      setShown(false);
      return;
    }
    const t = setTimeout(() => setShown(true), ms);
    return () => clearTimeout(t);
  }, [on, ms]);
  return on && shown;
}
const LOAD_AHEAD = 12;
const INBOX_LIKE = new Set(["inbox", "snoozed", "pinned", "drafts", "sent", "folder", "search"]);

const FILTER_EMPTY: Record<Exclude<ListFilter, "all">, string> = { unread: "No unread mail here.", attachments: "No attachments here." };

/**
 * An account in scope that is still on its first sync (it has never finished one), with how far along it is.
 * The list is empty only because mail has not arrived yet, so the empty state says that instead of "Inbox zero."
 */
export function firstSyncProgress(accounts: SidebarAccount[], accountId: AccountId | undefined): { done: number; total: number } | null {
  const syncing = accounts.filter((a) => (accountId === undefined || a.account.id === accountId) && a.sync.state === "syncing" && !a.sync.lastSyncAt);
  if (syncing.length === 0) return null;
  return syncing.reduce((sum, a) => ({ done: sum.done + (a.sync.progress?.done ?? 0), total: sum.total + (a.sync.progress?.total ?? 0) }), { done: 0, total: 0 });
}

/** Sets the drag payload (the selection, or just this row) and a small "N conversations" drag image. */
function startDrag(item: ThreadListItem, e: DragEvent) {
  const { selected } = navStore.getState();
  // Local-only drafts carry negative ids: they are not conversations and cannot be moved.
  const ids = (selected.includes(item.id) ? selected : [item.id]).filter((id) => id > 0);
  if (ids.length === 0) {
    e.preventDefault();
    return;
  }
  e.dataTransfer.setData(THREADS_MIME, JSON.stringify(ids));
  e.dataTransfer.effectAllowed = "move";
  const ghost = document.createElement("div");
  ghost.className = clsx("t-body", styles.dragImage);
  ghost.textContent = ids.length === 1 ? "1 conversation" : `${ids.length} conversations`;
  document.body.appendChild(ghost);
  e.dataTransfer.setDragImage(ghost, 12, 14);
  setTimeout(() => ghost.remove(), 0);
}

/** Opens the row menu from the keyboard: a contextmenu event at the cursor row, as a right-click there would send. */
function openRowMenu(cursorKey: string | null): boolean {
  const el = cursorKey ? document.getElementById(rowDomId(cursorKey)) : null;
  if (!el) return false;
  const r = el.getBoundingClientRect();
  el.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left + 24, clientY: r.top + r.height / 2 }));
  return true;
}

/** Empty state shown when the list has no rows; isolated so only an empty list subscribes to sidebar sync ticks. */
function EmptyThreadList({ nav }: { nav: { view: string; accountId?: AccountId; folderId?: number; projectId?: number; category?: string; search: string; searchOpen: boolean; listFilter: ListFilter } }) {
  const sidebar = useSidebar();
  const filtered = nav.listFilter !== "all" && filterable(nav as Parameters<typeof filterable>[0]);
  const syncing = !filtered && !(nav.searchOpen && nav.search.trim()) ? firstSyncProgress(sidebar?.accounts ?? [], nav.accountId) : null;
  if (syncing) {
    const pct = syncing.total > 0 ? Math.min(100, Math.round((syncing.done / syncing.total) * 100)) : null;
    return (
      <div className={styles.fill}>
        <EmptyState
          title="Getting your mail…"
          description={pct === null ? "Your first sync has started." : `${syncing.done.toLocaleString()} of ${syncing.total.toLocaleString()} messages`}
          action={pct === null ? undefined : <div className={styles.progress} role="progressbar" aria-label="First sync" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${pct}%` }} /></div>}
          markSize={48}
        />
      </div>
    );
  }
  const copy = filtered ? { title: FILTER_EMPTY[nav.listFilter as Exclude<ListFilter, "all">] } : emptyCopy(nav as Parameters<typeof emptyCopy>[0]);
  return (
    <div className={styles.fill}>
      <EmptyState
        title={copy.title}
        description={"description" in copy ? copy.description : undefined}
        action={filtered ? <Button variant="ghost" onClick={() => navStore.getState().setListFilter("all")}>Show all</Button> : undefined}
        markSize={48}
      />
    </div>
  );
}

/** A group's name; a project's subcategory follows its category, so the pinned label always says both. */
function RowLabel({ row }: { row: LabelRow }) {
  return row.sub ? <><span className={styles.labelParent}>{row.label}</span><span aria-hidden className={styles.labelSlash}>/</span>{row.sub}</> : row.label;
}

/** "…" at the end of a category's heading. */
function LabelMenuButton({ group, onOpen, sticky }: { group: ProjectGroup; onOpen: (group: ProjectGroup, at: { x: number; y: number }) => void; sticky?: boolean }) {
  return (
    <span className={styles.labelMenu}>
      <IconButton
        label={`Options for ${group.subcategory ?? group.category}`}
        size={24}
        tabIndex={sticky ? -1 : undefined}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          onOpen(group, { x: r.left, y: r.bottom + 4 });
        }}
      >
        <MoreHorizontal size={14} strokeWidth={1.75} />
      </IconButton>
    </span>
  );
}

type OpenMenuState =
  | { x: number; y: number; kind: "bundle"; bundle: Bundle }
  | { x: number; y: number; kind: "category"; group: ProjectGroup }
  | { x: number; y: number; kind: "thread"; item: ThreadListItem; ids: number[] };

export function ThreadList() {
  const { settings, accounts } = useAppCore();
  const nav = useNav(useShallow((s) => ({
    view: s.view, accountId: s.accountId, folderId: s.folderId, projectId: s.projectId, category: s.category, search: s.search, searchOpen: s.searchOpen,
    openId: s.openId, cursorKey: s.cursorKey, selected: s.selected, listFilter: s.listFilter,
  })));
  const entries = useList((s) => s.entries);
  const status = useList((s) => s.status);
  const stale = useList((s) => s.stale);
  const error = useList((s) => s.error);
  const pageError = useList((s) => s.pageError);
  const hasMore = useList((s) => s.nextCursor !== null);
  const serverSearch = useList((s) => s.serverSearch);
  const loadingOlder = useList((s) => s.loadingOlder);
  const olderOnServer = useList((s) => s.olderOnServer);
  const hiddenIn = useList((s) => s.hiddenIn);
  const listKey = useList((s) => s.queryKey);
  const listCategory = useList((s) => s.query?.category);
  const sectioned = useList((s) => s.categories !== null);
  const autoOlder = useRef<string | null>(null);
  const { run } = useThreadActions();
  const toast = useToast();
  const { triage, dialog } = useBundleTriage();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(() => Date.now());
  const [stickyAt, setStickyAt] = useState(-1);
  const [menuState, setMenuState] = useState<OpenMenuState | null>(null);
  const pending = (status === "loading" || status === "idle") && entries.length === 0;
  const showSkeleton = useDelayedFlag(pending, SKELETON_DELAY_MS);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  const { density, previewLines, avatars, accountColors } = settings.appearance;
  const compact = density === "compact";
  const rows = useMemo(() => groupByDate(entries, now), [entries, now]);
  const rowIndexByKey = useMemo(() => {
    const map = new Map<string, number>();
    for (let i = 0; i < rows.length; i++) map.set(rows[i]!.key, i);
    return map;
  }, [rows]);
  const selectedSet = useMemo(() => new Set(nav.selected), [nav.selected]);
  const threadH = rowHeight(density, previewLines);
  const heights = useMemo(() => rows.map((r) => (r.kind === "label" ? LABEL_ROW_HEIGHT : threadH)), [rows, threadH]);
  const offsets = useMemo(() => rowOffsets(heights), [heights]);
  const sections = useMemo(() => (sectioned ? categorySections(rows, offsets, heights) : []), [sectioned, rows, offsets, heights]);
  const labelIdx = useMemo(() => rows.flatMap((r, i) => (r.kind === "label" ? [i] : [])), [rows]);
  const colors = useMemo(() => new Map(accounts.map((a) => [a.id, a.color])), [accounts]);
  const showAccountColor = accountColors && accounts.length > 1 && !nav.accountId;

  const virt = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => heights[i] ?? threadH,
    getItemKey: (i) => rows[i]?.key ?? i,
    overscan: OVERSCAN,
    initialRect: { width: 380, height: 900 },
  });
  const paneRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  // Typing in search changes the list on every key: its results just appear.
  useListMotion(paneRef, canvasRef, rows, offsets, listKey, { stale, pending, quiet: nav.searchOpen });
  const items = virt.getVirtualItems();
  const [categoryDialog, setCategoryDialog] = useState<CategoryDialogState | null>(null);
  const projectId = nav.projectId;
  const drop = useCategoryDrop(sections, () => canvasRef.current, useSortsProject(), (ids, to) => {
    if (projectId === undefined) return;
    if (!to) {
      setCategoryDialog({ kind: "new", projectId, ids });
      return;
    }
    const groups = new Map(listStore.getState().raw.map((i) => [i.id, i.group]));
    const moving = ids.filter((id) => !sameGroup(groups.get(id), to));
    if (moving.length) void run({ type: "projectCategory", projectId, group: to }, moving);
  });
  const openLabelMenu = useCallback((group: ProjectGroup, at: { x: number; y: number }) => setMenuState({ ...at, kind: "category", group }), []);
  const categoryMenu = (group: ProjectGroup): MenuItem[] => {
    if (projectId === undefined) return [];
    const rename = (g: ProjectGroup): MenuItem => ({ id: `rename-${g.subcategory ? "sub" : "category"}`, label: `Rename ${g.subcategory ?? g.category}\u2026`, onSelect: () => setCategoryDialog({ kind: "rename", projectId, group: g }) });
    return group.subcategory ? [rename(group), rename({ category: group.category, subcategory: null })] : [rename(group)];
  };
  const lastVisible = items.at(-1)?.index ?? 0;

  // Categories are only complete once every conversation is here, so a sorted project loads all of them.
  useEffect(() => {
    if (hasMore && !pageError && rows.length > 0 && (sectioned || lastVisible >= rows.length - LOAD_AHEAD)) void listStore.getState().loadMore();
  }, [hasMore, pageError, lastVisible, rows.length, sectioned]);

  // Reaching the end of what is local pulls one batch of older mail by itself; after that the footer asks.
  useEffect(() => {
    if (hasMore || !olderOnServer || status !== "ready" || listKey === null || autoOlder.current === listKey) return;
    if (rows.length > 0 && lastVisible < rows.length - 1) return;
    autoOlder.current = listKey;
    void listStore.getState().loadOlder();
  }, [hasMore, olderOnServer, status, listKey, rows.length, lastVisible]);

  // A bundle whose last thread was archived or deleted closes back to the inbox. One opened empty, or emptied by
  // the unread filter, stays.
  const filledKey = useRef<string | null>(null);
  const emptied = entries.length === 0 && listCategory !== undefined && nav.listFilter === "all" && status === "ready" && !hasMore && listKey !== null && filledKey.current === listKey;
  useEffect(() => {
    if (entries.length > 0 && !stale) filledKey.current = listKey;
  }, [entries.length, listKey, stale]);
  useEffect(() => {
    if (!emptied || !listCategory) return;
    const close = () => {
      if (navStore.getState().category !== listCategory) return;
      listStore.getState().forgetBundle(listCategory);
      navStore.getState().closeCategory();
    };
    if (!canAnimate()) {
      close();
      return;
    }
    // The last row is on its way out: the inbox comes in once it is gone.
    const t = setTimeout(close, LEAVE_MS);
    return () => clearTimeout(t);
  }, [emptied, listCategory]);

  // The scroller stays mounted across lists that paint from memory: a list seen before comes back where it was left,
  // a new one starts at the top.
  // While a list still loads, the rows of the one before stay where they are.
  useLayoutEffect(() => {
    if (stale) return;
    const place = listStore.getState().place();
    if (scrollRef.current) scrollRef.current.scrollTop = place.scrollTop;
    if (place.cursorKey && navStore.getState().cursorKey === null) navStore.getState().setCursor(place.cursorKey);
  }, [listKey, stale, pending]);

  const onScroll = useCallback(() => {
    const top = scrollRef.current?.scrollTop ?? 0;
    const next = activeLabelIndex(labelIdx, offsets, top);
    setStickyAt((cur) => (cur === next ? cur : next));
    if (!listStore.getState().stale) listStore.getState().savePlace({ scrollTop: top });
  }, [labelIdx, offsets]);
  useEffect(onScroll, [onScroll]);

  useEffect(() => {
    if (!nav.cursorKey) return;
    const at = rowIndexByKey.get(nav.cursorKey);
    if (at === undefined) return;
    virt.scrollToIndex(at, { align: "auto" });
    // Navigating away clears the cursor first; only a cursor on this list's rows is worth remembering.
    listStore.getState().savePlace({ cursorKey: nav.cursorKey });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nav.cursorKey]);

  // "Needs you" arrives after the list and can lift the cursor's row to the top. Follow it while the keyboard is in use.
  const needsYou = useList((s) => s.needsYou);
  useEffect(() => {
    if (!nav.cursorKey || !scrollRef.current?.contains(document.activeElement)) return;
    const at = rows.findIndex((r) => r.key === nav.cursorKey);
    if (at !== -1) virt.scrollToIndex(at, { align: "auto" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsYou]);

  const onSelect = useCallback((item: ThreadListItem, e: MouseEvent) => {
    const n = navStore.getState();
    const key = `t${item.id}`;
    if (e.metaKey || e.ctrlKey) {
      n.toggleSelected(item.id);
      n.setCursor(key);
    } else if (e.shiftKey) {
      n.extendTo(key, (from, to) => rangeIds(listStore.getState().entries, from, to));
    } else if (n.view === "drafts") {
      n.setCursor(key);
      void openDraftRow(item, toast.show);
    } else {
      n.openThread(item.id);
    }
  }, [toast.show]);

  const onCheck = useCallback((item: ThreadListItem, shift: boolean) => {
    const n = navStore.getState();
    if (shift) n.extendTo(`t${item.id}`, (from, to) => rangeIds(listStore.getState().entries, from, to));
    // A checkbox picks just this row: unlike Cmd-click, it does not pull the open thread into the selection.
    else n.check(item.id);
  }, []);

  const onBundle = useCallback((b: Bundle) => navStore.getState().openCategory(b.category), []);
  const onTriage = useCallback((b: Bundle, kind: "read" | "archive") => void triage(b.category, kind), [triage]);
  const onPin = useCallback((i: ThreadListItem) => void run({ type: "pin", pinned: !i.pinned }, [i.id]), [run]);
  const onArchive = useCallback((i: ThreadListItem) => void run({ type: "archive" }, [i.id]), [run]);
  const onTrash = useCallback(
    (i: ThreadListItem) => {
      if (i.draft) deleteDraftRow(i, toast.show);
      else if (navStore.getState().view === "trash") askDeleteForever([i.id]);
      else void run({ type: "trash" }, [i.id]);
    },
    [run, toast.show],
  );
  const onSnooze = useCallback((i: ThreadListItem) => openSnooze([i.id]), []);
  const menuHandlers = useMemo(
    () => ({
      run: (a: Parameters<typeof run>[0], ids: number[]) => void run(a, ids),
      snooze: openSnooze,
      move: openMovePicker,
      openDraft: (i: ThreadListItem) => void openDraftRow(i, toast.show),
      deleteDraft: onTrash,
      reply: (i: ThreadListItem, m: "reply" | "replyAll" | "forward") => replyTo(i.id, m),
      block: (i: ThreadListItem) => {
        const sender = i.participants.find((p) => p.name.toLowerCase() !== "me");
        if (sender) void blockSender(flint, toast, sender.address);
      },
    }),
    [run, toast, onTrash],
  );
  const bundleMenu = useCallback((b: Bundle): MenuItem[] => [
    { id: "open", label: "Open", shortcut: "↵", onSelect: () => onBundle(b) },
    { type: "separator", id: "s1" },
    { id: "read-all", label: "Mark all as read", disabled: b.unreadCount === 0, onSelect: () => onTriage(b, "read") },
    { id: "archive-all", label: "Archive all", onSelect: () => onTriage(b, "archive") },
  ], [onBundle, onTriage]);

  const onCanvasContextMenu = useCallback((e: MouseEvent<HTMLDivElement>) => {
    const target = (e.target as Element | null)?.closest("[data-motion-key]");
    const key = target?.getAttribute("data-motion-key");
    if (!key) return;
    const idx = rowIndexByKey.get(key);
    const row = idx !== undefined ? rows[idx] : undefined;
    if (!row) return;
    if (row.kind === "label") {
      if (!row.group || row.group.category === OTHER) return;
      e.preventDefault();
      openLabelMenu(row.group, { x: e.clientX, y: e.clientY });
      return;
    }
    e.preventDefault();
    if (row.kind === "bundle") {
      setMenuState({ x: e.clientX, y: e.clientY, kind: "bundle", bundle: row.bundle });
    } else {
      const selected = navStore.getState().selected;
      const ids = selected.includes(row.item.id) ? selected : [row.item.id];
      setMenuState({ x: e.clientX, y: e.clientY, kind: "thread", item: row.item, ids });
    }
  }, [rowIndexByKey, rows, openLabelMenu]);

  const closeMenu = useCallback(() => setMenuState(null), []);

  // Both handlers act only on the listbox itself: focus and keys from a row checkbox, or from a menu or dialog that
  // React bubbles up through its portal, are not the list's.
  // A press on a row focuses the list first. Only the keyboard needs a row picked for it: picking one here would scroll
  // the list to its top from under the pointer.
  const pressing = useRef(false);
  const onPress = useCallback(() => {
    pressing.current = true;
    setTimeout(() => { pressing.current = false; }, 0);
  }, []);
  const onFocus = useCallback((e: FocusEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || pressing.current) return;
    const n = navStore.getState();
    const first = listStore.getState().entries[0];
    if (n.cursorKey === null && n.openId === null && first) n.setCursor(first.key);
  }, []);

  const onKeyDown = useCallback((e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    const combo = describeEvent(e.nativeEvent, detectMac());
    const n = navStore.getState();
    let handled = true;
    if (combo === "mod+a") selectAll();
    else if (combo === "shift+u" && filterable(n) && singleKeyShortcutsOn()) n.setListFilter(n.listFilter === "unread" ? "all" : "unread");
    else if (combo === "shift+F10" || combo === "ContextMenu") handled = openRowMenu(n.cursorKey ?? (n.openId !== null ? `t${n.openId}` : null));
    else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, []);

  const inPane = (body: ReactNode) => <div ref={paneRef} className={styles.pane}>{body}</div>;
  if (pending) return inPane(<div className={styles.fill}>{showSkeleton ? <SkeletonRows count={12} density={density} rowHeight={threadH} /> : null}</div>);
  if (status === "error" && rows.length === 0) {
    return inPane(
      <div className={styles.fill}>
        <EmptyState title="Couldn't load mail" description={error ?? undefined} action={<Button variant="ghost" onClick={() => void listStore.getState().refresh()}>Try again</Button>} markSize={48} />
      </div>,
    );
  }
  if (rows.length === 0) {
    if (emptied) return inPane(<div className={styles.fill} />);
    if (olderOnServer || serverSearch !== "idle" || loadingOlder || hiddenIn.length > 0) return inPane(<div className={styles.fill}><ListFooter empty /></div>);
    return inPane(<EmptyThreadList nav={nav} />);
  }

  const stickyLabel = stickyAt >= 0 ? rows[stickyAt] : undefined;
  const inboxLike = INBOX_LIKE.has(nav.view);
  const selecting = nav.selected.length > 0;
  const activeKey = nav.cursorKey ?? (nav.openId !== null ? `t${nav.openId}` : null);
  const activeShown = activeKey !== null && rowIndexByKey.has(activeKey);
  const openMenuItems =
    menuState === null ? null
    : menuState.kind === "bundle" ? bundleMenu(menuState.bundle)
    : menuState.kind === "category" ? categoryMenu(menuState.group)
    : rowMenuItems(menuState.item, menuState.ids, menuHandlers, inboxLike, nav.view);

  return inPane(
    <div
      ref={scrollRef}
      data-scroller
      className={clsx(styles.scroll, stale && styles.stale)}
      onScroll={onScroll}
      onMouseDown={onPress}
      onFocus={onFocus}
      onKeyDown={onKeyDown}
      {...drop.handlers}
      role="listbox"
      tabIndex={0}
      aria-label="Conversations"
      aria-multiselectable
      aria-activedescendant={activeShown ? rowDomId(activeKey) : undefined}
      aria-busy={stale || undefined}
      inert={stale || undefined}
    >
      {stickyLabel?.kind === "label" ? <div className={clsx("t-label", styles.sticky)} data-pinned-label role="presentation" aria-hidden><RowLabel row={stickyLabel} />{stickyLabel.group && stickyLabel.group.category !== OTHER ? <LabelMenuButton group={stickyLabel.group} onOpen={openLabelMenu} sticky /> : null}</div> : null}
      <div ref={canvasRef} className={styles.canvas} style={{ height: virt.getTotalSize() }} onContextMenu={onCanvasContextMenu}>
        {drop.target ? <div className={styles.dropSection} style={{ top: drop.target.top, height: drop.target.height }} aria-hidden /> : null}
        {items.map((v) => {
          const row = rows[v.index];
          if (!row) return null;
          const style = { height: v.size, transform: `translateY(${v.start}px)` };
          if (row.kind === "label") {
            return <div key={row.key} className={clsx("t-label", styles.label)} style={style} role="presentation" data-motion-key={row.key}><RowLabel row={row} />{row.group && row.group.category !== OTHER ? <LabelMenuButton group={row.group} onOpen={openLabelMenu} /> : null}</div>;
          }
          if (row.kind === "bundle") {
            return (
              <div key={row.key} className={styles.row} style={style} data-row-key={row.key} data-motion-key={row.key}>
                <BundleRow bundle={row.bundle} compact={compact} cursor={nav.cursorKey === row.key} now={now} onOpen={onBundle} onTriage={onTriage} />
              </div>
            );
          }
          const item = row.item;
          const inSelection = selectedSet.has(item.id);
          return (
            <div key={row.key} className={styles.row} style={style} data-row-key={row.key} data-motion-key={row.key}>
              <ThreadRow
                item={item}
                compact={compact}
                previewLines={previewLines}
                avatars={avatars !== "off"}
                accountColor={showAccountColor ? colors.get(item.accountId) ?? null : null}
                open={nav.openId === item.id}
                cursor={nav.cursorKey === row.key}
                checked={inSelection}
                selecting={selecting}
                now={now}
                onSelect={onSelect}
                onCheck={onCheck}
                onDragStart={startDrag}
                onPin={onPin}
                onArchive={onArchive}
                onTrash={onTrash}
                onSnooze={onSnooze}
              />
            </div>
          );
        })}
      </div>
      {menuState && openMenuItems ? <AnchoredMenu x={menuState.x} y={menuState.y} items={openMenuItems} onClose={closeMenu} /> : null}
      <ListFooter />
      {/* Room for the floating Ask field, so it never covers the last rows. */}
      <div className={styles.clearance} aria-hidden />
      {drop.dragging ? <div className={clsx("t-body", styles.newCategory, drop.overNew && styles.newCategoryOver)} data-new-category aria-hidden><Plus size={14} strokeWidth={1.75} />New category</div> : null}
      {dialog}
      {categoryDialog ? <CategoryDialog state={categoryDialog} onClose={() => setCategoryDialog(null)} /> : null}
    </div>,
  );
}
