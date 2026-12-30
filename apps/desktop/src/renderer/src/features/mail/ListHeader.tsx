import { useCallback, useState, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, LayoutList, ListFilter, PenSquare, Search } from "lucide-react";
import clsx from "clsx";
import { useShallow } from "zustand/react/shallow";
import type { ThreadId } from "@flint/core";
import { Button, Dialog, IconButton, Menu, Tooltip, useToast } from "../../ui";
import type { MenuItem } from "../../ui";
import { ProjectSortDialog } from "../../shell/ProjectSortDialog";
import { PaneHeader } from "../../shell/PaneHeader";
import { useApp } from "../../state/AppContext";
import { attachmentsFilterable, filterable, navStore, useNav, type ListFilter as Filter } from "../../state/nav";
import { askEmpty } from "../../state/deleteForever";
import { useList } from "../../state/listStore";
import { useThreadActions } from "../../state/useActions";
import { CATEGORY_TITLES, viewSubtitle, viewTitle } from "../../state/viewMeta";
import { BundleSummary, isBundleCategory } from "../ai/BundleSummary";
import { BUNDLE_CONFIRM_OVER, bundleThreadIds, compose, selectAll } from "./mailCommands";
import styles from "./ListHeader.module.css";

const SCOPED_VIEWS = new Set(["inbox", "pinned", "drafts", "sent", "trash", "archive", "snoozed", "spam", "blocked"]);
const ICON = { size: 17, strokeWidth: 1.6 } as const;

type BundleCategory = "notifications" | "newsletters";
export type BundleTriage = "read" | "archive";
type Pending = { category: BundleCategory; kind: BundleTriage; ids: ThreadId[] };

/**
 * "Mark all as read" and "Archive all" for a Notifications or Newsletters bundle, from its list header or its row.
 * Reads every conversation in the bundle (not only the rows loaded), asks first above 50, and runs the usual thread
 * action so Undo works. Render `dialog` once wherever the hook is used.
 */
export function useBundleTriage(): { triage: (category: BundleCategory, kind: BundleTriage) => Promise<void>; dialog: ReactNode } {
  const { run } = useThreadActions();
  const toast = useToast();
  const [pending, setPending] = useState<Pending | null>(null);

  const apply = useCallback((p: Pending) => void (p.kind === "read" ? run({ type: "read", read: true }, p.ids) : run({ type: "archive" }, p.ids)), [run]);
  const triage = useCallback(async (category: BundleCategory, kind: BundleTriage) => {
    let ids: ThreadId[];
    try {
      ids = await bundleThreadIds(category, navStore.getState().accountId, kind === "read");
    } catch {
      toast.show({ message: `Couldn't read ${CATEGORY_TITLES[category]}. Try again.`, level: "error" });
      return;
    }
    if (ids.length === 0) return;
    if (ids.length > BUNDLE_CONFIRM_OVER) setPending({ category, kind, ids });
    else apply({ category, kind, ids });
  }, [apply, toast]);

  const verb = pending?.kind === "read" ? "Mark as read" : "Archive";
  const dialog = (
    <Dialog
      open={pending !== null}
      onClose={() => setPending(null)}
      title={pending ? `${pending.kind === "read" ? "Mark all as read" : "Archive all"} in ${CATEGORY_TITLES[pending.category]}?` : ""}
      footer={
        <>
          <Button variant="ghost" onClick={() => setPending(null)}>Cancel</Button>
          <Button variant="primary" onClick={() => { if (pending) apply(pending); setPending(null); }}>{verb} {pending?.ids.length}</Button>
        </>
      }
    >
      <p className="t-body">
        {pending?.kind === "read"
          ? `${pending.ids.length} unread conversations will be marked as read.`
          : `${pending?.ids.length ?? 0} conversations will leave your inbox.`} You can undo this right after.
      </p>
    </Dialog>
  );
  return { triage, dialog };
}

const FILTER_LABELS: Record<Filter, string> = { all: "All conversations", unread: "Unread", attachments: "Has attachments" };

export function ListHeader() {
  const { accounts, sidebar, settings, updateSettings } = useApp();
  const nav = useNav(useShallow((s) => ({
    view: s.view, accountId: s.accountId, folderId: s.folderId, projectId: s.projectId, category: s.category, search: s.search, searchOpen: s.searchOpen, listFilter: s.listFilter,
  })));
  const { triage, dialog } = useBundleTriage();
  const [sorting, setSorting] = useState(false);
  const project = nav.view === "project" && !(nav.searchOpen && nav.search.trim()) ? sidebar?.projects.find((p) => p.id === nav.projectId) : undefined;
  const folders = sidebar?.accounts.flatMap((a) => a.folders) ?? [];
  const focused = settings.inbox.focused;
  const title = viewTitle(nav, folders, sidebar?.projects);
  const subtitle = viewSubtitle(nav, accounts);
  // A send-only account only has mail of its own in Drafts and Sent.
  const scopes = nav.view === "drafts" || nav.view === "sent" ? accounts : accounts.filter((a) => !a.sendOnly);
  const scoped = scopes.length > 1 && SCOPED_VIEWS.has(nav.view) && !(nav.searchOpen && nav.search.trim());
  const filled = useList((s) => s.entries.length > 0);
  const emptying = (nav.view === "trash" || nav.view === "spam") && !(nav.searchOpen && nav.search.trim()) ? nav.view : null;
  const bundle = isBundleCategory(nav.category) ? nav.category : null;

  const scopeItems: MenuItem[] = [
    { id: "all", label: "All accounts", checked: nav.accountId === undefined, onSelect: () => navStore.getState().go({ view: nav.view }) },
    ...scopes.map((a) => ({
      id: a.id,
      label: a.email,
      checked: nav.accountId === a.id,
      onSelect: () => navStore.getState().go({ view: nav.view, accountId: a.id }),
    })),
  ];

  const filters: Filter[] = attachmentsFilterable(nav) ? ["all", "unread", "attachments"] : ["all", "unread"];
  const viewItems: MenuItem[] = [
    ...(filterable(nav)
      ? [
          ...filters.map((f): MenuItem => ({
            id: `filter-${f}`, label: FILTER_LABELS[f], checked: nav.listFilter === f, shortcut: f === "unread" ? "shift+u" : undefined,
            onSelect: () => navStore.getState().setListFilter(f),
          })),
          { type: "separator", id: "sep-filter" } as MenuItem,
        ]
      : []),
    ...(nav.view === "inbox" && !nav.category
      ? [{ id: "focused", label: "Focused inbox", checked: focused, toggle: true, onSelect: () => void updateSettings({ inbox: { focused: !focused } }) } as MenuItem]
      : []),
    { id: "select-all", label: "Select all", shortcut: "mod+a", onSelect: selectAll },
    ...(bundle
      ? [
          { type: "separator", id: "sep-bundle" } as MenuItem,
          { id: "read-all", label: "Mark all as read", onSelect: () => void triage(bundle, "read") } as MenuItem,
          { id: "archive-all", label: "Archive all", onSelect: () => void triage(bundle, "archive") } as MenuItem,
        ]
      : []),
  ];

  const heading = scoped ? (
    <Menu
      items={scopeItems}
      trigger={
        <button type="button" className={clsx(styles.titleBtn, "no-drag")} aria-label={`${title}, choose account`}>
          <span className="t-title">{title}</span>
          <ChevronDown size={14} strokeWidth={1.5} color="var(--fg-3)" />
        </button>
      }
    />
  ) : null;

  return (
    <PaneHeader
      title={scoped ? undefined : title}
      subtitle={scoped ? undefined : subtitle}
      leading={
        <>
          {nav.category ? (
            <IconButton label="Back to Inbox" shortcut="Escape" className="no-drag" onClick={() => navStore.getState().closeCategory()}>
              <ChevronLeft {...ICON} />
            </IconButton>
          ) : null}
          {scoped ? (
            <div className={styles.scoped}>
              {heading}
              {subtitle ? <span className={clsx("t-data", styles.subtitle)}>{subtitle}</span> : null}
            </div>
          ) : null}
        </>
      }
    >
      {emptying && filled ? <Button variant="ghost" size="sm" onClick={() => askEmpty(emptying, nav.accountId)}>Empty {emptying === "trash" ? "Trash" : "Spam"}</Button> : null}
      {bundle ? <BundleSummary category={bundle} /> : null}
      {project ? (
        <IconButton label="Categories" pressed={project.sort !== "off"} onClick={() => setSorting(true)}>
          <LayoutList {...ICON} />
        </IconButton>
      ) : null}
      <Menu
        items={viewItems}
        placement="bottom-end"
        trigger={
          <IconButton label={nav.listFilter === "all" ? "Filter and select" : `Filter: ${FILTER_LABELS[nav.listFilter]}`} pressed={nav.listFilter !== "all"}>
            <ListFilter {...ICON} />
          </IconButton>
        }
      />
      <IconButton label="Search" shortcut="/" pressed={nav.searchOpen} onClick={() => (nav.searchOpen ? navStore.getState().closeSearch() : navStore.getState().openSearch())}>
        <Search {...ICON} />
      </IconButton>
      <Tooltip label="New message" shortcut="c">
        <Button variant="primary" size="sm" className={styles.compose} icon={<PenSquare size={15} strokeWidth={1.6} />} onClick={compose} data-compose-origin="">Compose</Button>
      </Tooltip>
      {dialog}
      {project && sorting ? <ProjectSortDialog project={project} onClose={() => setSorting(false)} /> : null}
    </PaneHeader>
  );
}
