import { useEffect, useId, useRef, useState, type JSX } from "react";
import { Sparkles } from "lucide-react";
import clsx from "clsx";
import { useFlintQuery } from "../../lib/hooks";
import { pluralize } from "../../lib/format";
import { readStoredNumber, writeStored } from "../../lib/storage";
import { Button, Skeleton, Toggle } from "../../ui";
import { navStore } from "../../state/nav";
import { parseDigest, splitLead } from "../ai/digestParse";
import { DigestList } from "../ai/DigestList";
import { openSettings } from "../ai/events";
import { useAiAvailability } from "../ai/useAiRun";
import { catchUp, useCatchUp, type CatchUpState } from "./catchUpStore";
import { HOME_SEEN_KEY, sinceLabel, sinceParts, sinceStart } from "./sinceSummary";
import hs from "./HomeView.module.css";
import styles from "./CatchMeUp.module.css";

const openThread = (id: number) => navStore.getState().openThread(id, { fromOutside: true });
const refresh = () => void catchUp.refresh();

/** Home is on screen: announcements from a hidden Home or a background window would be noise. */
const homeVisible = () => {
  const nav = navStore.getState();
  return nav.view === "home" && !nav.settingsOpen && document.visibilityState === "visible";
};

function itemCount(s: CatchUpState): number {
  return s.result ? parseDigest(s.result.text, s.result.citations).groups.reduce((n, g) => n + g.items.length, 0) : 0;
}

/** One polite, visually hidden line for screen readers. Never moves focus. */
function useAnnouncement(): string {
  const status = useCatchUp((s) => s.status);
  const [said, setSaid] = useState("");
  const prev = useRef(status);
  useEffect(() => {
    const was = prev.current;
    prev.current = status;
    if (was === status || !homeVisible()) return;
    const s = catchUp.store.getState();
    if (status === "running") setSaid("Writing your brief…");
    else if (status === "ready" && was === "running") setSaid(`Brief ready, ${pluralize(itemCount(s), "item")}`);
    else if (status === "error") setSaid(s.error ?? "Couldn't write your brief.");
  }, [status]);
  return said;
}

function Footer({ s }: { s: CatchUpState }): JSX.Element {
  const running = s.status === "running";
  return (
    <div className={styles.foot}>
      <p className={clsx("t-data", styles.meta)}>
        {running ? <span>Updating…</span> : null}
        {!running && s.status === "error" ? <span className={styles.error}>{s.error}</span> : null}
        {!running && s.status !== "error" && s.result ? <span>Updated {sinceLabel(s.result.at, Date.now())}</span> : null}
        {!running ? (
          <>
            {s.result || s.status === "error" ? <span aria-hidden>·</span> : null}
            <button type="button" className={styles.link} onClick={refresh}>{s.status === "error" ? "Try again" : "Refresh"}</button>
          </>
        ) : null}
      </p>
      <span className={clsx("t-data", styles.auto)}>
        <span aria-hidden>Keep up to date</span>
        <Toggle checked={s.auto} onChange={catchUp.setAuto} label="Keep up to date" />
      </span>
    </div>
  );
}

/** The +AI digest, rendered from the catch-up store so it keeps running when Home unmounts. */
function AiCatchUp({ titleId }: { titleId: string }): JSX.Element {
  const s = useCatchUp((x) => x);
  const running = s.status === "running";
  // An automatic run leaves the brief on screen until the new one is whole.
  const writing = running && (s.manual || !s.result);
  const { lead, rest } = splitLead(writing ? s.run.text : s.result?.text ?? "");
  // The lead sits at the top of Home (see Hero). While it is all there is, it shows here.
  const text = rest.trim() ? rest : lead ?? "";
  const threads = writing ? s.run.citations : s.result?.citations ?? [];

  let body: JSX.Element;
  if (text) body = <DigestList text={text} threads={threads} busy={writing} showSubject={false} onOpen={openThread} />;
  else if (running) {
    body = (
      <div className={styles.lines} aria-hidden>
        <Skeleton height={14} width="90%" /><Skeleton height={14} width="75%" /><Skeleton height={14} width="82%" />
      </div>
    );
  } else {
    const hint = s.status === "not_connected" ? "Set up +AI in Settings to use this."
      : s.status === "error" ? `Couldn't write your brief. ${s.error ?? ""}`.trim()
      : "What needs you, what is coming up and what is worth knowing, from your latest mail.";
    return (
      <section className={hs.block} aria-labelledby={titleId}>
        <Head titleId={titleId} />
        <div className={styles.ask}>
          <p className={clsx("t-body", styles.hint)}>{hint}</p>
          <Button size="sm" variant="ghost" onClick={s.status === "not_connected" ? () => openSettings("ai") : refresh}>
            {s.status === "not_connected" ? "Open settings" : s.status === "error" ? "Try again" : <><Sparkles size={14} strokeWidth={1.5} aria-hidden />Write my brief</>}
          </Button>
        </div>
      </section>
    );
  }
  return (
    <section className={hs.block} aria-labelledby={titleId} aria-busy={running}>
      <Head titleId={titleId} />
      {body}
      <Footer s={s} />
    </section>
  );
}

function Head({ titleId }: { titleId: string }): JSX.Element {
  return (
    <div className={hs.blockHead}>
      <h2 id={titleId} className={clsx("t-label", hs.blockLabel)}>Right now</h2>
    </div>
  );
}

/** Without +AI: what arrived since the last Home visit, counted locally, and how to get the written catch-up. */
function LocalCatchUp({ titleId, since, connected }: { titleId: string; since: number; connected: boolean }): JSX.Element {
  const q = useFlintQuery((api) => api.listThreads({ view: "inbox", focused: true }), []);
  const parts = q.data ? sinceParts(q.data, since) : null;
  return (
    <section className={hs.block} aria-labelledby={titleId}>
      <Head titleId={titleId} />
      {parts === null ? (
        <div className={styles.lines} aria-hidden><Skeleton height={14} width="70%" /></div>
      ) : (
        <p className={clsx("t-body", styles.since)}>
          Since {sinceLabel(since, Date.now())}:{" "}
          {parts.length === 0 ? "nothing new." : parts.map((p, i) => (
            <span key={p.key}>
              {i > 0 ? <span aria-hidden> · </span> : null}
              <button type="button" className={styles.link} onClick={() => navStore.getState().go(p.target)}>{p.text}</button>
            </span>
          ))}
        </p>
      )}
      <div className={styles.connect}>
        <p className="t-body">{connected ? "Turn on +AI to get a written brief" : "Set up +AI to get a written brief"}</p>
        <Button size="sm" variant="ghost" onClick={() => openSettings("ai")}>{connected ? "Open settings" : "Set up"}</Button>
      </div>
    </section>
  );
}

/** "Right now" on Home: the +AI digest when it is available, a local since-your-last-visit line otherwise. */
export function CatchMeUp(): JSX.Element | null {
  const ai = useAiAvailability();
  const titleId = useId();
  const said = useAnnouncement();
  const [since] = useState(() => sinceStart(readStoredNumber(HOME_SEEN_KEY, 0), Date.now()));
  useEffect(() => {
    // Quitting or reloading on Home closes the window without unmounting, so save on the way out too.
    const seen = () => writeStored(HOME_SEEN_KEY, String(Date.now()));
    window.addEventListener("pagehide", seen);
    window.addEventListener("beforeunload", seen);
    return () => {
      window.removeEventListener("pagehide", seen);
      window.removeEventListener("beforeunload", seen);
      seen();
    };
  }, []);

  if (ai.loading) return null;
  return (
    <>
      {ai.ready ? <AiCatchUp titleId={titleId} /> : <LocalCatchUp titleId={titleId} since={since} connected={ai.connected} />}
      <div className="sr-only" role="status" aria-live="polite">{ai.ready ? said : ""}</div>
    </>
  );
}
