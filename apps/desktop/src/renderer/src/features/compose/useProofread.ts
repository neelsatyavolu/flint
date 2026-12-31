import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { Transaction } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";
import { canAnimate } from "../../lib/motion";
import { isBusy } from "../ai/aiRun";
import { parseParts } from "../ai/translation";
import { useAiRun } from "../ai/useAiRun";
import type { BodyEditorHandle } from "./editor/BodyEditor";
import { proofDiff } from "./editor/proofDiff";
import { dropGhost, proofState, setProof, swapEdit, unchanged, type ProofEdit } from "./editor/proofPlugin";

export const PROOFREAD_COMBO = "mod+;";
const MAX_CHARS = 12_000;
const MAX_PARTS = 100;
/** The corrections of one proofread are all made within about a second, however many there are. */
const RUN_MS = 1000;
const MAX_GAP_MS = 130;
const SWEEP_END_MS = 260;
const GHOST_MS = 800;
const LEAVE_MS = 220;
const CLEAN_MS = 2400;

export type ProofView =
  | { phase: "idle" }
  | { phase: "reading" }
  | { phase: "fixing" | "done"; count: number; at: ProofEdit | null }
  | { phase: "clean" }
  | { phase: "note"; text: string }
  | { phase: "error"; text: string; notConnected: boolean };

export type ProofreadControls = {
  view: ProofView;
  start: () => void;
  /** Leaves the text as it is now: stops the reading, or keeps the corrections. */
  close: () => void;
  undoAll: () => void;
  putBack: (edit: ProofEdit) => void;
  /** Before the text is sent, closed or moved: stops a reading, and lands the corrections still on their way at once, so no sentence is left half corrected. */
  settle: () => void;
  /** Handles the shortcut; true when the key was taken. */
  onKey: (e: KeyboardEvent) => boolean;
};

/** Proofreads the body where it stands: asks for corrected paragraphs, then changes only the words that differ, one by one. */
export function useProofread(body: RefObject<BodyEditorHandle | null>): ProofreadControls {
  const { state, start: run, reset } = useAiRun();
  const [view, setView] = useState<ProofView>({ phase: "idle" });
  const viewRef = useRef(view);
  viewRef.current = view;
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  /** Finishes the corrections being made, without the pauses. */
  const rush = useRef<(() => void) | null>(null);
  const watched = useRef<{ editor: Editor; off: () => void } | null>(null);
  const editorOf = () => body.current?.editor() ?? null;

  const later = (ms: number, fn: () => void) => {
    if (ms <= 0) return fn();
    const t = setTimeout(() => { timers.current.delete(t); fn(); }, ms);
    timers.current.add(t);
  };
  const clear = () => {
    timers.current.forEach(clearTimeout);
    timers.current.clear();
  };

  const idle = useCallback(() => {
    watched.current?.off();
    watched.current = null;
    setView({ phase: "idle" });
  }, []);

  /** Keeps the count, and the correction the cursor is in, in step with the text. */
  const watch = (editor: Editor) => {
    watched.current?.off();
    const sync = () => {
      const { made } = proofState(editor);
      const { from, to } = editor.state.selection;
      const phase = viewRef.current.phase;
      if (phase !== "fixing" && phase !== "done") return;
      if (phase === "done" && made.length === 0) return idle();
      setView({ phase, count: made.length, at: made.find((e) => e.now && from >= e.from && to <= e.to) ?? null });
    };
    editor.on("transaction", sync);
    watched.current = { editor, off: () => editor.off("transaction", sync) };
  };

  const show = (v: ProofView) => {
    viewRef.current = v;
    setView(v);
  };

  /** Makes (or takes back) corrections one after another down the page. */
  const step = (editor: Editor, edits: ProofEdit[], back: boolean, after: () => void) => {
    let gap = canAnimate() ? Math.min(MAX_GAP_MS, RUN_MS / Math.max(1, edits.length)) : 0;
    const next = (i: number, first: Transaction | null) => {
      if (editor.isDestroyed) return;
      if (i >= edits.length) {
        rush.current = null;
        return after();
      }
      const s = proofState(editor);
      // Positions move as the text does, so each one is looked up when its turn comes. One the user touched is gone.
      const edit = (back ? s.made : s.waiting).find((e) => e.id === edits[i]!.id);
      const tr = edit ? swapEdit(editor, edit, back, first) : first;
      if (edit) later(canAnimate() ? GHOST_MS : 0, () => dropGhost(editor, edit.id));
      rush.current = () => { gap = 0; next(i + 1, tr); };
      later(gap, () => next(i + 1, tr));
    };
    next(0, null);
  };

  const start = () => {
    const editor = editorOf();
    if (!editor || viewRef.current.phase === "reading" || viewRef.current.phase === "fixing") return;
    clear();
    const blocks = body.current!.proofBlocks();
    const chars = blocks.reduce((n, b) => n + b.text.length, 0);
    if (blocks.length === 0) return show({ phase: "note", text: "Write something first." });
    if (chars > MAX_CHARS || blocks.length > MAX_PARTS) return show({ phase: "note", text: "That's too long to proofread at once. Select a part of it." });
    setProof(editor, "idle");
    setProof(editor, { blocks, sweep: "on" });
    show({ phase: "reading" });
    void run({ kind: "proofread", parts: blocks.map((b) => b.text) });
  };

  const endSweep = (editor: Editor) => {
    setProof(editor, { sweep: "ending" });
    later(canAnimate() ? SWEEP_END_MS : 0, () => setProof(editor, { sweep: "off" }));
  };

  useEffect(() => {
    const editor = editorOf();
    if (!editor || viewRef.current.phase !== "reading" || isBusy(state) || state.status === "idle") return;
    if (state.status === "error") {
      endSweep(editor);
      show({ phase: "error", text: state.error ?? "Couldn't proofread this. Try again.", notConnected: state.notConnected });
      return;
    }
    const answers = parseParts(state.text, true);
    if (answers.size === 0) {
      endSweep(editor);
      show({ phase: "error", text: "Couldn't proofread this. Try again.", notConnected: false });
      return;
    }
    let id = 0;
    const waiting = proofState(editor).blocks.flatMap((b, i) => {
      const answer = answers.get(i + 1);
      // A paragraph the user went on writing in is left alone.
      if (answer === undefined || !unchanged(editor, b)) return [];
      return proofDiff(b.text, answer).map((f): ProofEdit => ({ id: ++id, from: b.from + f.from, to: b.from + f.to, was: b.text.slice(f.from, f.to), now: f.now }));
    });
    setProof(editor, { waiting });
    endSweep(editor);
    if (waiting.length === 0) return show({ phase: "clean" });
    show({ phase: "fixing", count: 0, at: null });
    watch(editor);
    step(editor, waiting, false, () => {
      const { made } = proofState(editor);
      if (made.length === 0) return idle();
      show({ phase: "done", count: made.length, at: null });
    });
    // Only a run that ends matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  useEffect(() => {
    if (view.phase !== "clean" && view.phase !== "note") return;
    const t = setTimeout(idle, CLEAN_MS);
    return () => clearTimeout(t);
  }, [view, idle]);

  const close = () => {
    const editor = editorOf();
    clear();
    reset();
    idle();
    if (!editor) return;
    setProof(editor, { waiting: [], ghosts: [], leaving: true, sweep: proofState(editor).sweep === "off" ? "off" : "ending" });
    later(canAnimate() ? LEAVE_MS : 0, () => setProof(editor, "idle"));
  };

  const settle = () => {
    if (viewRef.current.phase === "reading") return close();
    const finish = rush.current;
    const editor = watched.current?.editor;
    if (!finish || !editor || editor.isDestroyed) return;
    clear();
    finish();
    clear();
    setProof(editor, { ghosts: [], sweep: "off" });
  };
  const settleRef = useRef(settle);
  settleRef.current = settle;

  // A layout effect, so the last corrections reach the draft before the session saves it on its way out.
  useLayoutEffect(() => () => {
    settleRef.current();
    clear();
    watched.current?.off();
  }, []);

  const undoAll = () => {
    const editor = editorOf();
    if (!editor) return;
    show({ phase: "fixing", count: proofState(editor).made.length, at: null });
    step(editor, proofState(editor).made, true, idle);
  };

  const putBack = (edit: ProofEdit) => {
    const editor = editorOf();
    if (editor) step(editor, [edit], true, () => editor.commands.focus());
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== ";" || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return false;
    e.preventDefault();
    start();
    return true;
  };

  return { view, start, close, undoAll, putBack, settle, onKey };
}
