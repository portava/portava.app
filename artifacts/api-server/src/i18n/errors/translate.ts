/**
 * Refusals and failures in the person's language, looked up by the English sentence the routes send.
 *
 *   translateFailure("vi", "Trip not found. Please try again.")
 *
 * The routes keep writing English; a folder per language holds the same sentences translated. A text of several sentences is
 * translated one by one. What is not in the tables stays English as a whole: half a translation is worse than none.
 *
 * A value stands in a key as `{name}`, and its name says what can stand there:
 *   {count}, {max}, {hours} …    a number (NUMBERS)
 *   {place}, {title}, {city} …   what a person wrote (WRITTEN). It can say anything, also something that reads like
 *                                one of our sentences, and is carried over as it is
 *   {bookingStatus}, {role} …    a word of ours, or a few ("notes or place"): words.ts has it in this language, in the
 *                                list of that name. Any other word does not fit
 *   {refusal}                    another refusal, translated by itself
 *   {type}, {code} …             the rest: a code, a file type, a moment. Carried over as it is, within one sentence
 * What does not fit makes it another sentence. check:error-translations holds the names to these rules.
 */
import { closedUp, isolate, pluralForm, type PluralEntry } from "../index.js"; import { utcMoment } from "../format.js";
import { SOURCE_LOCALE, type ServerLocale } from "../locale.js";
import { ar } from "./ar/index.js";
import { words as arabicWords } from "./ar/words.js"; import { ko } from "./ko/index.js"; import { words as koreanWords } from "./ko/words.js"; import { zh } from "./zh/index.js"; import { words as chineseWords } from "./zh/words.js"; import { es } from "./es/index.js"; import { words as spanishWords } from "./es/words.js"; import { pt } from "./pt/index.js"; import { words as portugueseWords } from "./pt/words.js"; import { fr } from "./fr/index.js"; import { words as frenchWords } from "./fr/words.js"; import { ja } from "./ja/index.js"; import { words as japaneseWords } from "./ja/words.js"; import { th } from "./th/index.js"; import { words as thaiWords } from "./th/words.js";
import { colon, formatList, fullStop, semicolon, sentences as behindOneAnother } from "../format.js";
import { vi } from "./vi/index.js";
import { words as vietnameseWords } from "./vi/words.js";

/** English sentence → the same in one language. Wording that depends on a number takes the plural form of `{count}`. */
export type Sentences = Readonly<Record<string, string | PluralEntry>>;
/** The words of ours that a value can be, by the name of the value. A word can have a value of its own ("{zone} time"). */
export type Words = Readonly<Record<string, Sentences>>;

interface Pattern {
  /** The text around the values: one more than there are names. */
  pieces: string[];
  names: string[];
  entry: string | PluralEntry;
}
export interface Table {
  whole: Map<string, string | PluralEntry>;
  patterns: Pattern[];
  words: ReadonlyMap<string, Table>;
}

/** No refusal of ours is longer or has more sentences; anything beyond this is not looked at. */
const LONGEST = 1_500;
const MOST_SENTENCES = 12;
/** "Health: Freedom windows: …": this many refusals can stand inside one another. */
const MOST_NESTED = 2;
const PLACEHOLDER = /\{(\w+)\}/g;
const SENTENCE_END = /[.!?] /;

export const NUMBERS: ReadonlySet<string> = new Set([
  "actual", "age", "count", "expected", "failed", "hours", "max", "min", "minutes", "missing", "part", "score", "size", "step", "total",
]);
export const WRITTEN: ReadonlySet<string> = new Set(["city", "commitment", "place", "titles"]);
export const REFUSAL = "refusal";

/** A final full stop is not part of a sentence here, so "Trip not found" and "Trip not found." are one entry. */
const withoutStop = (text: string) => (text.endsWith(".") && !text.endsWith("..") ? text.slice(0, -1) : text);

export function compile(sentences: Sentences, words: Words = {}): Table {
  const whole: Table["whole"] = new Map();
  const patterns: Pattern[] = [];
  for (const [english, entry] of Object.entries(sentences)) {
    const key = withoutStop(english);
    const names = [...key.matchAll(PLACEHOLDER)].map((found) => found[1]!);
    if (names.length) patterns.push({ pieces: key.split(/\{\w+\}/), names, entry }); else whole.set(key, entry);
  }
  // The most literal text first, so a more exact sentence is never taken for a looser one.
  const literal = (pattern: Pattern) => pattern.pieces.join("").length;
  return { whole, patterns: patterns.sort((a, b) => literal(b) - literal(a)), words: new Map(Object.entries(words).map(([name, list]) => [name, compile(list)])) };
}

/** The values in `text`, or null when it is another sentence. Plain searches from left to right, one pass per pattern. */
export function valuesIn({ pieces }: Pick<Pattern, "pieces">, text: string): string[] | null {
  const last = pieces.length - 1;
  const end = text.length - pieces[last]!.length;
  if (!text.startsWith(pieces[0]!) || !text.endsWith(pieces[last]!)) return null;
  const values: string[] = [];
  let at = pieces[0]!.length;
  for (let i = 1; i <= last; i += 1) {
    const next = i === last ? end : text.indexOf(pieces[i]!, at + 1);
    if (next <= at || next > end) return null;
    values.push(text.slice(at, next));
    at = next + pieces[i]!.length;
  }
  return values;
}

/** `own`: values that are already in the reader's language, so they need no marks around them. */
function write(locale: ServerLocale, entry: string | PluralEntry, values: ReadonlyMap<string, string>, own = NONE): string {
  const template = typeof entry === "string" ? entry : entry[pluralForm(locale, Number(values.get("count")))] ?? entry.other;
  return (locale === "zh" ? closedUp(template, (name) => own.get(name) ?? values.get(name)) : template).replace(PLACEHOLDER, (hole, name: string) => {
    if (own.has(name)) return own.get(name)!;
    const value = values.get(name);
    return value === undefined ? hole : /^\d+$/.test(value) ? value : isolate(locale, TIMESTAMP.test(value) ? utcMoment(locale, value) : value);
  });
}

const NONE: ReadonlyMap<string, string> = new Map();

/** Our own words and refusals among the values, in this language. Null when a value cannot stand under its name. */
function ownWords(table: Table, locale: ServerLocale, names: readonly string[], values: readonly string[], depth: number): Map<string, string> | null {
  const own = new Map<string, string>();
  for (const [i, name] of names.entries()) {
    const value = values[i]!, words = table.words.get(listOf(name));
    if (NUMBERS.has(name)) { if (!/^-?\d+(\.\d+)?$/.test(value)) return null; continue; }
    if (WRITTEN.has(name)) continue;
    if (!words && name !== REFUSAL) { if (SENTENCE_END.test(value)) return null; continue; }
    const said = words ? inWords(words, locale, value) : depth < MOST_NESTED ? translateWith(table, locale, value, depth + 1) : null;
    if (said === null) return null;
    own.set(name, said);
  }
  return own;
}

/** Two values of one list in a sentence: "from {eventState} to {eventState2}". */
export const listOf = (name: string) => name.replace(/\d+$/, "");

/** One word of a list, or several with commas and "or" or "and" between them. */
function inWords(words: Table, locale: ServerLocale, value: string): string | null {
  const said = value.split(/, | or | and /).map((word) => one(words, locale, word, MOST_NESTED));
  const known = said.filter((word) => word !== null);
  if (known.length < said.length) return null;
  return known.length > 1 ? formatList(locale, known, ", ", / and /.test(value) ? "conjunction" : "disjunction") : known[0]!;
}

/** One entry of the table, with the final full stop the English has. */
function one(table: Table, locale: ServerLocale, english: string, depth: number): string | null {
  const text = withoutStop(english);
  const stop = text === english ? "" : fullStop(locale), bare = (said: string) => (locale === "th" ? said : withoutStop(said).replace(/。$/, "")); // a "." at the end of a Thai text belongs to a word: "18:00 น."
  const known = table.whole.get(text);
  if (known !== undefined) return bare(write(locale, known, NONE)) + stop;
  for (const { pieces, names, entry } of table.patterns) {
    const values = valuesIn({ pieces }, text);
    const own = values && ownWords(table, locale, names, values, depth);
    if (own) return bare(write(locale, entry, new Map(names.map((name, i) => [name, values[i]!])), own)) + stop;
  }
  return null;
}

/**
 * Sentence by sentence; null unless every part is known. The longest known run is taken each time: a place called
 * "Trip not found. Dinner" is a name in its sentence, and not a sentence in front of it. A refusal carries another one
 * only when it is the whole text.
 */
function inSentences(table: Table, locale: ServerLocale, english: string, depth: number): string | null {
  const parts = english.split(/(?<=[.!?]) /);
  const rest: (string | null)[] = new Array(parts.length + 1).fill(null); // rest[i]: the text from sentence i on
  rest[parts.length] = "";
  for (let from = parts.length - 1; from >= 0; from -= 1) {
    for (let to = parts.length; to > from && rest[from] === null; to -= 1) {
      const run = rest[to] === null ? null : one(table, locale, parts.slice(from, to).join(" "), from === 0 && to === parts.length ? depth : MOST_NESTED);
      if (run !== null) rest[from] = rest[to] ? behindOneAnother(locale, [run, rest[to]!]) : run;
    }
  }
  return rest[0]!;
}

/** What a check of a form says behind the name of its field: "title: Required". */
function behindField(table: Table, locale: ServerLocale, english: string): string | null {
  const field = /^[A-Za-z_][\w.[\]]{0,60}(?=: )/.exec(english)?.[0];
  const said = field ? inSentences(table, locale, english.slice(field.length + 2), MOST_NESTED) : null;
  return said === null ? null : `${isolate(locale, field!)}${colon(locale)}${said}`;
}

/** `depth`: how many refusals this one stands in. */
export function translateWith(table: Table, locale: ServerLocale, english: string, depth = 0): string | null {
  if (english.length > LONGEST || (english.match(/[.!?;] /g)?.length ?? 0) >= MOST_SENTENCES) return null;
  if (!english.includes(" ")) return table.whole.has(withoutStop(english)) ? one(table, locale, english, depth) : null; // most often a code
  const said = inSentences(table, locale, english, depth) ?? behindField(table, locale, english);
  if (said !== null || !english.includes("; ")) return said;
  const checks = english.split("; ").map((part) => inSentences(table, locale, part, MOST_NESTED) ?? behindField(table, locale, part));
  return checks.includes(null) ? null : checks.join(semicolon(locale));
}

const SOURCES: Record<Exclude<ServerLocale, "en">, { sentences: Sentences; words: Words }> = { vi: { sentences: vi, words: vietnameseWords }, ar: { sentences: ar, words: arabicWords }, ko: { sentences: ko, words: koreanWords }, zh: { sentences: zh, words: chineseWords }, es: { sentences: es, words: spanishWords }, pt: { sentences: pt, words: portugueseWords }, fr: { sentences: fr, words: frenchWords }, ja: { sentences: ja, words: japaneseWords }, th: { sentences: th, words: thaiWords } };
const tables = new Map<ServerLocale, Table>();

/** The text in `locale`, or null when it has to stay English. */
export function translateFailure(locale: ServerLocale, english: string): string | null {
  if (locale === SOURCE_LOCALE) return null;
  let table = tables.get(locale);
  if (!table) { const { sentences, words } = SOURCES[locale as keyof typeof SOURCES]; tables.set(locale, table = compile(sentences, words)); }
  return translateWith(table, locale, english);
}

/** A moment as the database writes it ("until 2026-10-14T09:30:00+00:00"). A sentence says it as a date and a time. */
const TIMESTAMP = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:0\d|1\d|2[0-3]):?[0-5]\d)$/;
