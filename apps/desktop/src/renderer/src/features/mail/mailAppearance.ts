import { useMemo } from "react";
import { create } from "zustand";
import type { MessageView } from "@flint/core";
import { cleanMailCached } from "../../lib/mailClean";
import { adaptMailForDarkCached } from "../../lib/mailDark";
import { useResolvedTheme } from "../../lib/theme";
import { useAppCore } from "../../state/AppContext";
import { splitQuotedHtml } from "./quotedText";

/** How a message's HTML is presented. FROZEN: MessageBody and the message ... menu read this. */
export type MailAppearance = {
  /** HTML to put in the sandboxed iframe: adapted to the theme, or the original. Null for plain-text mail. */
  html: string | null;
  /** "light-sheet": show on a light sheet with a small rounded inset because the mail cannot be adapted safely or the user chose the original. */
  sheet: "theme" | "light-sheet";
  /** True when the message HTML was adapted or could be (the ... menu then offers the toggle). False for plain text and "light" mode. */
  canToggle: boolean;
  /** True while the original colors are shown. */
  showingOriginal: boolean;
  toggleOriginal: () => void;
  /** The message in Penfold's own type, when that is how it shows. Quoted history is clean too unless it would lose something. */
  clean: { body: string; quoted: { html: string; clean: boolean } | null } | null;
  /** Clean view works for this message, so the choice between it and the original is offered. */
  canClean: boolean;
  /** Laid out by a sender's template: the choice shows under the message, not only in its menu. */
  designed: boolean;
  /** Switches this sender's mail between clean view and the original, and remembers it. */
  toggleClean: () => void;
};

const MAX_ORIGINAL_SENDERS = 1000;

/**
 * Per-message flip of the default presentation, shared by the card menu and the body. Session only.
 * Default for adaptable mail is dark, so a flip shows the original; for mail we would not adapt the
 * default is the original, so a flip shows the dark version.
 */
export const useOriginalChoice = create<{ original: Record<number, boolean>; toggle: (id: number) => void }>((set) => ({
  original: {},
  toggle: (id) => set((s) => ({ original: { ...s.original, [id]: !s.original[id] } })),
}));

/**
 * Decides how a message's HTML is shown. Plain text returns html null (it follows the theme on its own).
 * Light theme or emailAppearance "light" shows the original on the light sheet. Dark theme with "match"
 * adapts the colors, or falls back to the light sheet when adapting would break the design.
 * With `enabled` false nothing is adapted (canToggle stays false), for callers that only need it later, like a menu.
 */
export function useMailAppearance(message: MessageView, enabled = true): MailAppearance {
  const { settings, updateSettings } = useAppCore();
  const theme = useResolvedTheme();
  const flipped = useOriginalChoice((s) => s.original[message.id] === true);
  const toggle = useOriginalChoice((s) => s.toggle);
  const toggleOriginal = () => toggle(message.id);

  const wantsDark = enabled && theme === "dark" && settings.appearance.emailAppearance === "match";
  const original = message.html;
  const adapted = useMemo(() => (wantsDark && original ? adaptMailForDarkCached(message.id, original) : null), [wantsDark, original, message.id]);

  const { cleanMail, originalSenders } = settings.appearance;
  const sender = message.from[0]?.address.toLowerCase() ?? "";
  const wantsOriginal = originalSenders.includes(sender);
  const cleaned = useMemo(() => {
    if (!enabled || !cleanMail || !original) return null;
    const parts = splitQuotedHtml(original, message.subject);
    const body = cleanMailCached(parts.body);
    if (body.html === null) return null;
    const quoted = parts.quoted === null ? null : cleanMailCached(parts.quoted).html;
    return { designed: body.designed, view: { body: body.html, quoted: parts.quoted === null ? null : { html: quoted ?? parts.quoted, clean: quoted !== null } } };
  }, [enabled, cleanMail, original, message.subject]);
  const layout = {
    clean: cleaned && !wantsOriginal ? cleaned.view : null,
    canClean: cleaned !== null,
    designed: cleaned?.designed ?? false,
    toggleClean: () => {
      const others = originalSenders.filter((a) => a !== sender);
      void updateSettings({ appearance: { originalSenders: wantsOriginal ? others : [...others, sender].slice(-MAX_ORIGINAL_SENDERS) } });
    },
  };

  if (original === null) return { ...layout, html: null, sheet: "theme", canToggle: false, showingOriginal: false, toggleOriginal };
  if (!adapted) return { ...layout, html: original, sheet: "light-sheet", canToggle: false, showingOriginal: true, toggleOriginal };
  const showingOriginal = adapted.adaptable ? flipped : !flipped;
  return {
    ...layout,
    html: showingOriginal ? original : adapted.html,
    sheet: showingOriginal ? "light-sheet" : "theme",
    canToggle: true,
    showingOriginal,
    toggleOriginal,
  };
}
