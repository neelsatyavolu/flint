import { OnDeviceError, type AnswerShape } from "./onDevice";
import { cutParts, smallTranslate } from "./small";

type Ask = (system: string, content: string, schema?: AnswerShape) => Promise<string>;

/** Pieces and characters sent at once: short enough that none is skipped, long enough for context. */
const PIECES = 12;
const CHARS = 2_400;
const marks = (s: string): string => (s.match(/<\/?\d+\/?>/g) ?? []).sort().join("");

function batches(pieces: string[]): string[][] {
  const out: string[][] = [];
  let size = 0;
  for (const p of pieces) {
    const last = out.at(-1);
    if (!last || last.length >= PIECES || size + p.length > CHARS) { out.push([p]); size = p.length; }
    else { last.push(p); size += p.length; }
  }
  return out;
}

const refused = (err: unknown): boolean => err instanceof OnDeviceError && ["too_long", "refused", "language"].includes(err.kind);

/** One piece as plain text, which macOS checks less strictly than a structured answer. What it won't translate stays as it was. */
const translateOne = (piece: string, language: string, ask: Ask): Promise<string> =>
  ask(`Translate the text into ${language.slice(0, 64)}. Keep names, numbers and tags such as <1>words</1>. Answer with the translation only.`, piece)
    .then((t) => t.trim() || piece, (err: unknown) => { if (refused(err)) return piece; throw err; });

/** Translates pieces, halving a batch the model can't take. */
async function translatePieces(pieces: string[], language: string, ask: Ask): Promise<string[]> {
  if (pieces.length === 0) return [];
  if (pieces.length === 1) return [await translateOne(pieces[0]!, language, ask)];
  const plan = smallTranslate(language, pieces.length);
  try {
    const got = plan.read(await ask(plan.system ?? "", pieces.map((p, i) => `[${i + 1}] ${p}`).join("\n"), plan.schema));
    if (got.length === pieces.length) return got;
  } catch (err) {
    if (!refused(err)) throw err;
  }
  const half = Math.ceil(pieces.length / 2);
  return [...await translatePieces(pieces.slice(0, half), language, ask), ...await translatePieces(pieces.slice(half), language, ask)];
}

async function pass(parts: string[], language: string, everyMark: boolean, ask: Ask): Promise<string[]> {
  const { pieces, join } = cutParts(parts, everyMark);
  const done: string[] = [];
  for (const b of batches(pieces)) done.push(...await translatePieces(b, language, ask));
  return join(done);
}

/** Translates the parts of a mail with the model on this Mac, as "[[n]] text" lines. */
export async function translateHere(parts: string[], language: string, ask: Ask): Promise<string> {
  const first = await pass(parts, language, false, ask);
  const broken = parts.map((p, i) => i).filter((i) => marks(first[i]!) !== marks(parts[i]!));
  const again = broken.length ? await pass(broken.map((i) => parts[i]!), language, true, ask) : [];
  const text = first.map((t, i) => (broken.includes(i) ? again[broken.indexOf(i)]! : t));
  return text.map((t, i) => `[[${i + 1}]] ${t}`).join("\n");
}
