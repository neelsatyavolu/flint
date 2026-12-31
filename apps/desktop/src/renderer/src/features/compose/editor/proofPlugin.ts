import { Extension, type Editor } from "@tiptap/react";
import { closeHistory } from "@tiptap/pm/history";
import type { Node as DocNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Mapping } from "@tiptap/pm/transform";

/** A paragraph being read, as it was sent. */
export type ProofBlock = { from: number; to: number; text: string };
/** A correction: `now` stands where `was` stood once it is made. */
export type ProofEdit = { id: number; from: number; to: number; was: string; now: string };
/** Words on their way out, over the ones that took their place. */
type Ghost = { id: number; at: number; text: string };

export type ProofState = {
  blocks: ProofBlock[];
  /** Light sweeps over the paragraphs while they are read, and dies down before it is taken away. */
  sweep: "off" | "on" | "ending";
  waiting: ProofEdit[];
  made: ProofEdit[];
  ghosts: Ghost[];
  /** The marks under the corrections are fading. */
  leaving: boolean;
};

const IDLE: ProofState = { blocks: [], sweep: "off", waiting: [], made: [], ghosts: [], leaving: false };
const key = new PluginKey<ProofState>("proofread");
/** Longer words than this would leave the line on their way out, so they just go. */
const MAX_GHOST = 40;

const textIn = (doc: DocNode, from: number, to: number): string => doc.textBetween(from, to, "\n", "\n");

function mapRange<T extends { from: number; to: number }>(r: T, mapping: Mapping): T {
  const from = mapping.map(r.from, 1);
  return { ...r, from, to: Math.max(from, mapping.map(r.to, -1)) };
}

/** Follows the text as it is edited. A correction the user changed, or undid, is no longer one. */
function follow(s: ProofState, tr: Transaction): ProofState {
  if (!tr.docChanged || s === IDLE) return s;
  const still = (e: ProofEdit, text: string) => (text ? textIn(tr.doc, e.from, e.to) === text : true);
  return {
    ...s,
    blocks: s.blocks.map((b) => mapRange(b, tr.mapping)),
    waiting: s.waiting.map((e) => mapRange(e, tr.mapping)).filter((e) => still(e, e.was)),
    made: s.made.filter((e) => e.now || !tr.mapping.mapResult(e.from).deletedAcross).map((e) => mapRange(e, tr.mapping)).filter((e) => still(e, e.now)),
    ghosts: s.ghosts.map((g) => ({ ...g, at: tr.mapping.map(g.at, -1) })),
  };
}

function ghost(text: string): HTMLElement {
  const anchor = document.createElement("span");
  anchor.className = "flint-was";
  anchor.setAttribute("aria-hidden", "true");
  anchor.contentEditable = "false";
  const word = document.createElement("span");
  word.textContent = text;
  anchor.append(word);
  return anchor;
}

function decorate(s: ProofState, doc: DocNode): DecorationSet {
  if (s === IDLE) return DecorationSet.empty;
  const fresh = new Set(s.ghosts.map((g) => g.id));
  const paragraphs = s.sweep === "off" ? [] : s.blocks.flatMap((b, i) => {
    const at = doc.resolve(b.from);
    if (at.depth === 0) return [];
    return [Decoration.node(at.before(), at.after(), { class: s.sweep === "on" ? "flint-reading" : "flint-reading flint-read", style: `--i: ${Math.min(i, 6)}` })];
  });
  return DecorationSet.create(doc, [
    ...paragraphs,
    ...s.made.filter((e) => e.to > e.from).map((e) => Decoration.inline(e.from, e.to, { class: `flint-fix${fresh.has(e.id) ? " flint-fix-in" : ""}${s.leaving ? " flint-fix-out" : ""}` })),
    ...s.ghosts.filter((g) => g.text && g.text.length <= MAX_GHOST).map((g) => Decoration.widget(g.at, () => ghost(g.text), { key: `was-${g.id}-${g.text}`, side: -1, ignoreSelection: true })),
  ]);
}

/** Holds what a proofread found. Its marks are decorations: nothing of them is in the text that is saved or sent. */
export const Proofread = Extension.create({
  name: "proofread",
  addProseMirrorPlugins: () => [
    new Plugin<ProofState>({
      key,
      state: {
        init: () => IDLE,
        apply: (tr, s) => {
          const change = tr.getMeta(key) as ((s: ProofState) => ProofState) | undefined;
          const next = follow(s, tr);
          return change ? change(next) : next;
        },
      },
      props: { decorations: (state) => decorate(key.getState(state) ?? IDLE, state.doc) },
    }),
  ],
});

export const proofState = (editor: Editor): ProofState => key.getState(editor.state) ?? IDLE;

export function setProof(editor: Editor, change: Partial<ProofState> | "idle"): void {
  if (editor.isDestroyed) return;
  editor.view.dispatch(editor.state.tr.setMeta(key, (s: ProofState) => (change === "idle" ? IDLE : { ...s, ...change })));
}

/** The paragraphs to read: those in the selection, else all of them. Quotes and the signature are not the user's to fix. */
export function proofBlocks(editor: Editor): ProofBlock[] {
  const { doc, selection } = editor.state;
  const [a, b] = selection.empty ? [0, doc.content.size] : [selection.from, selection.to];
  const out: ProofBlock[] = [];
  doc.nodesBetween(a, b, (node, pos) => {
    if (node.type.name === "blockquote") return false;
    if (!node.isTextblock) return true;
    const from = Math.max(a, pos + 1);
    const to = Math.min(b, pos + 1 + node.content.size);
    const text = to > from ? textIn(doc, from, to) : "";
    const lead = text.length - text.trimStart().length;
    if (/\p{L}/u.test(text)) out.push({ from: from + lead, to: from + lead + text.trim().length, text: text.trim() });
    return false;
  });
  return out;
}

/** Whether a paragraph still says what was sent. */
export const unchanged = (editor: Editor, b: ProofBlock): boolean => textIn(editor.state.doc, b.from, b.to) === b.text;

/**
 * Makes one correction, or takes one back, and leaves the old words to fade over the new. The first of a run starts an
 * undo step and the others join it, so one Undo takes the whole proofread back.
 */
export function swapEdit(editor: Editor, edit: ProofEdit, back: boolean, first: Transaction | null): Transaction {
  const [was, now] = back ? [edit.now, edit.was] : [edit.was, edit.now];
  const tr = editor.state.tr;
  if (now) tr.insertText(now, edit.from, edit.to);
  else tr.delete(edit.from, edit.to);
  if (first) tr.setMeta("appendedTransaction", first);
  else closeHistory(tr);
  tr.setMeta(key, (s: ProofState): ProofState => ({
    ...s,
    waiting: s.waiting.filter((e) => e.id !== edit.id),
    made: back ? s.made.filter((e) => e.id !== edit.id) : [...s.made.filter((e) => e.id !== edit.id), { ...edit, to: edit.from + now.length }].sort((x, y) => x.from - y.from),
    ghosts: [...s.ghosts, { id: edit.id, at: edit.from, text: was }],
  }));
  editor.view.dispatch(tr);
  return tr;
}

export function dropGhost(editor: Editor, id: number): void {
  if (!editor.isDestroyed) setProof(editor, { ghosts: proofState(editor).ghosts.filter((g) => g.id !== id) });
}
