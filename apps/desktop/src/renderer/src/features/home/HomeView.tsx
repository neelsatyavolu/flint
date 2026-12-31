import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Eye, Paperclip, Search, SquarePen } from "lucide-react";
import clsx from "clsx";
import type { FlintApi, HomeData, ThreadListItem, TrackedMessage } from "@flint/core";
import { useFlintQuery } from "../../lib/hooks";
import { formatListTime, formatParticipants } from "../../lib/format";
import { Avatar, Button, IconButton, Skeleton } from "../../ui";
import { PaneHeader } from "../../shell/PaneHeader";
import { useApp } from "../../state/AppContext";
import { navStore } from "../../state/nav";
import { compose } from "../mail/mailCommands";
import { rowAvatar } from "../mail/rowText";
import { receiptMarker } from "../../state/receiptText";
import { useBrief } from "./brief";
import { greeting } from "./greeting";
import { CatchMeUp } from "./CatchMeUp";
import { HomeBlock, homeOpened } from "./HomeBlock";
import { NeedsReplyList, useNeedsReply } from "./NeedsReply";
import { bumpSceneOffset, parseSceneOffset, pickScene, readSceneMode, readSceneOffsetRaw, writeSceneMode, type SceneMode } from "./scene";
import { SCENES } from "./scenes";
import { useNow } from "./useNow";
import { Backdrop, useSceneLayers } from "./widgets/Backdrop";
import { Hero, SceneMenu } from "./widgets/Hero";
import { Nothing } from "./widgets/Nothing";
import { RecentDrafts, useDrafts } from "./widgets/RecentDrafts";
import { Today } from "./widgets/Today";
import { showInCalendar } from "../calendar/calendarStore";
import { at, dayOf, timeText } from "../calendar/dates";
import { eventRows, todayRows } from "./widgets/todayRows";
import { WaitingForOk } from "./widgets/WaitingForOk";
import styles from "./HomeView.module.css";

function ThreadLine({ item, now }: { item: ThreadListItem; now: number }) {
  const lead = rowAvatar(item);
  const marker = item.receipt ? receiptMarker(item.receipt) : null;
  const unread = item.unreadCount > 0;
  return (
    <li>
      <button type="button" className={styles.row} onClick={() => navStore.getState().openThread(item.id, { fromOutside: true })}>
        <Avatar address={lead.address} name={lead.name} size={32} />
        <span className={clsx(styles.who, unread && styles.unread)}>{formatParticipants(item.participants)}</span>
        {unread ? <span className="sr-only">unread</span> : null}
        <span className={styles.subject}>{item.subject || "(no subject)"}</span>
        {item.hasAttachments ? <Paperclip size={13} strokeWidth={1.5} color="var(--fg-3)" role="img" aria-label="Has attachments" /> : null}
        {marker ? <span className={clsx("t-data", styles.marker, marker.tone === "ok" && styles.ok)}><Eye size={12} strokeWidth={1.5} />{marker.text}</span> : null}
        <span className={clsx("t-data", styles.time)}>{formatListTime(item.lastDate, now)}</span>
      </button>
    </li>
  );
}

function ReceiptLine({ item, now }: { item: TrackedMessage; now: number }) {
  const marker = receiptMarker(item.summary);
  const first = item.recipients[0];
  return (
    <li>
      <button
        type="button"
        className={styles.row}
        onClick={() => (item.threadId !== null ? navStore.getState().openThread(item.threadId, { fromOutside: true }) : navStore.getState().go({ view: "receipts" }))}
      >
        <Avatar address={first?.email ?? ""} name={first?.name} size={32} />
        <span className={styles.who}>{formatParticipants(item.recipients.map((r) => ({ name: r.name, address: r.email })))}</span>
        <span className={styles.subject}>{item.subject}</span>
        <span className={clsx("t-data", styles.marker, marker.tone === "ok" && styles.ok)}><Eye size={12} strokeWidth={1.5} />{marker.text} opened</span>
        <span className={clsx("t-data", styles.time)}>{formatListTime(item.sentAt, now)}</span>
      </button>
    </li>
  );
}

function Block({ title, children, empty }: { title: string; children: ReactNode; empty?: boolean }) {
  if (empty) return null;
  return <HomeBlock title={title}>{children}</HomeBlock>;
}

/** Photo or Plain (`usual` until one was chosen), and today's "Next photo" shift. Per device; works without storage for the session. */
function useSceneChoice(now: number, usual: SceneMode) {
  const [chosen, setChosen] = useState<SceneMode | null>(readSceneMode);
  const mode = chosen ?? usual;
  const [offsetRaw, setOffsetRaw] = useState(readSceneOffsetRaw);
  const scene = mode === "photo" ? pickScene(now, SCENES, parseSceneOffset(offsetRaw, now)) : null;
  const setMode = (next: SceneMode) => {
    writeSceneMode(next);
    setChosen(next);
  };
  const next = () => setOffsetRaw((raw) => bumpSceneOffset(raw, Date.now()));
  return { mode, scene, setMode, next };
}

/** Every snoozed thread: the list is ordered by last message, so one due back today can sit past the first page. */
async function listSnoozed(api: FlintApi): Promise<ThreadListItem[]> {
  let items: ThreadListItem[] = [];
  let cursor: string | undefined;
  do {
    const page = await api.listThreads({ view: "snoozed", limit: 200, cursor });
    items = [...items, ...page.items];
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return items;
}

function openSearch(): void {
  // Search lives in the mail list, so it opens over the inbox.
  navStore.getState().go({ view: "inbox" });
  navStore.getState().openSearch();
}

/** "Rodney and Tomas are waiting on you." Null when nobody is. */
export function waitingLine(names: readonly string[]): string | null {
  const people = [...new Set(names.map((n) => n.trim().split(/\s+/)[0] ?? "").filter(Boolean))];
  if (!people.length) return null;
  if (people.length === 1) return `${people[0]} is waiting on you.`;
  if (people.length === 2) return `${people[0]} and ${people[1]} are waiting on you.`;
  return `${people[0]}, ${people[1]} and ${people.length - 2} more are waiting on you.`;
}

/** Still loading for the first time: its block may be about to appear. */
const pending = (q: { data: unknown; error: Error | undefined }) => q.data === undefined && !q.error;

let lastHome: HomeData | undefined;

/** True once `on` has lasted long enough to be worth a loading page. */
function useSlow(on: boolean): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!on) return setSlow(false);
    const t = setTimeout(() => setSlow(true), 140);
    return () => clearTimeout(t);
  }, [on]);
  return on && slow;
}

export function HomeView() {
  useState(homeOpened);
  const now = useNow(60_000);
  const { sidebar } = useApp();
  const home = useFlintQuery((api) => api.getHome(), [], { refetchOn: ["receipt"] });
  const { loading, error, refetch } = home;
  // What Home showed last time stands in while it is read again, so coming back never flashes a loading page.
  if (home.data) lastHome = home.data;
  const data = home.data ?? (error ? undefined : lastHome);
  const slow = useSlow(loading && !data);
  const scheduledQ = useFlintQuery((api) => api.listScheduled(), [], { refetchOn: ["send"] });
  const scheduled = scheduledQ.data ?? [];
  const snoozedQ = useFlintQuery(listSnoozed, []);
  const snoozed = snoozedQ.data ?? [];
  const today = dayOf(now);
  const eventsQ = useFlintQuery((api) => api.listEvents({ from: at(today), to: at(today, 1440) }), [today], { refetchOn: ["calendar"], mail: false });
  const events = eventsQ.data?.events ?? [];
  const needsReply = useNeedsReply();
  const brief = useBrief();
  const drafts = useDrafts();
  const firstSync = sidebar?.accounts.some((a) => a.sync.state === "syncing" && !a.sync.lastSyncAt) ?? false;
  const waiting = scheduled.some((s) => s.status === "awaiting_approval");
  const settled = !pending(home) && !pending(needsReply) && !pending(drafts) && !pending(scheduledQ) && !pending(snoozedQ) && !pending(eventsQ);
  const clear = Boolean(data) && settled && !firstSync && !waiting && !data?.unreadPeople.length && !needsReply.data?.length
    && !todayRows(snoozed, scheduled, now).length && !brief?.digest.groups.some((g) => g.items.length);
  const rest = Boolean(data?.pinned.length || data?.awaitingReply.length || data?.recentReceipts.length || drafts.data?.length);
  const [restOpen, setRestOpen] = useState(false);
  const nothing = clear && !(rest && restOpen);
  const choice = useSceneChoice(now, nothing ? "photo" : "plain");
  const { layers, shown, onLoad } = useSceneLayers(choice.scene);
  // Each conversation shows once: in the brief, else as waiting on a reply, else as unread.
  const cited = brief?.cited ?? new Set<number>();
  const replies = (needsReply.data ?? []).filter((r) => !cited.has(r.threadId));
  const waitingIds = new Set(replies.map((r) => r.threadId));
  const unread = (data?.unreadPeople ?? []).filter((i) => !waitingIds.has(i.id) && !cited.has(i.id));
  const [soon] = nothing ? eventRows(events, now).filter((e) => !e.allDay) : [];
  const next = soon ? { text: `${soon.at <= now ? "Now" : `Next, ${timeText(soon.at)}`}: ${soon.subject}`, onOpen: () => showInCalendar(today, soon.eventId) } : null;
  const lead = brief?.lead ?? waitingLine((needsReply.data ?? []).map((r) => r.from.name || r.from.address));
  const sceneStyle = shown ? ({ "--photo-scrim": shown.scrim } as CSSProperties) : undefined;

  return (
    <div className={clsx(styles.home, choice.scene && styles.photoOn, shown && styles.scenic)} style={sceneStyle} data-ink={shown?.ink} data-foot-ink={shown?.footInk}>
      <Backdrop layers={layers} onLoad={onLoad} ready={shown !== null} />
      <PaneHeader className={styles.header}>
        <SceneMenu mode={choice.mode} onMode={choice.setMode} onNext={choice.next} />
        <IconButton label="Search" shortcut="/" className={styles.sceneButton} onClick={openSearch}><Search size={17} strokeWidth={1.6} /></IconButton>
        <Button variant="primary" size="sm" icon={<SquarePen size={15} strokeWidth={1.6} />} onClick={compose} data-compose-origin="">Compose</Button>
      </PaneHeader>
      {nothing && data ? (
        <Nothing greeting={greeting(now, data.greetingName)} now={now} next={next} scene={shown} onRest={rest ? () => setRestOpen(true) : null} />
      ) : (
      <div className={styles.scroll}>
        <Hero title={greeting(now, data?.greetingName ?? "")} now={now} lead={lead} scene={shown} />
        <div className={styles.sheet}>
          {slow ? (
            <div className={styles.skeletons}><Skeleton width="30%" /><Skeleton width="90%" height={24} /><Skeleton width="85%" height={24} /><Skeleton width="88%" height={24} /></div>
          ) : null}

          {error && !data ? (
            <div className={styles.failed}>
              <h2 className={clsx("t-headline-sm", styles.failedTitle)}>Couldn't load Home</h2>
              <p className={clsx("t-body", styles.failedBody)}>Penfold couldn't read your mail just now.</p>
              <Button size="sm" variant="ghost" onClick={refetch}>Try again</Button>
            </div>
          ) : null}

          {data ? (
            <>
              <WaitingForOk scheduled={scheduled} onStale={scheduledQ.refetch} />
              <CatchMeUp />
              <Today events={events} snoozed={snoozed} scheduled={scheduled} now={now} />
              <NeedsReplyList rows={replies} now={now} />
              <Block title="Unread from people" empty={!unread.length}>
                {unread.map((i) => <ThreadLine key={i.id} item={i} now={now} />)}
              </Block>
              <Block title="Pinned" empty={!data.pinned.length}>
                {data.pinned.map((i) => <ThreadLine key={i.id} item={i} now={now} />)}
              </Block>
              <Block title="Awaiting reply" empty={!data.awaitingReply.length}>
                {data.awaitingReply.map((i) => <ThreadLine key={i.id} item={i} now={now} />)}
              </Block>
              <Block title="Read receipts" empty={!data.recentReceipts.length}>
                {data.recentReceipts.map((r) => <ReceiptLine key={r.trackedId} item={r} now={now} />)}
              </Block>
              <RecentDrafts all={drafts.data ?? []} now={now} />
              {firstSync && !unread.length ? <p className={clsx("t-headline-sm", styles.quiet)} role="status">Getting your mail…</p> : null}
            </>
          ) : null}
        </div>
      </div>
      )}
    </div>
  );
}
