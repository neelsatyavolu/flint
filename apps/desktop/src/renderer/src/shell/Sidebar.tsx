import { useMemo, useRef, type DragEvent, type ReactNode } from "react";
import { Activity, Archive, Ban, CalendarClock, CalendarDays, Clock, Eye, FileText, Folder, Home, Inbox, MoreHorizontal, PanelLeft, Pin, Send, Settings, ShieldAlert, Sparkles, Trash2 } from "lucide-react";
import clsx from "clsx";
import { useShallow } from "zustand/react/shallow";
import type { Account, Folder as MailFolder } from "@flint/core";
import { openAsk } from "../features/ai/events";
import { isMac } from "../lib/host";
import { Reveal, useGlide } from "../lib/motion";
import { Avatar, FlintMark, IconButton, useToast } from "../ui";
import { useApp } from "../state/AppContext";
import type { ThreadAction } from "../state/actions";
import { listStore } from "../state/listStore";
import { useCalendar } from "../features/calendar/calendarStore";
import { navStore, useNav, type NavTarget } from "../state/nav";
import { useThreadActions } from "../state/useActions";
import { isActiveTarget, moreFolders, sidebarCounts, syncSummary } from "../state/sidebarModel";
import { NavItem, THREADS_MIME } from "./NavItem";
import { SidebarProjects } from "./SidebarProjects";
import { Section } from "./SidebarSection";
import { SyncButton } from "./SyncButton";
import styles from "./Sidebar.module.css";

const ICON = { size: 17, strokeWidth: 1.6 } as const;
const MORE_VIEWS = new Set(["scheduled", "archive", "spam", "blocked", "receipts", "folder"]);

/** The account's picture, or its generated avatar when it has none (the same source as Settings, Accounts). */
function AccountChip({ account }: { account: Account }) {
  return <Avatar address={account.email} name={account.name} accountId={account.id} size={16} className={styles.chip} />;
}

type Props = { rail: boolean; onNavigated?: () => void };

export function Sidebar({ rail, onNavigated }: Props) {
  const { sidebar, accounts, narrow } = useApp();
  const nav = useNav(
    useShallow((s) => ({ view: s.view, accountId: s.accountId, folderId: s.folderId, projectId: s.projectId, category: s.category, settingsOpen: s.settingsOpen, settingsSection: s.settingsSection, expanded: s.expanded, recents: s.recents })),
  );
  const { run } = useThreadActions();
  /** Drop handler for a row that files dragged conversations. */
  const dropAs = (action: ThreadAction) => (ids: number[]) => {
    void run(action, ids);
    onNavigated?.();
  };
  const toast = useToast();
  /** Drop handler for a folder row. Core moves mail only within its account, so conversations from another are refused. */
  const dropInFolder = (f: Pick<MailFolder, "id" | "name" | "accountId">) => (ids: number[]) => {
    const accountOf = new Map(listStore.getState().raw.map((i) => [i.id, i.accountId]));
    if (ids.some((id) => accountOf.get(id) !== f.accountId)) {
      toast.show({ message: `Couldn't move to ${f.name}: conversations only move to folders in their own account.`, level: "error" });
      return;
    }
    void run({ type: "move", folderId: f.id, folderName: f.name }, ids);
    onNavigated?.();
  };
  /** Conversations dragged over More open it (from the icon rail, the whole sidebar), so Archive and folders stay drop targets. */
  const openForDrag = (e: DragEvent) => {
    if (!e.dataTransfer.types.includes(THREADS_MIME)) return;
    if (!moreOpen) toggle("more");
    if (rail) navStore.getState().toggleSidebar(true);
  };
  const counts = useMemo(() => sidebarCounts(sidebar), [sidebar]);
  const sync = useMemo(() => syncSummary(sidebar), [sidebar]);
  // A send-only account has no inbox or trash to open.
  const receiving = accounts.filter((a) => !a.sendOnly);
  const multi = receiving.length > 1;

  const go = (target: NavTarget, label?: string) => {
    navStore.getState().go(target, label);
    onNavigated?.();
  };
  const active = (t: { view: string; accountId?: string; folderId?: number; projectId?: number }) => !nav.settingsOpen && isActiveTarget(nav, t) && !nav.category;
  const openSettings = (section?: string) => {
    navStore.getState().openSettings(section);
    onNavigated?.();
  };
  const toggle = (key: string) => navStore.getState().toggleExpanded(key);
  const item = (view: NavTarget["view"], label: string, icon: ReactNode, count?: number, extra: Partial<React.ComponentProps<typeof NavItem>> = {}) => (
    <NavItem key={view} icon={icon} label={label} count={count} active={active({ view })} onClick={() => go({ view })} rail={rail} {...extra} />
  );

  const accountChildren = (view: NavTarget["view"], counted: boolean) =>
    receiving.map((a) => (
      <NavItem
        key={`${view}:${a.id}`}
        depth={1}
        icon={<AccountChip account={a} />}
        label={a.email}
        middleEllipsis
        count={counted ? counts.byAccount[a.id] : 0}
        active={active({ view, accountId: a.id })}
        onClick={() => go({ view, accountId: a.id }, view === "inbox" ? a.email : undefined)}
      />
    ));

  const showInboxChildren = multi && nav.expanded.inbox && !rail;
  const showTrashChildren = multi && nav.expanded.trash && !rail;
  const folders = sidebar?.accounts ?? [];
  // A view that lives under More keeps it open, so the current row is always visible.
  const moreOpen = nav.expanded.more || (!nav.settingsOpen && (MORE_VIEWS.has(nav.view) || (nav.view === "agent_activity" && counts.awaitingApproval === 0)));
  // Account inboxes already have rows under Inbox.
  const recents = nav.recents.filter((r) => r.view !== "inbox");
  const agentActivity = item("agent_activity", "Agent activity", <Activity {...ICON} />, counts.awaitingApproval, { tone: "warn", countNoun: "awaiting approval" });

  const navRef = useRef<HTMLElement>(null);
  useGlide(navRef, `.${styles.active}`);

  const invitations = useCalendar((c) => c.pending.length);

  return (
    <nav ref={navRef} className={clsx(styles.sidebar, rail && styles.rail)} aria-label="Mailboxes">
      <div className={clsx(styles.header, "drag", isMac() && !rail && styles.macInset)}>
        {rail ? null : (
          <>
            <span className={styles.brand}>
              <span aria-hidden="true"><FlintMark size={17} spark /></span>
              Penfold
            </span>
            <SyncButton sync={sync} />
            <IconButton label="Hide sidebar" shortcut="mod+\\" className="no-drag" onClick={() => navStore.getState().toggleSidebar(narrow)}>
              <PanelLeft {...ICON} />
            </IconButton>
          </>
        )}
      </div>

      <div className={styles.scroll}>
        {rail ? (
          <div className={styles.railTools}>
            <IconButton label="Show sidebar" shortcut="mod+\\" tooltipPlacement="right" onClick={() => navStore.getState().toggleSidebar(true)}>
              <PanelLeft {...ICON} />
            </IconButton>
            <SyncButton sync={sync} />
          </div>
        ) : null}
        <div className={styles.group}>
          {item("home", "Home", <Home {...ICON} />, undefined, { shortcut: "g h" })}
          <NavItem
            icon={<Inbox {...ICON} />}
            label="Inbox"
            count={counts.inbox}
            active={active({ view: "inbox" })}
            expandable={multi}
            expanded={nav.expanded.inbox}
            onToggle={() => toggle("inbox")}
            onClick={() => go({ view: "inbox" })}
            rail={rail}
            shortcut="g i"
            onDropThreads={dropAs({ type: "inbox" })}
          />
          <Reveal open={!!showInboxChildren} className={styles.group}>{accountChildren("inbox", true)}</Reveal>
          {item("calendar", "Calendar", <CalendarDays {...ICON} />, invitations, { shortcut: "g c", countNoun: "invitations to answer" })}
          {/* Lives under More until an agent is waiting on the user. */}
          {counts.awaitingApproval > 0 ? agentActivity : null}
          {item("pinned", "Pins", <Pin {...ICON} />, undefined, { shortcut: "g p" })}
          {item("snoozed", "Snoozed", <Clock {...ICON} />, counts.snoozed, { countNoun: "" })}
          {item("drafts", "Drafts", <FileText {...ICON} />, counts.drafts, { shortcut: "g d", countNoun: "" })}
          {item("sent", "Sent", <Send {...ICON} />, undefined, { shortcut: "g s" })}
          <NavItem
            icon={<Trash2 {...ICON} />}
            label="Trash"
            active={active({ view: "trash" })}
            expandable={multi}
            expanded={nav.expanded.trash}
            onToggle={() => toggle("trash")}
            onClick={() => go({ view: "trash" })}
            rail={rail}
            onDropThreads={dropAs({ type: "trash" })}
          />
          <Reveal open={!!showTrashChildren} className={styles.group}>{accountChildren("trash", false)}</Reveal>
        </div>

        {rail && sidebar?.projects.length ? <div className={styles.railRule} /> : null}
        <SidebarProjects
          projects={sidebar?.projects ?? []}
          rail={rail}
          isActive={active}
          go={go}
          onDropThreads={(p, ids) => void run({ type: "project", projectId: p.id, projectName: p.name }, ids)}
        />

        {/* After the projects, so opening it never pushes them out of sight. */}
        <div className={clsx(styles.group, styles.moreGroup)}>
          <div className={styles.group} onDragEnter={openForDrag}>
            <NavItem
              icon={<MoreHorizontal {...ICON} />}
              label="More"
              expandable={!rail}
              expanded={moreOpen}
              onToggle={() => toggle("more")}
              onClick={() => (rail ? navStore.getState().toggleSidebar(true) : toggle("more"))}
              rail={rail}
            />
          </div>
        </div>
        {rail ? null : (
          <Reveal open={moreOpen} className={clsx(styles.group, styles.more)}>
            {item("scheduled", "Scheduled", <CalendarClock {...ICON} />, counts.scheduled, { countNoun: "" })}
            {item("archive", "Archive", <Archive {...ICON} />, undefined, { onDropThreads: dropAs({ type: "archive" }) })}
            {item("spam", "Spam", <ShieldAlert {...ICON} />, counts.spam, { onDropThreads: dropAs({ type: "spam", spam: true }) })}
            {item("blocked", "Blocked", <Ban {...ICON} />)}
            {item("receipts", "Read receipts", <Eye {...ICON} />)}
            {counts.awaitingApproval > 0 ? null : agentActivity}
            {folders.map((a) => {
              const list = moreFolders(a.folders);
              if (list.length === 0) return null;
              const key = `folders:${a.account.id}`;
              const open = !!nav.expanded[key];
              // Closed, it still shows the folder being read.
              const shown = open ? list : list.filter((f) => active({ view: "folder", accountId: f.accountId, folderId: f.id }));
              return (
                <div key={a.account.id} className={styles.group} onDragEnter={(e) => { if (!open && e.dataTransfer.types.includes(THREADS_MIME)) toggle(key); }}>
                  <NavItem
                    icon={multi ? <AccountChip account={a.account} /> : <Folder {...ICON} />}
                    label={multi ? a.account.email : "Folders"}
                    middleEllipsis={multi}
                    expandable
                    expanded={open}
                    expandLabel={multi ? `folders in ${a.account.email}` : "folders"}
                    onToggle={() => toggle(key)}
                    onClick={() => toggle(key)}
                  />
                  <Reveal open={shown.length > 0} className={styles.group}>
                    {shown.map((f) => (
                      <NavItem
                        key={f.id}
                        depth={1}
                        icon={<Folder {...ICON} />}
                        label={f.name}
                        count={f.unread}
                        active={active({ view: "folder", accountId: f.accountId, folderId: f.id })}
                        onClick={() => go({ view: "folder", accountId: f.accountId, folderId: f.id }, f.name)}
                        onDropThreads={dropInFolder(f)}
                      />
                    ))}
                  </Reveal>
                </div>
              );
            })}
          </Reveal>
        )}

        {!rail && recents.length ? (
          <Section
            title="Recents"
            action={<button type="button" className={clsx("t-data", styles.clear)} onClick={() => navStore.getState().clearRecents()}>Clear</button>}
          >
            {recents.map((r) => (
              <NavItem
                key={r.id}
                icon={<Folder {...ICON} />}
                label={r.label}
                active={active({ view: r.view, accountId: r.accountId, folderId: r.folderId })}
                onClick={() => go({ view: r.view, accountId: r.accountId, folderId: r.folderId })}
              />
            ))}
          </Section>
        ) : null}
      </div>

      <div className={styles.footer}>
        <NavItem icon={<Sparkles {...ICON} />} label="Ask Penfold" onClick={() => { openAsk(); onNavigated?.(); }} rail={rail} />
        <NavItem icon={<Settings {...ICON} />} label="Settings" active={nav.settingsOpen} onClick={() => openSettings()} rail={rail} shortcut="mod+," />
      </div>
    </nav>
  );
}
