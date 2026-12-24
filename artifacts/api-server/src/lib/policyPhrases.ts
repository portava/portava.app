/**
 * policyPhrases.ts — turns the Vietnamese and Arabic phrases of policyWords.ts
 * into regular expressions. Pure: no database, no environment.
 *
 * ── HOW A PHRASE IS WRITTEN ──────────────────────────────────────────────────
 *   mại dâm                 the words, one after the other
 *   phòng của (tôi|em)      one of the words in brackets
 *   thanh toán (tiền|) …    an empty choice: the word may be missing
 *   trả tiền … ngoài app    "…" stands for up to four other words of the sentence
 *   phòng # khách sạn       "#" stands for a number
 *   خدمات =جنسية            "=": an Arabic word that must stand without the article
 *
 * ── VIETNAMESE, WITH AND WITHOUT ITS MARKS ───────────────────────────────────
 * A phrase is found as it is written and with all of its marks left out ("mại dâm",
 * "mai dam"), never half and half: "vũ khi" is not "vũ khí" but the end of "khiêu
 * vũ" and the word "when". Without marks many phrases are something harmless too
 * ("mua dam": buying sex, or a dress). Those stand under `marked` and are found
 * only with their marks. Where the tone mark sits ("tuý", "túy") makes no difference.
 *
 * ── ARABIC, WITH AND WITHOUT ITS VOWEL SIGNS ─────────────────────────────────
 * Vowel signs and the stretching line (tatweel) are allowed after every letter and
 * never needed. أ إ آ ٱ ا are one letter, so are ى ي, ة ه at the end of a word, ؤ و
 * and ئ ي. The first word may carry و ف ب ل and the article, every later word the
 * article. An article that is written in the phrase is needed, one behind "=" must be
 * missing: "خدمات جنسية" are sexual services, "خدمات الجنسية" is the passport office.
 * ك ("like") is not among the joined letters: with it "كسكس" (couscous) would be "سكس".
 *
 * ── WHY NOT \b ───────────────────────────────────────────────────────────────
 * To \b, "ạ" and "س" are not letters, so it sees word ends in the middle of a word and
 * none next to an Arabic one. The edges here are "no letter, mark or digit".
 */

/** The phrase, and what it says in English for a reader who does not know the language. */
export type Phrases = Readonly<Record<string, string>>;

export interface WordList {
  /** Found with and without marks or vowel signs. */
  match: Phrases;
  /** Vietnamese only: found only as written, because it is ambiguous without its marks. */
  marked?: Phrases;
  /** Taken out of the text before the list looks at it. */
  harmless?: Phrases;
}

export interface Found { index: number; length: number }

const EDGE_BEFORE = "(?<![\\p{L}\\p{M}\\p{N}])";
const EDGE_AFTER = "(?![\\p{L}\\p{M}\\p{N}])";
/** Between two words: white space, a hyphen, an underscore, and the invisible signs of right-to-left text. */
const GAP = "[\\s\\-_\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u2069\\ufeff]+";
const OTHER_WORDS = `(?:${GAP}[^\\s.!?;:؟؛]+){0,4}?`;

type Writer = (word: string, first: boolean) => string;

function escape(s: string): string {
  return s.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
}

function words(text: string, write: Writer, first: boolean): string {
  return text.trim().split(/\s+/).map((w, i) => write(w, first && i === 0)).join(GAP);
}

/** One phrase as the source of a regular expression, without its edges. */
function compile(phrase: string, write: Writer): string {
  const parts = phrase.match(/\([^)]*\)|[^\s()]+/g) ?? [];
  let source = "";
  let needsGap = false;
  let first = true;
  for (const part of parts) {
    if (part === "…") {
      source += OTHER_WORDS;
      continue;
    }
    let piece: string;
    let optional = false;
    if (part === "#") {
      piece = "\\p{Nd}+,?";
    } else if (part.startsWith("(")) {
      const choices = part.slice(1, -1).split("|");
      optional = choices.some((c) => c.trim() === "");
      piece = `(?:${choices.filter((c) => c.trim() !== "").map((c) => words(c, write, first)).join("|")})`;
    } else {
      piece = write(part, first);
    }
    if (optional) {
      source += needsGap ? `(?:${GAP}${piece})?` : `(?:${piece}${GAP})?`;
    } else {
      source += needsGap ? GAP + piece : piece;
      needsGap = true;
    }
    if (needsGap) first = false;
  }
  return source;
}

function build(phrases: string[], write: Writer, prefix = ""): RegExp | null {
  if (phrases.length === 0) return null;
  const sources = [...new Set(phrases.map((p) => compile(small(p), write)))];
  return new RegExp(`${EDGE_BEFORE}${prefix}(?:${sources.join("|")})${EDGE_AFTER}`, "gu");
}

/** Vietnamese without its marks: "mại dâm" is "mai dam", "đ" is "d". */
export function withoutMarks(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d").replace(/Đ/g, "D").normalize("NFC");
}

const TONES = "\\u0300\\u0301\\u0303\\u0309\\u0323";
const OLD_TONE = new RegExp(`(o|u)([${TONES}])(a|e|y)$`, "u");
const NEW_TONE = new RegExp(`(o|u)(a|e|y)([${TONES}])$`, "u");

const vietnameseWord: Writer = (word) => {
  // "túy" and "tuý", "hòa" and "hoà": both places of the tone mark are in use.
  const nfd = word.normalize("NFD");
  const other = OLD_TONE.test(nfd) ? nfd.replace(OLD_TONE, "$1$3$2") : nfd.replace(NEW_TONE, "$1$3$2");
  const forms = [...new Set([word, other.normalize("NFC")])].map(escape);
  return forms.length === 1 ? forms[0] : `(?:${forms.join("|")})`;
};

const VOWEL_SIGNS = "[\\u0610-\\u061a\\u0640\\u064b-\\u065f\\u0670\\u06d6-\\u06dc\\u06df-\\u06e8\\u06ea-\\u06ed\\u200c\\u200d]*";
const ARABIC_LETTERS: Record<string, string> = {
  "ا": "[اأإآٱ]", "أ": "[اأإآٱ]", "إ": "[اأإآٱ]", "آ": "[اأإآٱ]",
  "ي": "[يىیئ]", "ى": "[يىیئ]", "ئ": "[ئيىی]", "و": "[وؤ]", "ؤ": "[وؤ]", "ك": "[كکڪ]",
};

function arabicLetters(letters: string): string {
  return [...letters]
    .map((c, i, all) => {
      const last = i === all.length - 1;
      const written = last && (c === "ة" || c === "ه") ? "[ةهہە]" : ARABIC_LETTERS[c] ?? escape(c);
      return written + VOWEL_SIGNS;
    })
    .join("");
}

const L = arabicLetters;
const arabicWord: Writer = (word, first) => {
  if (!/\p{Script=Arabic}/u.test(word)) return escape(word);
  if (word.startsWith("=")) return L(word.slice(1));
  const withArticle = word.length > 3 && /^[اأإآ]ل/u.test(word);
  const stem = L(withArticle ? word.slice(2) : word);
  if (!withArticle) return first ? stem : `(?:${L("ال")})?${stem}`;
  // "لل" is "ل" and the article in one; ARABIC_PREFIX has read it by then.
  return first ? `(?:${L("ال")}|(?<=${L("لل")}))${stem}` : L("ال") + stem;
};
/** What may be joined to the first word of a phrase: "and", "with", "for", "the". */
const ARABIC_PREFIX = `(?:${L("و")}|${L("ف")})?(?:${L("لل")}|(?:${L("ب")}|${L("ل")})?(?:${L("ال")})?)`;

/** Stands in for a harmless phrase: as long as it was, and neither a letter nor a space. */
const TAKEN_OUT = "\ufffc";

const HAS_MARKS = /[\u0300-\u036fđĐ]/u;
const HAS_ARABIC = /[\u0600-\u06ff]/u;

/** Small letters, each in the place of its capital ("İ" alone would become two characters). */
function small(text: string): string {
  return text.normalize("NFC").replace(/İ/g, "I").toLowerCase();
}

export class PhraseMatcher {
  constructor(
    private readonly match: RegExp | null,
    private readonly marked: RegExp | null,
    private readonly harmless: RegExp | null,
    /** Texts without this cannot hold a phrase of the list, and are not searched. */
    private readonly needs: RegExp | null = null,
  ) {}

  /** The NFC text with every harmless phrase of the list taken out; each character keeps its place. */
  clean(text: string): string {
    const nfc = text.normalize("NFC");
    if (!this.harmless || (this.needs && !this.needs.test(nfc))) return nfc;
    let clean = "";
    let end = 0;
    for (const m of small(nfc).matchAll(this.harmless)) {
      clean += nfc.slice(end, m.index) + TAKEN_OUT.repeat(m[0].length);
      end = m.index + m[0].length;
    }
    return clean + nfc.slice(end);
  }

  /** Where the first phrase stands in the NFC form of the text. */
  find(text: string): Found | null {
    if (this.needs && !this.needs.test(text)) return null;
    // "mang dao" is written alike with and without marks. It counts as marked in a text that has marks.
    const patterns = HAS_MARKS.test(text.normalize("NFD")) ? [this.match, this.marked] : [this.match];
    // Harmless phrases are looked for only where something was found: most texts have nothing.
    return first(patterns, small(text)) && first(patterns, small(this.clean(text)));
  }

  test(text: string): boolean {
    return this.find(text) !== null;
  }
}

function first(patterns: Array<RegExp | null>, text: string): Found | null {
  let best: Found | null = null;
  for (const pattern of patterns) {
    if (!pattern) continue;
    pattern.lastIndex = 0;
    const m = pattern.exec(text);
    if (m && (best === null || m.index < best.index)) best = { index: m.index, length: m[0].length };
  }
  return best;
}

const keys = (p: Phrases | undefined): string[] => Object.keys(p ?? {});

export function vietnamese(list: WordList): PhraseMatcher {
  const both = (p: Phrases | undefined) => keys(p).flatMap((k) => [k, withoutMarks(k)]);
  return new PhraseMatcher(
    build(both(list.match), vietnameseWord),
    build(keys(list.marked), vietnameseWord),
    build(both(list.harmless), vietnameseWord),
  );
}

export function arabic(list: WordList): PhraseMatcher {
  return new PhraseMatcher(
    build(keys(list.match), arabicWord, ARABIC_PREFIX),
    null,
    build(keys(list.harmless), arabicWord, ARABIC_PREFIX),
    HAS_ARABIC,
  );
}
