/**
 * Lends the app's own typeface to a message frame. The frame's CSP blocks font files, and rightly so for mail, so the
 * parent hands it faces already in memory. Best effort: without them the frame keeps the system font.
 */
const FAMILIES = /^["']?(Geist Variable|Geist Mono Variable)["']?$/;
let sources: Promise<{ family: string; range: string; data: ArrayBuffer }[]> | null = null;

/** Latin faces only: other scripts fall back to the system font in the app too. */
async function load() {
  const rules = Array.from(document.styleSheets).flatMap((sheet) => {
    try {
      return Array.from(sheet.cssRules);
    } catch {
      return [];
    }
  });
  const faces = rules.filter((r): r is CSSFontFaceRule => r instanceof CSSFontFaceRule && FAMILIES.test(r.style.getPropertyValue("font-family")) && /U\+0{0,4}(?:-|\b)/i.test(r.style.getPropertyValue("unicode-range")));
  return Promise.all(faces.map(async (r) => {
    const url = /url\(["']?([^"')]+)/.exec(r.style.getPropertyValue("src"))?.[1] ?? "";
    const base = r.parentStyleSheet?.href ?? document.baseURI;
    return { family: r.style.getPropertyValue("font-family").replace(/["']/g, ""), range: r.style.getPropertyValue("unicode-range"), data: await (await fetch(new URL(url, base))).arrayBuffer() };
  }));
}

export function lendFonts(frame: HTMLIFrameElement): void {
  const view = frame.contentWindow as (Window & { FontFace?: typeof FontFace }) | null;
  const doc = frame.contentDocument;
  if (!view?.FontFace || !doc?.fonts) return;
  const Face = view.FontFace;
  sources ??= load();
  sources.then((list) => {
    if (frame.contentDocument !== doc) return;
    for (const f of list) doc.fonts.add(new Face(f.family, f.data, { weight: "100 900", unicodeRange: f.range }));
  }).catch(() => { sources = null; });
}
