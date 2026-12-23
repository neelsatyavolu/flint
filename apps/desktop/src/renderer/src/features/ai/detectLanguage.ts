// A tiny language guess so the reader can offer "Translate" only when a thread is in
// another language. Scripts first, then stop-word counts for common Latin-script languages.
// It returns null when unsure: offering nothing is better than offering the wrong thing.

/** `confident` is what automatic translation needs; anything less only gets the offer. */
export type DetectedLanguage = { name: string; confident: boolean };

const SCRIPTS: { name: string; test: RegExp }[] = [
  { name: "Hindi", test: /[ऀ-ॿ]/g },
  { name: "Telugu", test: /[ఀ-౿]/g },
  { name: "Russian", test: /[Ѐ-ӿ]/g },
  { name: "Arabic", test: /[؀-ۿ]/g },
];
const KANA = /[぀-ヿ]/g;
const HAN = /[一-鿿]/g;
const HANGUL = /[가-힯]/g;
/** One of these characters says about as much as two letters, so a message that repeats itself in English counts as half and half. */
const CJK_WEIGHT = 2;
/** Japanese mixes kana into its kanji; Chinese has next to none. */
const MIN_KANA_SHARE = 0.1;

const STOPWORDS: Record<string, string> = {
  English: "the and is of to in that for you with are this have will can not your from please thanks would about just been",
  Spanish: "el los las que del por con para una es se no gracias hola está como pero más muy también esto nos sus",
  French: "le les des et est que pour pas vous nous dans avec bonjour merci je sur une ce sont aussi mais votre",
  German: "der die das und ist nicht ich sie mit für auf den ein eine zu von wir danke hallo bitte auch sind wird",
  Portuguese: "os das que em uma para com não por obrigado olá você está mais são também muito nós seu",
  Italian: "il che di per con non sono grazie ciao del della gli è anche come più questo nostro",
  Dutch: "de het een van niet voor met ik je we dank hallo zijn op ook maar dat deze wij",
};
const SETS = Object.entries(STOPWORDS).map(([name, list]) => [name, new Set(list.split(" "))] as const);

const MIN_WORDS = 20;
const MIN_HIT_RATE = 0.12;
const MIN_LEAD = 1.5;
const SAMPLE_CHARS = 3000;
const MIN_LETTERS = 20;
const MIN_SCRIPT_SHARE = 0.3;
const CONFIDENT_SCRIPT_SHARE = 0.4;
const CONFIDENT_HIT_RATE = 0.2;
const CONFIDENT_LEAD = 2;

const count = (text: string, test: RegExp): number => text.match(test)?.length ?? 0;

/** The language whose own script makes up enough of `sample`, if any. */
function detectScript(sample: string): DetectedLanguage | null {
  const kana = count(sample, KANA);
  const han = count(sample, HAN);
  const hangul = count(sample, HANGUL);
  const total = count(sample, /\p{L}/gu) + (kana + han + hangul) * (CJK_WEIGHT - 1);
  if (total < MIN_LETTERS) return null;
  const sizes = [
    { name: kana >= (kana + han) * MIN_KANA_SHARE ? "Japanese" : "Chinese", size: (kana + han) * CJK_WEIGHT },
    { name: "Korean", size: hangul * CJK_WEIGHT },
    ...SCRIPTS.map((s) => ({ name: s.name, size: count(sample, s.test) })),
  ];
  const top = sizes.reduce((a, b) => (b.size > a.size ? b : a));
  const share = top.size / total;
  return share >= MIN_SCRIPT_SHARE ? { name: top.name, confident: share >= CONFIDENT_SCRIPT_SHARE } : null;
}

/** The language of `text` ("English", "Spanish", ...), or null when it is too short or unclear. */
export function detectLanguage(text: string): DetectedLanguage | null {
  const sample = text.slice(0, SAMPLE_CHARS);
  const script = detectScript(sample);
  if (script) return script;
  const words = sample.toLowerCase().match(/\p{L}+/gu) ?? [];
  if (words.length < MIN_WORDS) return null;
  const scored = SETS.map(([name, set]) => [name, words.filter((w) => set.has(w)).length / words.length] as const).sort((a, b) => b[1] - a[1]);
  const [best, second] = scored;
  if (!best || best[1] < MIN_HIT_RATE) return null;
  const lead = second && second[1] > 0 ? best[1] / second[1] : Infinity;
  if (lead < MIN_LEAD) return null;
  return { name: best[0], confident: best[1] >= CONFIDENT_HIT_RATE && lead >= CONFIDENT_LEAD };
}
