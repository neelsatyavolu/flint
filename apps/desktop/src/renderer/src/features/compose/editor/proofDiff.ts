/** One correction inside a paragraph: the characters from `from` to `to` become `now`. */
export type Fix = { from: number; to: number; now: string };

const TOKEN = /\s+|[\p{L}\p{N}_]+(?:['’]\p{L}+)*|[^\s]/gu;
const plain = (t: string): string => t.replace(/[’‘]/g, "'").replace(/[“”]/g, '"');
const digits = (t: string): string => t.replace(/\D/g, "");
/** Below this share of kept words, the answer is a rewrite (or a reply), not a correction. */
const MIN_KEPT = 0.4;
const FEW_WORDS = 8;

/** Changes that are safe to make: no line breaks, links, addresses or numbers, and something the reader can see. */
const allowed = (was: string, now: string): boolean =>
  !/\n|:\/\/|@|[<>]/.test(was + now) && digits(was) === digits(now) && (was + now).trim() !== "";

/** The word-by-word corrections that turn `was` into `now`. Neighbors stay apart, so bold or a link between them survives. */
export function proofDiff(was: string, now: string): Fix[] {
  const a = was.match(TOKEN) ?? [];
  const b = now.match(TOKEN) ?? [];
  const same = (i: number, j: number) => plain(a[i]!) === plain(b[j]!);
  const width = b.length + 1;
  const common = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i * width + j] = same(i, j) ? common[(i + 1) * width + j + 1]! + 1 : Math.max(common[(i + 1) * width + j]!, common[i * width + j + 1]!);
    }
  }
  const hunks: Fix[] = [];
  let i = 0, j = 0, at = 0, kept = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && same(i, j)) {
      if (a[i]!.trim()) kept++;
      at += a[i]!.length;
      i++;
      j++;
      continue;
    }
    const start = at;
    let text = "";
    while ((i < a.length || j < b.length) && !(i < a.length && j < b.length && same(i, j))) {
      if (i < a.length && (j >= b.length || common[(i + 1) * width + j]! >= common[i * width + j + 1]!)) at += a[i++]!.length;
      else text += b[j++]!;
    }
    hunks.push({ from: start, to: at, now: text });
  }
  const words = a.filter((t) => t.trim()).length;
  if (words >= FEW_WORDS && kept / words < MIN_KEPT) return [];
  return hunks.filter((h) => allowed(was.slice(h.from, h.to), h.now));
}
