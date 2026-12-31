import { blockText, GLYPH, markOf, textOf, type Block, type Frag } from "./blocks";

const FINE_PX = 12.5;
/** A frame around more of the mail than this is the page itself, not something set apart. */
const PAGE_SHARE = 0.6;

const charsIn = (blocks: Block[]): number => blocks.reduce((n, b) => {
  if (b.kind === "text") return n + (b.size > FINE_PX ? textOf(b.frags).length : 0);
  if (b.kind === "box" || b.kind === "media" || b.kind === "quote") return n + charsIn(b.blocks);
  return n + blockText(b).length;
}, 0);

/** A line that starts with a tick or a dot, split into the mark and the rest. */
function marked(line: Frag[]): { mark: Frag[]; rest: Frag[] } | null {
  const at = line.findIndex((f) => f.text.trim() !== "");
  const first = line[at];
  if (!first) return null;
  const text = first.text.trimStart();
  const end = text.search(/\s|$/);
  if (!GLYPH.test(text.slice(0, end))) return null;
  const after = [{ ...first, text: text.slice(end) }, ...line.slice(at + 1)];
  const rest = after.slice(after.findIndex((f) => f.text.trim() !== ""));
  return textOf(rest) ? { mark: [{ ...first, text: text.slice(0, end) }], rest } : null;
}

function linesOf(frags: Frag[]): Frag[][] {
  const lines: Frag[][] = [[]];
  for (const f of frags) if (f.br) lines.push([]); else lines.at(-1)!.push(f);
  return lines;
}

/** Decides which frames say something, now that the whole mail is known, and turns ticked lines into a list. */
export function shape(blocks: Block[], isFinePrint: (b: Block) => boolean): Block[] {
  const total = charsIn(blocks);
  const settle = (list: Block[], top: boolean): Block[] => list.reduce<Block[]>((out, b, i) => {
    if (b.kind === "box") {
      const inner = settle(b.blocks, false);
      const page = charsIn(inner) > total * PAGE_SHARE || inner.some((x) => x.kind === "box");
      // A band across the top is a title, and one at the end is fine print.
      const band = top && ((i === 0 && list.length > 1) || (i === list.length - 1 && inner.some(isFinePrint)));
      return [...out, ...(page || band ? (page && !band ? settle(b.blocks, top) : inner) : [{ kind: "box" as const, blocks: inner }])];
    }
    if (b.kind === "media") return [...out, { ...b, blocks: settle(b.blocks, false) }];
    if (b.kind === "text" && !b.heading) {
      const lines = linesOf(b.frags).map(marked);
      if (lines.every((l) => l !== null)) {
        const items = lines.map((l) => ({ mark: markOf(l.mark), blocks: [{ ...b, frags: l.rest, gap: true }] }));
        const last = out.at(-1);
        return last?.kind === "marks" ? [...out.slice(0, -1), { ...last, items: [...last.items, ...items] }] : [...out, { kind: "marks", items }];
      }
    }
    return [...out, b];
  }, []);
  return settle(blocks, true);
}
