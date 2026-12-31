import { afterEach, describe, expect, it } from "vitest";
import { Editor } from "@tiptap/react";
import type { Transaction } from "@tiptap/pm/state";
import { createExtensions } from "./extensions";
import { proofDiff } from "./proofDiff";
import { proofBlocks, proofState, setProof, swapEdit, unchanged, type ProofEdit } from "./proofPlugin";

const apply = (was: string, now: string) => proofDiff(was, now).map((f) => [was.slice(f.from, f.to), f.now]);

describe("proofDiff", () => {
  it("finds only the words that changed", () => {
    expect(apply("I recieved teh file, thanks", "I received the file, thanks")).toEqual([["recieved", "received"], ["teh", "the"]]);
    expect(apply("Its fine and we should of asked", "It's fine and we should have asked")).toEqual([["Its", "It's"], ["of", "have"]]);
    expect(apply("Same text.", "Same text.")).toEqual([]);
  });
  it("handles words that only come or go, and every fix lands on the corrected text", () => {
    const was = "Thanks for the the note I will reply monday";
    const now = "Thanks for the note. I will reply Monday";
    const out = proofDiff(was, now).reduceRight((t, f) => t.slice(0, f.from) + f.now + t.slice(f.to), was);
    expect(out).toBe(now);
  });
  it("treats straight and curly quotes as the same", () => expect(apply("I’m “here”", "I'm \"here\"")).toEqual([]));
  it("never touches numbers, links, addresses or line breaks", () => {
    expect(apply("Pay 250 by 5pm", "Pay 25 by 5pm")).toEqual([]);
    expect(apply("Mail bob@x.co now", "Mail rob@x.co now")).not.toContainEqual([expect.stringContaining("@"), expect.anything()]);
    expect(apply("Best\nAlex", "Best Alex")).toEqual([]);
  });
  it("refuses an answer that is a rewrite or a reply", () => {
    expect(apply("Can you tell me when the new office is open to visitors", "Sure! We welcome guests from nine every weekday morning")).toEqual([]);
  });
});

describe("proofread plugin", () => {
  let editor: Editor;
  afterEach(() => editor.destroy());
  const open = (html: string) => (editor = new Editor({ extensions: createExtensions(""), content: html }));
  /** Runs the whole proofread at once, without the timing. */
  const fix = (answers: string[]) => {
    const blocks = proofBlocks(editor);
    let id = 0;
    setProof(editor, { blocks, sweep: "on", waiting: blocks.flatMap((b, i) => proofDiff(b.text, answers[i]!).map((f): ProofEdit => ({ id: ++id, from: b.from + f.from, to: b.from + f.to, was: b.text.slice(f.from, f.to), now: f.now }))) });
    let first: Transaction | null = null;
    for (const { id: n } of proofState(editor).waiting) first = swapEdit(editor, proofState(editor).waiting.find((e) => e.id === n)!, false, first);
  };

  it("reads the user's paragraphs, not quotes, blanks or what is outside the selection", () => {
    open("<p>One hi</p><p></p><blockquote><p>Theirs</p></blockquote><ul><li><p>Two</p></li></ul><div class=\"flint_signature\">Sig here</div><p>PS three</p>");
    expect(proofBlocks(editor).map((b) => b.text)).toEqual(["One hi", "Two", "PS three"]);
    editor.commands.setTextSelection({ from: 5, to: 7 });
    expect(proofBlocks(editor).map((b) => b.text)).toEqual(["hi"]);
  });

  it("keeps bold, links and line breaks, leaves no marks in the mail, and undoes in one step", () => {
    const html = '<p>I <strong>recieved</strong> teh <a href="https://x.co">documnt</a><br>Its good</p>';
    open(html);
    const before = editor.getHTML();
    fix(["I received the document\nIt's good"]);
    expect(editor.getHTML()).toBe(before.replace("recieved</strong> teh", "received</strong> the").replace("documnt", "document").replace("Its", "It's"));
    editor.commands.undo();
    expect(editor.getHTML()).toBe(before);
    expect(proofState(editor).made).toEqual([]);
  });

  it("follows the text: typing before a fix keeps it, changing the fix drops it", () => {
    open("<p>Its teh plan here</p>");
    fix(["It's the plan here"]);
    editor.commands.insertContentAt(1, "Well. ");
    expect(proofState(editor).made).toHaveLength(2);
    const [made] = proofState(editor).made;
    expect(editor.state.doc.textBetween(made!.from, made!.to)).toBe("It's");
    editor.commands.insertContentAt(made!.from + 2, "x");
    expect(proofState(editor).made.map((e) => e.now)).toEqual(["the"]);
  });

  it("knows when a paragraph changed since it was sent", () => {
    open("<p>Hello thre</p>");
    setProof(editor, { blocks: proofBlocks(editor) });
    expect(unchanged(editor, proofState(editor).blocks[0]!)).toBe(true);
    editor.commands.insertContentAt(8, "e");
    expect(unchanged(editor, proofState(editor).blocks[0]!)).toBe(false);
  });
});
