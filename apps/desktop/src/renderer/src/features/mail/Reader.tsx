import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Pin, BellOff, ChevronDown as CaretDown, Forward, Package, ReplyAll } from "lucide-react";
import clsx from "clsx";
import type { Address, FlintApi, MessageView, ThreadDetail, ThreadId } from "@flint/core";
import type { PorchlightPackage } from "@flint/core/types";
import { openExternal } from "../../lib/host";
import { flint } from "../../lib/api";
import { formatPresetTime } from "../../lib/time";
import { Avatar, Badge, Button, Dialog, IconButton, Menu, Skeleton, useToast } from "../../ui";
import { displayName } from "../../lib/format";
import { useAppCore } from "../../state/AppContext";
import { replyTarget } from "../../state/compose";
import { quickRepliesEligible, quickRepliesKey } from "../../state/quickRepliesGate";
import { listStore } from "../../state/listStore";
import { useNav } from "../../state/nav";
import { useThreadActions } from "../../state/useActions";
import { useInlineReply } from "../../state/inlineReply";
import type { InlineReplyCloseResult } from "../compose/inlineReplyTypes";
import { scheduleMarkRead } from "../../state/readOnOpen";
import { CATEGORY_TITLES } from "../../state/viewMeta";
const loadReplyDock = () => import("../compose/InlineReplyDock");
const InlineReplyDock = lazy(() => loadReplyDock().then((m) => ({ default: m.InlineReplyDock })));
import { QuickReplies } from "../ai/QuickReplies";
import { useSubjectTranslation, useTranslatedTexts } from "../ai/translation";
import { ThreadSummary } from "../ai/ThreadSummary";
import { DraftCard, ServerDraftCard } from "./DraftCard";
import { OutgoingCard } from "./OutgoingCard";
import { useOutgoing } from "./useOutgoing";
import { FrameGateContext, type FrameGate } from "./frameGate";
import { hasSingleRecipient, MessageItem } from "./MessageItem";
import { ReaderToolbar, OUT_OF_INBOX } from "./ReaderToolbar";
import { categoryMenuItems } from "./rowMenu";
import { initialExpanded, wordCount } from "./quotedText";
import { onUserScroll, scrollTargetTop } from "./scrollTarget";
import { prefetchThread, useThread } from "./useThread";
import { unsubscribeExplanation, unsubscribedMessage } from "./blockSender";
import { THREAD_MOVE_EVENT, type ThreadMove } from "./threadMoves";
import { PRINT_EVENT, printThread } from "./printThread";
import { EASE_LEAVE, EASE_OUT, canAnimate, cascade } from "../../lib/motion";
import { useReaderMotion } from "./useReaderMotion";
import styles from "./Reader.module.css";


/** The subject, translated with the newest message that is. */
function ThreadSubject({ thread }: { thread: ThreadDetail }) {
  const translation = useSubjectTranslation(thread);
  const [translated] = useTranslatedTexts([thread.subject], translation);
  return translated ? <span key="translated" className={styles.translatedSubject}>{translated}</span> : thread.subject || "(no subject)";
}

export function ThreadHeader({ thread, staged = false }: { thread: ThreadDetail; staged?: boolean }) {
  const { accounts } = useAppCore();
  const view = useNav((s) => s.view);
  const { run } = useThreadActions();
  const [confirmUnsub, setConfirmUnsub] = useState(false);
  const account = accounts.find((a) => a.id === thread.accountId);
  const unsub = thread.messages.findLast((m) => m.unsubscribe);
  const packages = usePorchlightPackages(thread.id, thread.messages.length, staged);
  const chips = [
    thread.pinned ? <Badge key="pin"><Pin size={10} strokeWidth={1.5} />Pinned</Badge> : null,
    thread.muted ? <Badge key="mute"><BellOff size={10} strokeWidth={1.5} />Muted</Badge> : null,
    thread.snoozedUntil && thread.snoozedUntil > Date.now() ? <Badge key="snz">Snoozed until {formatPresetTime(thread.snoozedUntil)}</Badge> : null,
    thread.category !== "people" ? (
      OUT_OF_INBOX.has(view) ? (
        <Badge key="cat">{CATEGORY_TITLES[thread.category]}</Badge>
      ) : (
        <Menu
          key="cat"
          items={categoryMenuItems(thread.category, (action) => void run(action, [thread.id]))}
          placement="bottom-start"
          trigger={
            <button type="button" className={styles.categoryChip} aria-label={`Category: ${CATEGORY_TITLES[thread.category]}. Change category`}>
              {CATEGORY_TITLES[thread.category]}
              <CaretDown size={10} strokeWidth={1.5} aria-hidden />
            </button>
          }
        />
      )
    ) : null,
    account && accounts.length > 1 ? (
      <Badge key="acct" className={styles.acctBadge}>
        <span className={styles.acctDot} style={{ background: account.color ?? "var(--fg-3)" }} aria-hidden />
        <span className={styles.acctText} title={account.email}>{account.email}</span>
      </Badge>
    ) : null,
    ...packages.map((p) => (
      <button key={`pl-${p.packageId}`} type="button" className={styles.categoryChip} title={`${p.carrier ? `${p.carrier} ` : ""}${p.trackingNumber}`}
        aria-label={`Tracking in Porchlight: ${p.trackingNumber}. Open in Porchlight`} onClick={() => openExternal(p.url)}>
        <Package size={10} strokeWidth={1.5} aria-hidden />Tracking in Porchlight
      </button>
    )),
  ].filter(Boolean);

  return (
    <div className={styles.threadHead}>
      <h1 className={clsx("t-subject selectable", styles.subject)} tabIndex={-1} data-thread-subject><ThreadSubject thread={thread} /></h1>
      {chips.length || unsub ? (
        <div className={styles.chips}>
          {chips}
          {unsub ? <button type="button" className={styles.categoryChip} onClick={() => setConfirmUnsub(true)}>Unsubscribe</button> : null}
        </div>
      ) : null}
      {unsub ? <UnsubscribeDialog message={unsub} open={confirmUnsub} onClose={() => setConfirmUnsub(false)} /> : null}
    </div>
  );
}

let porchlightPaired: boolean | null = null;
let porchlightProbe: Promise<boolean> | null = null;
let porchlightSubscribed = false;
const porchlightWatchers = new Set<() => void>();

function ensurePorchlightWatch(): Promise<boolean> {
  if (typeof flint.porchlightStatus !== "function") return Promise.resolve(true);
  if (!porchlightSubscribed) {
    porchlightSubscribed = true;
    try {
      flint.subscribe((e) => {
        if (e.type !== "porchlight") return;
        const next = Boolean(e.status.connection);
        if (porchlightPaired !== next) {
          porchlightPaired = next;
          for (const w of [...porchlightWatchers]) w();
        }
      });
    } catch {
      /* ignore stripped test mocks */
    }
  }
  if (porchlightPaired !== null) return Promise.resolve(porchlightPaired);
  porchlightProbe ??= flint.porchlightStatus()
    .then((s) => (porchlightPaired = Boolean(s.connection)))
    .catch(() => (porchlightPaired = false))
    .finally(() => { porchlightProbe = null; });
  return porchlightProbe;
}

/** Packages from this thread that Penfold sent to Porchlight. Rechecked when a message arrives; skipped when not paired or staged. */
function usePorchlightPackages(threadId: ThreadId, messageCount: number, staged = false): PorchlightPackage[] {
  const [packages, setPackages] = useState<{ threadId: ThreadId; list: PorchlightPackage[] }>({ threadId, list: [] });
  const [pairRev, setPairRev] = useState(0);
  useEffect(() => {
    const bump = () => setPairRev((n) => n + 1);
    porchlightWatchers.add(bump);
    return () => { porchlightWatchers.delete(bump); };
  }, []);
  useEffect(() => {
    if (staged) return;
    let live = true;
    void ensurePorchlightWatch().then((paired) => {
      if (!live) return;
      if (!paired) {
        setPackages((cur) => (cur.threadId === threadId && cur.list.length === 0 ? cur : { threadId, list: [] }));
        return;
      }
      flint.listPorchlightPackages({ threadId, limit: 5 })
        .then((list) => { if (live) setPackages({ threadId, list }); })
        .catch(() => { if (live) setPackages({ threadId, list: [] }); });
    });
    return () => { live = false; };
  }, [threadId, messageCount, staged, pairRev]);
  return packages.threadId === threadId ? packages.list : [];
}

/** Every Inbox conversation from `address`, read 200 at a time. */
export async function inboxThreadIdsFrom(address: string, api: Pick<FlintApi, "listThreads"> = flint): Promise<ThreadId[]> {
  let ids: ThreadId[] = [];
  let cursor: string | undefined;
  do {
    const page = await api.listThreads({ view: "search", search: `from:${address} in:inbox`, limit: 200, ...(cursor ? { cursor } : {}) });
    ids = [...ids, ...page.items.map((t) => t.id)];
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return ids;
}

/** Says how Penfold will unsubscribe before it does, then offers to archive what that sender already sent. */
function UnsubscribeDialog({ message, open, onClose }: { message: MessageView; open: boolean; onClose: () => void }) {
  const toast = useToast();
  const { run } = useThreadActions();
  const sender = message.from[0];
  const name = sender ? displayName(sender) : "this sender";

  const archiveTheirs = async (address: string) => {
    try {
      const ids = await inboxThreadIdsFrom(address);
      if (ids.length) await run({ type: "archive" }, ids);
      else toast.show({ message: `No mail from ${name} is left in your Inbox` });
    } catch {
      toast.show({ message: `Couldn't archive mail from ${name}. Try again.`, level: "error" });
    }
  };

  const confirm = async () => {
    onClose();
    try {
      const { method } = await flint.unsubscribe(message.id);
      toast.show({
        message: unsubscribedMessage(method),
        action: sender?.address ? { label: "Also archive these", onClick: () => void archiveTheirs(sender.address) } : undefined,
      });
    } catch {
      toast.show({ message: "Couldn't unsubscribe. Try again.", level: "error" });
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Unsubscribe from ${name}?`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={() => void confirm()}>Unsubscribe</Button>
        </>
      }
    >
      <p className="t-body">{message.unsubscribe ? unsubscribeExplanation(message.unsubscribe) : null}</p>
    </Dialog>
  );
}

/** The current time, refreshed once a minute: enough for "3:49 PM" and "Tue" labels, and stable between renders. */
function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/** Longest the reader waits for mail frames to report their height before showing the thread anyway. */
const REVEAL_TIMEOUT_MS = 700;
/** How long the newest message stays pinned while content above it settles. Long enough for a model to write the summary. */
const PIN_NEWEST_MS = 15_000;
const NOOP = () => undefined;
/** Space left above a message brought to the top with N or P. */
const MESSAGE_GAP = 12;

/** Fewer read messages than this stay as rows: folding two saves nothing. */
const FOLD_FROM = 3;

/** How many messages at the top of a thread fold into one line: the run of read, collapsed ones, never past `endId`. */
export function foldedCount(messages: readonly MessageView[], expanded: ReadonlySet<number>, endId?: number): number {
  const at = messages.findIndex((m) => m.id === endId || expanded.has(m.id) || !m.seen);
  return at >= FOLD_FROM ? at : 0;
}

/** Who Reply writes to: Reply-To before From, and the people a sent message went to. Core's replyDraft uses the same rule. */
export function replyRecipients(m: MessageView, selfAddresses: readonly string[]): Address[] {
  const selves = new Set(selfAddresses.map((s) => s.toLowerCase()));
  const people = m.isFromMe ? m.to : m.replyTo.length ? m.replyTo : m.from;
  const others = [...new Map(people.map((a) => [a.address.toLowerCase(), a])).values()].filter((a) => !selves.has(a.address.toLowerCase()));
  return others.length ? others : m.to.slice(0, 1);
}

/** "Reply to Alice", "Reply to Alice and 2 more", or plain "Reply" when nobody is named. */
function replyLabel([first, ...rest]: Address[]): string {
  if (!first) return "Reply";
  return `Reply to ${displayName(first)}${rest.length ? ` and ${rest.length} more` : ""}`;
}

function EarlierMessages({ messages, onShow }: { messages: readonly MessageView[]; onShow: () => void }) {
  const faces = [...new Map(messages.map((m) => [m.from[0]?.address.toLowerCase() ?? "", m])).values()].slice(-3);
  return (
    <button type="button" className={styles.earlier} onClick={onShow}>
      <span className={styles.faces} aria-hidden>
        {faces.map((m) => <Avatar key={m.id} address={m.from[0]?.address ?? ""} name={m.from[0]?.name} size={24} {...(m.isFromMe ? { accountId: m.accountId } : {})} />)}
      </span>
      Show {messages.length} earlier messages
    </button>
  );
}

export function ReplyBar({ message, selfAddresses }: { message: MessageView; selfAddresses: string[] }) {
  const open = (mode: "reply" | "replyAll" | "forward") => useInlineReply.getState().open({ threadId: message.threadId, messageId: message.id, mode });
  return (
    <div className={styles.replyBar} role="group" aria-label="Reply">
      <button type="button" className={styles.replyMain} data-reply="" onClick={() => open("reply")}>{replyLabel(replyRecipients(message, selfAddresses))}</button>
      {hasSingleRecipient(message, selfAddresses) ? null : <IconButton label="Reply all" shortcut="a" onClick={() => open("replyAll")}><ReplyAll size={17} strokeWidth={1.6} /></IconButton>}
      <IconButton label="Forward" shortcut="f" onClick={() => open("forward")}><Forward size={17} strokeWidth={1.6} /></IconButton>
    </div>
  );
}

type BodyProps = {
  thread: ThreadDetail;
  refetch: () => void;
  /** Laid out but invisible and not scrolling, while the thread before it stays on screen. */
  staged: boolean;
  /** Still the previous thread while the open one loads: dimmed after a moment and not clickable. */
  stale?: boolean;
  /** Called once, when every mail frame has its height. The reader then swaps this thread in. */
  onReady: (id: number) => void;
};

function ThreadBody({ thread, refetch, staged, stale, onReady }: BodyProps) {
  const { selfAddresses } = useAppCore();
  const { run } = useThreadActions();
  const [expanded, setExpanded] = useState(() => initialExpanded(thread.messages));
  // The fold's end is fixed for the visit, so collapsing a message by hand never folds it away. What is above it is
  // counted afresh, so mail that turns unread or arrives late there comes out of the fold.
  const [foldEnd, setFoldEnd] = useState<number | null>(() => thread.messages[foldedCount(thread.messages, expanded)]?.id ?? null);
  const folded = foldEnd === null ? 0 : foldedCount(thread.messages, expanded, foldEnd);
  const stageRef = useRef<HTMLDivElement>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const footRef = useRef<HTMLDivElement>(null);
  const userScrolled = useRef(false);
  /** Where showNewest last put the reader, so a scroll from anywhere else counts as the user's. */
  const placedAt = useRef<number | null>(null);
  const [draftRev, setDraftRev] = useState(0);
  const now = useMinuteClock();
  const target = replyTarget(thread.messages);
  const words = useMemo(() => thread.messages.reduce((n, m) => n + wordCount(m), 0), [thread.messages]);
  const request = useInlineReply((s) => s.request);
  const dockOpen = request !== null && request.threadId === thread.id;

  // Hold the reveal until the frames in the first paint know their height.
  const pending = useRef(0);
  const announced = useRef(false);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const announce = useCallback(() => {
    if (announced.current) return;
    announced.current = true;
    onReadyRef.current(thread.id);
  }, [thread.id]);
  const gate = useMemo<FrameGate>(
    () => ({
      begin: () => {
        if (announced.current) return NOOP;
        pending.current += 1;
        let done = false;
        return () => {
          if (done) return;
          done = true;
          pending.current -= 1;
          if (pending.current <= 0) announce();
        };
      },
    }),
    [announce],
  );
  useLayoutEffect(() => {
    if (pending.current <= 0) announce();
    const timer = setTimeout(announce, REVEAL_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [announce]);

  /**
   * How far below the newest card the quick replies end, measured when the card is placed. Replies that load later and
   * wrap to a second row then stay below the fold instead of pulling the message up while it is being read.
   */
  const footReach = useRef<number | null>(null);

  /** Puts the newest card fully in view, with the Ask clearance below it. `remeasure` takes the quick replies' space afresh. */
  const showNewest = useCallback((remeasure = false) => {
    const list = messagesRef.current;
    const scroller = list?.closest("[data-reader-scroll]");
    const cards = list?.children;
    const last = cards?.[cards.length - 1];
    if (!(scroller instanceof HTMLElement) || !(last instanceof HTMLElement)) return;
    const box = last.getBoundingClientRect();
    // Quick replies sit under the newest message; keep them in view too.
    if (remeasure || footReach.current === null) {
      const foot = footRef.current?.getBoundingClientRect();
      footReach.current = foot ? Math.max(0, foot.bottom - box.bottom) : 0;
    }
    const end = box.bottom + footReach.current;
    const top = box.top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    const clearance = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--bottom-clearance")) || 16;
    scroller.scrollTop = scrollTargetTop({ cardTop: top, cardHeight: end - box.top, viewport: scroller.clientHeight, clearance });
    placedAt.current = scroller.scrollTop;
  }, []);

  // Open on the newest message. Content above it (the summary) and the frames inside the cards grow after first
  // paint; a ResizeObserver re-applies the position before the next paint, so the view never visibly hops. Any scroll,
  // key or click hands the view back to the user, so expanding an older message never snaps back to the newest.
  useLayoutEffect(() => {
    if (staged) return;
    const stage = stageRef.current;
    const scroller = stage?.closest("[data-reader-scroll]");
    if (!stage || !(scroller instanceof HTMLElement)) return;
    userScrolled.current = false;
    showNewest(true);
    const stop = () => {
      userScrolled.current = true;
    };
    scroller.addEventListener("wheel", stop, { passive: true });
    scroller.addEventListener("touchmove", stop, { passive: true });
    scroller.addEventListener("keydown", stop);
    scroller.addEventListener("pointerdown", stop);
    // A trackpad scroll over a mail frame sends its wheel events to the frame, not here; the scroll itself still shows.
    const stopOnScroll = onUserScroll(scroller, () => placedAt.current, stop);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => !userScrolled.current && showNewest());
    ro?.observe(stage);
    const timer = setTimeout(() => ro?.disconnect(), PIN_NEWEST_MS);
    return () => {
      clearTimeout(timer);
      ro?.disconnect();
      stopOnScroll();
      scroller.removeEventListener("wheel", stop);
      scroller.removeEventListener("touchmove", stop);
      scroller.removeEventListener("keydown", stop);
      scroller.removeEventListener("pointerdown", stop);
    };
  }, [staged, showNewest]);

  // The reply is part of the thread, at its end. Opening it brings the whole dock to the bottom of the reader, and it
  // stays in view as the editor grows.
  useLayoutEffect(() => {
    if (!dockOpen || staged) return;
    const mount = dockRef.current;
    const scroller = mount?.closest("[data-reader-scroll]");
    if (!mount || !(scroller instanceof HTMLElement)) return;
    // The reply takes over the bottom of the reader; stop pulling the view back to the newest message.
    userScrolled.current = true;
    mount.focus({ preventScroll: true });
    const bottomAlign = () => {
      scroller.scrollTop += mount.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom;
    };
    const keepVisible = () => {
      const over = mount.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom;
      if (over > 0) scroller.scrollTop += over;
    };
    bottomAlign();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(keepVisible);
    ro?.observe(mount);
    return () => ro?.disconnect();
  }, [dockOpen, request?.nonce, staged]);

  // Unfolding the older messages, or opening one, shows where they came from.
  const lastFold = useRef(folded);
  useLayoutEffect(() => {
    const opened = lastFold.current - folded;
    lastFold.current = folded;
    if (opened > 0) cascade([...(messagesRef.current?.children ?? [])].slice(0, opened).reverse(), { y: 14, step: 24, max: 8 });
  }, [folded]);
  const toggled = useRef<number | null>(null);
  useLayoutEffect(() => {
    const at = toggled.current === null ? -1 : thread.messages.slice(folded).findIndex((m) => m.id === toggled.current);
    toggled.current = null;
    const card = messagesRef.current?.children[at + (folded > 0 ? 1 : 0)];
    if (at >= 0 && card && canAnimate()) card.animate([{ opacity: 0.2, clipPath: "inset(0 0 70% 0)" }, { opacity: 1, clipPath: "inset(0 0 0 0)" }], { duration: 320, easing: EASE_OUT });
    // Only the message that was just opened or closed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded]);

  const toggle = useCallback((id: number) => {
    toggled.current = id;
    setExpanded((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // N and P step through the messages, ; and : open and close them all.
  const steppedTo = useRef<number | null>(null);
  const onMove = useRef<(move: ThreadMove) => void>(NOOP);
  onMove.current = (move) => {
    const ids = thread.messages.map((m) => m.id);
    if (move === "expand" || move === "collapse") {
      if (move === "expand") setFoldEnd(null);
      setExpanded(new Set(move === "expand" ? ids : ids.slice(-1)));
      return;
    }
    const cards = [...(messagesRef.current?.children ?? [])].slice(folded > 0 ? 1 : 0);
    const scroller = messagesRef.current?.closest("[data-reader-scroll]");
    if (!(scroller instanceof HTMLElement) || cards.length === 0) return;
    const shown = ids.slice(folded);
    const edge = scroller.getBoundingClientRect().top + MESSAGE_GAP;
    // From the message stepped to last while it is still in view, else from the one at the top.
    const last = steppedTo.current === null ? -1 : shown.indexOf(steppedTo.current);
    const box = cards[last]?.getBoundingClientRect();
    const inView = box && box.top >= edge - MESSAGE_GAP - 1 && box.top < scroller.getBoundingClientRect().bottom;
    const from = inView ? last : cards.findLastIndex((c) => c.getBoundingClientRect().top <= edge + 1);
    const at = Math.max(0, Math.min(cards.length - 1, from + (move === "next" ? 1 : -1)));
    const id = shown[at]!;
    steppedTo.current = id;
    userScrolled.current = true;
    if (!expanded.has(id)) toggle(id);
    scroller.scrollTo({ top: scroller.scrollTop + cards[at]!.getBoundingClientRect().top - edge, behavior: canAnimate() ? "smooth" : "auto" });
  };
  useEffect(() => {
    if (staged) return;
    const hear = (e: Event) => onMove.current((e as CustomEvent<ThreadMove>).detail);
    window.addEventListener(THREAD_MOVE_EVENT, hear);
    return () => window.removeEventListener(THREAD_MOVE_EVENT, hear);
  }, [staged]);

  const closeDock = useCallback(
    (result: InlineReplyCloseResult) => {
      useInlineReply.getState().close();
      setDraftRev((n) => n + 1);
      refetch();
      if (result.archive) void run({ type: "archive" }, [thread.id]);
      if (result.reason === "sent" || result.reason === "closed") requestAnimationFrame(() => showNewest(true));
      // The editor had focus; leave it on the way to answer again, not on nothing.
      requestAnimationFrame(() => { if (document.activeElement === document.body) stageRef.current?.querySelector<HTMLElement>("[data-reply]")?.focus({ preventScroll: true }); });
    },
    [refetch, showNewest, run, thread.id],
  );

  const openingDraft = dockOpen ? request.draftId : undefined;
  const liveDraftId = useInlineReply((s) => s.liveDraftId);
  const drafts = thread.draftIds.filter((id) => id !== openingDraft && id !== liveDraftId);
  const outgoing = useOutgoing(thread);
  const quickReply = (seedText: string) => target && useInlineReply.getState().open({ threadId: thread.id, messageId: target.id, mode: "reply", seedText });

  return (
    <FrameGateContext.Provider value={gate}>
      <div ref={stageRef} className={clsx(styles.stage, staged && styles.staged, stale && styles.stale)} aria-hidden={staged || undefined} inert={staged || stale || undefined}>
        <ThreadHeader thread={thread} staged={staged} />
        <div className={styles.summarySlot}>
          <ThreadSummary threadId={thread.id} messageCount={thread.messages.length} wordCount={words} thread={thread} staged={staged} />
        </div>
        <div className={styles.messages} ref={messagesRef}>
          {folded > 0 ? <EarlierMessages messages={thread.messages.slice(0, folded)} onShow={() => setFoldEnd(null)} /> : null}
          {thread.messages.slice(folded).map((m) => (
            <MessageItem key={m.id} message={m} expanded={expanded.has(m.id)} selfAddresses={selfAddresses} onToggle={toggle} onUpdated={refetch} now={now} />
          ))}
        </div>
        {outgoing.length ? (
          <div className={styles.drafts}>
            {outgoing.map(({ send, departed }) => (
              <OutgoingCard key={`o${send.scheduledId}`} send={send} departed={departed} threadId={thread.id} messageId={target?.id ?? null} onChanged={() => { setDraftRev((n) => n + 1); refetch(); }} />
            ))}
          </div>
        ) : null}
        {drafts.length || thread.serverDrafts?.length ? (
          <div className={styles.drafts}>
            {thread.serverDrafts?.map((d) => (
              <ServerDraftCard key={`s${d.messageId}`} info={d} accountId={thread.accountId} threadId={thread.id} messageId={target?.id ?? null} onChanged={() => { setDraftRev((n) => n + 1); refetch(); }} />
            ))}
            {drafts.map((id) => (
              <DraftCard key={id} draftId={id} threadId={thread.id} messageId={target?.id ?? null} reloadKey={draftRev} onChanged={() => { setDraftRev((n) => n + 1); refetch(); }} />
            ))}
          </div>
        ) : null}
        {target && !dockOpen && quickRepliesEligible(thread.category, thread.messages) ? (
          <div className={styles.foot} ref={footRef}>
            <QuickReplies threadId={thread.id} cacheKey={quickRepliesKey(thread.id, thread.messages)} onPick={quickReply} staged={staged} />
          </div>
        ) : null}
        {dockOpen ? (
          <div className={styles.dock} ref={dockRef} tabIndex={-1} data-inline-reply-mount>
            <Suspense fallback={<div className={styles.dockLoading} aria-hidden />}><InlineReplyDock key={request.nonce} request={request} onClose={closeDock} /></Suspense>
          </div>
        ) : (
          <>
            {target && drafts.length === 0 && outgoing.length === 0 ? <ReplyBar message={target} selfAddresses={selfAddresses} /> : null}
            <div className={styles.endSpace} aria-hidden />
          </>
        )}
      </div>
    </FrameGateContext.Provider>
  );
}

/** Same dimensions as a loaded thread's header and first card, so the real thing replaces it without moving. */
function ReaderSkeleton() {
  return (
    <div role="status" aria-label="Loading conversation">
      <div className={styles.threadHead}>
        <Skeleton width="60%" height={24} />
      </div>
      <div className={styles.messages}>
        <div className={styles.skelCard}>
          <div className={styles.skelHead}>
            <Skeleton width={36} height={36} />
            <Skeleton width="30%" />
          </div>
          <div className={styles.skelLines}>
            <Skeleton width="90%" /><Skeleton width="80%" /><Skeleton width="45%" />
          </div>
        </div>
      </div>
    </div>
  );
}

/** Warms the threads around the open one so j and k land on an already loaded conversation. */
function usePrefetchNeighbors(openId: number | null, loaded: boolean) {
  useEffect(() => {
    if (openId === null || !loaded) return;
    const items = listStore.getState().items;
    const at = items.findIndex((i) => i.id === openId);
    if (at < 0) return;
    const order = [items[at + 1], items[at - 1], items[at + 2], items[at - 2]];
    const timers = order.flatMap((item, n) => (item ? [setTimeout(() => prefetchThread(item.id), 80 + n * 120)] : []));
    return () => timers.forEach(clearTimeout);
  }, [openId, loaded]);
}

/** Loads a row's thread shortly after the pointer rests on it, so clicking it opens at once. */
function useHoverPrefetch() {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const over = (e: PointerEvent) => {
      clearTimeout(timer);
      const row = e.target instanceof Element ? e.target.closest("[data-thread-id]") : null;
      const id = Number(row?.getAttribute("data-thread-id"));
      if (row && Number.isFinite(id)) timer = setTimeout(() => prefetchThread(id), 60);
    };
    document.addEventListener("pointerover", over);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerover", over);
    };
  }, []);
}

/** How the last thread was opened, so the reader can move focus for keyboard users and announce it to everyone else. */
let lastInput: "keyboard" | "pointer" = "pointer";
const MODIFIERS = new Set(["Shift", "Meta", "Control", "Alt", "CapsLock"]);
function useInputModality() {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!MODIFIERS.has(e.key)) lastInput = "keyboard";
    };
    const pointer = () => {
      lastInput = "pointer";
    };
    document.addEventListener("keydown", key, true);
    document.addEventListener("pointerdown", pointer, true);
    return () => {
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("pointerdown", pointer, true);
    };
  }, []);
}

/**
 * Focus stays where the user is typing, and in the conversation list, so arrowing through it (which opens each thread
 * in the split view) keeps the list's own keys working; the opened subject is announced instead. Otherwise keyboard
 * opens land on the subject.
 */
export function focusIsBusy(): boolean {
  const el = document.activeElement;
  return el instanceof HTMLElement && (el.isContentEditable || el.closest("input, textarea, select, [role='dialog'], [role='listbox'], [data-composer], [data-inline-reply-mount]") !== null);
}

/** Prints the open thread when File > Print or the More menu asks. */
function usePrintListener(thread: ThreadDetail | undefined) {
  const toast = useToast();
  const current = useRef(thread);
  current.current = thread;
  useEffect(() => {
    const onPrint = () => {
      const t = current.current;
      if (!t) return;
      void printThread(t, (id) => flint.getMessage(id)).catch(() => toast.show({ message: "Couldn't print this conversation. Try again.", level: "error" }));
    };
    window.addEventListener(PRINT_EVENT, onPrint);
    return () => window.removeEventListener(PRINT_EVENT, onPrint);
  }, [toast]);
}

/** How long a closed conversation takes to fade. */
const CLOSE_MS = 130;

export function Reader() {
  const openId = useNav((s) => s.openId);
  const { settings } = useAppCore();
  const { thread, error, refetch } = useThread(openId);
  const full = settings.appearance.layout === "full";
  const mode = settings.inbox.markReadOnOpen;
  // The thread on screen stays until the next one is laid out, so opening never flashes an empty or loading state.
  // Track openId and loaded thread in refs so a stale staged reveal from an earlier j/k step can never blank the front thread.
  const openIdRef = useRef(openId);
  openIdRef.current = openId;
  const threadRef = useRef(thread);
  threadRef.current = thread;
  const [shown, setShown] = useState<ThreadDetail | null>(null);
  useEffect(() => {
    if (openId !== null && thread && shown && thread.id === shown.id && thread !== shown) setShown(thread);
  }, [openId, thread, shown]);
  const scrollRef = useRef<HTMLDivElement>(null);
  // With nothing open next, the conversation fades out before "No conversation selected" fades in.
  const closing = openId === null && shown !== null;
  useLayoutEffect(() => {
    if (!closing) return;
    if (!scrollRef.current || !canAnimate()) {
      setShown(null);
      return;
    }
    const out = scrollRef.current.animate([{ opacity: 1 }, { opacity: 0 }], { duration: CLOSE_MS, easing: EASE_LEAVE, fill: "forwards" });
    const t = setTimeout(() => setShown(null), CLOSE_MS);
    return () => {
      clearTimeout(t);
      out.cancel();
    };
  }, [closing]);
  const front =
    openId === null ? shown ?? undefined
    : shown && shown.id === openId && thread && thread.id === openId ? thread
    : shown ?? undefined;
  const staged = thread && thread.id === openId && thread.id !== front?.id ? thread : undefined;
  const revealed = useCallback((id: number) => {
    if (id !== openIdRef.current) return;
    const current = threadRef.current;
    if (current && current.id === id) setShown(current);
  }, []);
  const bodies = [
    front ? <ThreadBody key={front.id} thread={front} refetch={refetch} staged={false} stale={front.id !== openId} onReady={revealed} /> : <ReaderSkeleton key="loading" />,
    staged ? <ThreadBody key={staged.id} thread={staged} refetch={refetch} staged onReady={revealed} /> : null,
  ];
  usePrefetchNeighbors(openId, thread !== undefined);
  // Fetch the reply editor's code once a thread is open, so pressing r never waits on it.
  useEffect(() => {
    if (thread === undefined) return;
    const t = setTimeout(() => void loadReplyDock().catch(() => undefined), 400);
    return () => clearTimeout(t);
  }, [thread === undefined]);
  useHoverPrefetch();
  useInputModality();
  usePrintListener(front?.id === openId ? front : undefined);

  // Once a newly opened thread is on screen: keyboard users get focus on its subject, everyone else an announcement.
  const sectionRef = useRef<HTMLElement>(null);
  const [announcement, setAnnouncement] = useState("");
  const frontId = front?.id;
  useReaderMotion(scrollRef, frontId);
  const frontSubject = front?.subject;
  useEffect(() => {
    if (frontId === undefined || frontId !== openId) return;
    const heading = Array.from(sectionRef.current?.querySelectorAll<HTMLElement>("[data-thread-subject]") ?? []).find((h) => !h.closest("[aria-hidden='true']"));
    if (lastInput === "keyboard" && heading && !focusIsBusy()) {
      heading.focus({ preventScroll: true });
      setAnnouncement("");
    } else {
      setAnnouncement(`Opened ${frontSubject || "(no subject)"}`);
    }
    // Only when a different thread comes to the front.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frontId]);

  // A reply dock belongs to the thread it was opened in. Leaving that thread ends it, so coming back
  // opens the saved draft as a card instead of creating a second draft.
  useEffect(() => {
    const reply = useInlineReply.getState();
    if (reply.request !== null && reply.request.threadId !== openId) {
      reply.close();
      reply.setLiveDraft(null);
    }
  }, [openId]);

  useEffect(() => {
    if (openId === null || !thread) return;
    return scheduleMarkRead({ api: flint, list: listStore }, mode, openId);
    // Only when a different thread finishes loading.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId, thread?.id, mode]);

  return (
    <section ref={sectionRef} className={clsx(styles.reader, full && styles.full)} aria-label="Conversation">
      <div className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</div>
      <ReaderToolbar thread={thread ?? (error || openId === null ? undefined : front)} openId={openId} />
      <div ref={scrollRef} className={styles.scroll} data-reader-scroll>
        {openId === null && !front ? (
          <div className={clsx(styles.empty, styles.emptyIn)}><p className={clsx("t-body", styles.emptyDesc)}>No conversation selected</p></div>
        ) : error && !thread ? (
          <div className={styles.empty}>
            <h2 className={clsx("t-headline-sm", styles.emptyTitle)}>Couldn't open this conversation</h2>
            <p className={clsx("t-body", styles.emptyDesc)}>It may have moved or been deleted.</p>
            <Button variant="ghost" onClick={refetch}>Try again</Button>
          </div>
        ) : (
          bodies
        )}
      </div>
    </section>
  );
}
