import { useMemo, useState } from "react";
import clsx from "clsx";
import { MoreHorizontal } from "lucide-react";
import type { MessageView } from "@flint/core";
import { flint } from "../../lib/api";
import { MailFrame, Skeleton, useToast } from "../../ui";
import { useResolvedTheme } from "../../lib/theme";
import { useFrameGate } from "./frameGate";
import { useMessageTranslation, useTranslatedTexts } from "../ai/translation";
import type { FrameTranslation } from "../../lib/frameTranslate";
import { useMailAppearance } from "./mailAppearance";
import { splitQuoted, splitQuotedHtml } from "./quotedText";
import styles from "./Message.module.css";

/** Paragraphs of plain text with the blank lines between them, so each is translated on its own. */
function PlainText({ text, translation }: { text: string; translation: FrameTranslation | null }) {
  const pieces = useMemo(() => text.split(/(\n[ \t]*\n\s*)/), [text]);
  const translated = useTranslatedTexts(pieces, translation);
  if (!translation) return text;
  return pieces.map((piece, i) => (translated[i] ? <span key={`${i}t`} className={styles.translated}>{translated[i]}</span> : <span key={i}>{piece}</span>));
}

function PlainBody({ text, translation }: { text: string; translation: FrameTranslation | null }) {
  const [showQuoted, setShowQuoted] = useState(false);
  const { body, quoted } = useMemo(() => splitQuoted(text), [text]);
  return (
    <div className={clsx("selectable", styles.messageText, styles.prose)}>
      <div className={styles.pre}><PlainText text={body} translation={translation} /></div>
      {quoted ? (
        <>
          <QuotePill open={showQuoted} onClick={() => setShowQuoted((s) => !s)} />
          {showQuoted ? <div className={clsx(styles.pre, styles.quoted)}><PlainText text={quoted} translation={translation} /></div> : null}
        </>
      ) : null}
    </div>
  );
}

function QuotePill({ open, onClick }: { open: boolean; onClick: () => void }) {
  return (
    <button type="button" className={styles.quotePill} aria-expanded={open} aria-label={open ? "Hide quoted text" : "Show quoted text"} onClick={onClick}>
      <MoreHorizontal size={14} strokeWidth={1.5} aria-hidden />
    </button>
  );
}

type Part = { html: string; clean: boolean };

/** HTML mail: the newest text in one frame, quoted history in a second frame behind the pill. */
function HtmlBody({ body, quoted, allowed, title, sheet, translation }: { translation: FrameTranslation | null; body: Part; quoted: Part | null; allowed: boolean; title: string; sheet: "theme" | "light-sheet" }) {
  const [showQuoted, setShowQuoted] = useState(false);
  const ready = useFrameGate();
  const cls = styles.sheet;
  const theme = useResolvedTheme();
  const frame = (part: Part, name: string, onReady?: () => void) => {
    const own = part.clean ? "theme" : sheet;
    // Themed mail sits flush with the avatar and header. The light sheet keeps its inset only on a dark card; on the
    // light theme the card is already white, so an inset would just indent the text.
    const flush = own === "theme" || theme === "light" ? 0 : undefined;
    return <MailFrame html={part.html} clean={part.clean} allowRemoteImages={allowed} sheet={own} padding={flush} translation={translation} title={name} {...(onReady ? { onReady } : {})} />;
  };
  return (
    <>
      <div className={cls}>{frame(body, title, ready)}</div>
      {quoted ? (
        <>
          <QuotePill open={showQuoted} onClick={() => setShowQuoted((s) => !s)} />
          {showQuoted ? <div className={clsx(cls, styles.quotedFrame)}>{frame(quoted, `${title}, earlier messages`)}</div> : null}
        </>
      ) : null}
    </>
  );
}

/** Splits the original into its newest text and the history behind it. */
function OriginalBody({ html, subject, ...rest }: { html: string; subject: string; allowed: boolean; title: string; sheet: "theme" | "light-sheet"; translation: FrameTranslation | null }) {
  const { body, quoted } = useMemo(() => splitQuotedHtml(html, subject), [html, subject]);
  return <HtmlBody body={{ html: body, clean: false }} quoted={quoted === null ? null : { html: quoted, clean: false }} {...rest} />;
}

function blockedText(message: MessageView): string {
  if (message.safeImages) return message.hasTrackers ? "Some images were held back because they could identify you, and tracking pixels were removed." : "Some images were held back because they could identify you.";
  return message.hasTrackers ? "Remote images are blocked and tracking pixels removed." : "Remote images are blocked.";
}

export function MessageBody({ message, onUpdated }: { message: MessageView; onUpdated: () => void }) {
  const toast = useToast();
  const appearance = useMailAppearance(message);
  const translation = useMessageTranslation(message);
  const [loaded, setLoaded] = useState(false);
  // Under "safe", core already replaced every image it held back, so the frame may load the ones left.
  const allowed = message.remoteImages === "allowed" || message.safeImages === true || loaded;
  // core strips blocked images from the html, so its remoteImages flag is the only reliable signal.
  const blockedNotice = message.remoteImages === "blocked" && !loaded;

  const load = (always: boolean) =>
    void flint.allowRemoteImages(message.id, always).then(
      () => {
        setLoaded(true);
        onUpdated();
      },
      () => toast.show({ message: "Couldn't load images. Try again.", level: "error" }),
    );

  if (!message.bodyLoaded && message.html === null && message.text === null) {
    return (
      <div className={styles.skeleton} role="status" aria-label="Loading message">
        <Skeleton width="70%" /><Skeleton width="92%" /><Skeleton width="55%" />
      </div>
    );
  }

  const title = `Message from ${message.from[0]?.name || message.from[0]?.address || "sender"}`;
  return (
    <div className={styles.bodyWrap}>
      {blockedNotice ? (
        <div className={clsx("t-label", styles.notice)}>
          <span>{blockedText(message)}</span>
          <button type="button" className={styles.noticeAction} onClick={() => load(false)}>{message.safeImages ? "Load all images" : "Load images"}</button>
          <button type="button" className={styles.noticeAction} onClick={() => load(true)}>Always for this sender</button>
        </div>
      ) : null}
      {message.hasTrackers && !blockedNotice ? <p className={clsx("t-label", styles.trackers)}>Penfold removed tracking pixels from this message.</p> : null}
      {appearance.clean ? (
        <HtmlBody body={{ html: appearance.clean.body, clean: true }} quoted={appearance.clean.quoted} translation={translation} allowed={allowed} sheet={appearance.sheet} title={title} />
      ) : message.html !== null && appearance.html !== null ? (
        <OriginalBody html={appearance.html} subject={message.subject} translation={translation} allowed={allowed} sheet={appearance.sheet} title={title} />
      ) : (
        <PlainBody text={message.text ?? ""} translation={translation} />
      )}
      {appearance.canClean && appearance.designed ? (
        <button type="button" className={clsx("t-label", styles.layoutToggle)} onClick={appearance.toggleClean}>{appearance.clean ? "Show original" : "Show clean view"}</button>
      ) : null}
    </div>
  );
}
