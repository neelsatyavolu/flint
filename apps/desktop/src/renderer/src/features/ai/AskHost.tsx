import { useEffect, useState, type JSX } from "react";
import { useComposers } from "../compose/composerStore";
import { useInlineReply } from "../../state/inlineReply";
import { AskPanel } from "./AskPanel";
import { OPEN_ASK_EVENT } from "./events";
import { useAsk } from "./useAsk";

const EDGE = 16;
const CHIP_ROW = 36;
/** Clears the toolbar at the bottom of the composer or a reply, where Send is. */
const WRITING_LIFT = 88;

/** Holds the Ask conversation and shows its panel bottom-right when the sidebar, the palette or a shortcut asks for it. */
export function AskHost(): JSX.Element | null {
  const conversation = useAsk();
  const { ask } = conversation;
  const [open, setOpen] = useState(false);
  const composers = useComposers();
  const minimized = composers.filter((c) => c.minimized).length;
  const replying = useInlineReply((s) => s.request !== null);
  const writing = replying || minimized < composers.length;
  const chips = minimized ? minimized * CHIP_ROW + 8 : 0;

  useEffect(() => {
    const onOpen = (e: Event) => {
      const q = (e as CustomEvent<{ question?: string }>).detail?.question;
      setOpen(true);
      if (q) void ask(q);
    };
    window.addEventListener(OPEN_ASK_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_ASK_EVENT, onOpen);
  }, [ask]);

  // Lists and the reader keep this much room at the bottom so minimized drafts never cover their last lines.
  useEffect(() => {
    const root = document.documentElement.style;
    root.setProperty("--bottom-clearance", `${EDGE + chips}px`);
    return () => { root.removeProperty("--bottom-clearance"); };
  }, [chips]);

  // Toasts sit bottom-right too; while something is being written they rise above its Send button.
  useEffect(() => {
    if (!writing) return;
    const root = document.documentElement.style;
    root.setProperty("--toast-lift", `${WRITING_LIFT}px`);
    return () => { root.removeProperty("--toast-lift"); };
  }, [writing]);

  return open ? <AskPanel conversation={conversation} onClose={() => setOpen(false)} bottom={Math.max(EDGE + chips, writing ? WRITING_LIFT : 0)} /> : null;
}
