import { memo, useEffect, useMemo, useRef, useState } from "react";
import { MAIL_FRAME_SANDBOX, buildSrcdoc, interceptLinks, observeFrameHeight, uncapCollapsedImages } from "../lib/html";
import { lendFonts } from "../lib/frameFonts";
import { translateFrame, type FrameTranslation, type FrameTranslator } from "../lib/frameTranslate";
import { openExternal } from "../lib/host";
import { readFrameColors, useResolvedTheme } from "../lib/theme";

type Props = {
  html: string;
  allowRemoteImages: boolean;
  /** Explicit colors win over `sheet`. */
  colors?: { bg: string; fg: string; link: string; line?: string };
  /**
   * "theme": the frame paints in the app's colors (use with dark-adapted mail).
   * "light-sheet": the original white sheet with a small rounded inset.
   * Omitted: the white sheet, edge to edge (composer previews, signatures).
   */
  sheet?: "theme" | "light-sheet";
  padding?: number;
  /** The html came from cleanMail. */
  clean?: boolean;
  /** Shows the mail translated, in place. */
  translation?: FrameTranslation | null;
  title?: string;
  className?: string;
  onLink?: (url: string) => void;
  /** Called once the frame has its real height (at once when the height is already known from an earlier view). */
  onReady?: () => void;
};

/** Small on purpose: the first measure sets the real height, and a tall guess leaves dead space under short mail. */
const INITIAL_HEIGHT = 24;
/** Heights of frames seen before, so reopening a message starts at its real size and nothing below it moves. */
const MAX_HEIGHTS = 300;
const heights = new Map<string, number>();
function docKey(srcDoc: string): string {
  let h = 5381;
  for (let i = 0; i < srcDoc.length; i++) h = ((h << 5) + h + srcDoc.charCodeAt(i)) | 0;
  return `${srcDoc.length}:${h}`;
}
function rememberHeight(key: string, px: number): void {
  heights.delete(key);
  heights.set(key, px);
  if (heights.size > MAX_HEIGHTS) heights.delete(heights.keys().next().value as string);
}
const LIGHT = { bg: "#ffffff", fg: "#0a0a0c", link: "#2f6fe0" };

/** Sandboxed mail iframe that sizes itself to its content. See lib/html.ts for why same-origin is needed. */
export const MailFrame = memo(function MailFrame({ html, allowRemoteImages, colors, sheet, padding, clean = false, translation = null, title = "Message", className, onLink, onReady }: Props) {
  const ref = useRef<HTMLIFrameElement>(null);
  const theme = useResolvedTheme();
  const themed = sheet === "theme" && !colors;
  const frameColors = useMemo(() => colors ?? (themed ? readFrameColors(theme) : undefined), [colors, themed, theme]);
  const scheme = themed && theme === "dark" ? "dark" : "light";
  const srcDoc = useMemo(
    () => buildSrcdoc({ html, allowRemoteImages, colors: frameColors, scheme, padding, clean }),
    [html, allowRemoteImages, frameColors, scheme, padding, clean],
  );

  const key = useMemo(() => docKey(srcDoc), [srcDoc]);
  const [height, setHeight] = useState(() => heights.get(key) ?? INITIAL_HEIGHT);
  /** A frame seen for the first time fades in once it is laid out, instead of growing in view. */
  const [visible, setVisible] = useState(() => heights.has(key));
  const readyRef = useRef(onReady);
  readyRef.current = onReady;
  const onLinkRef = useRef(onLink);
  onLinkRef.current = onLink;

  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    const known = heights.get(key);
    if (known !== undefined) {
      setVisible(true);
      setHeight(known);
      readyRef.current?.();
    }
    let announced = known !== undefined;
    let loaded = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const announce = () => {
      if (announced) return;
      announced = true;
      setVisible(true);
      readyRef.current?.();
    };
    // The empty document a new frame starts with also reports a height; only the loaded mail counts.
    const onLoad = () => {
      loaded = true;
      timer = setTimeout(announce, 0);
    };
    frame.addEventListener("load", onLoad);
    const stopHeight = observeFrameHeight(frame, (px) => {
      if (loaded || known === undefined) setHeight(px);
      if (loaded) {
        rememberHeight(key, px);
        announce();
      }
    });
    let stopLinks = () => {};
    let stopImages = () => {};
    const bind = () => {
      if (clean) lendFonts(frame);
      stopLinks();
      stopImages();
      stopLinks = interceptLinks(frame, (url) => (onLinkRef.current ?? openExternal)(url));
      stopImages = uncapCollapsedImages(frame);
      setLoadedDoc(frame.contentDocument);
    };
    frame.addEventListener("load", bind);
    return () => {
      frame.removeEventListener("load", bind);
      frame.removeEventListener("load", onLoad);
      clearTimeout(timer);
      stopLinks();
      stopImages();
      stopHeight();
    };
  }, [srcDoc, key, clean]);

  const [loadedDoc, setLoadedDoc] = useState<Document | null>(null);
  const translator = useRef<FrameTranslator | null>(null);
  const wants = translation?.want;
  const language = translation?.language;
  const shown = translation?.shown ?? true;
  const attempt = translation?.attempt ?? 0;
  useEffect(() => {
    if (!loadedDoc || !wants) return;
    const started = translateFrame(loadedDoc, wants, shown);
    translator.current = started;
    return () => { translator.current = null; started.stop(); };
    // `shown` only sets the start; the next effect follows it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedDoc, wants, language]);
  useEffect(() => translator.current?.setShown(shown), [shown]);
  useEffect(() => { if (attempt > 0) translator.current?.retry(); }, [attempt]);

  return (
    <iframe
      ref={ref}
      title={title}
      sandbox={MAIL_FRAME_SANDBOX}
      srcDoc={srcDoc}
      className={className}
      data-sheet={sheet}
      style={{
        display: "block",
        width: "100%",
        height,
        opacity: visible ? 1 : 0,
        transition: "opacity var(--dur-fast) var(--ease)",
        border: 0,
        background: frameColors?.bg ?? LIGHT.bg,
        borderRadius: sheet === "light-sheet" ? "var(--r-control)" : undefined,
        colorScheme: scheme,
      }}
      scrolling="no"
    />
  );
});
