/**
 * check:error-translations — every refusal a person can read exists in every language of the app.
 *
 * Collects the English sentences a failure answer can carry (lib/failureSentences.ts follows them back from the
 * places that send them, lib/sqlSentences.ts reads those the database functions answer), puts each through the server's own matcher (src/i18n/errors/translate.ts) and fails when
 *
 *   - a sentence written for a person has no translation. Add it to every folder of src/i18n/errors/, in the file of its
 *     area, with `{name}` for each value. The baseline lists the few that are allowed to stay English; it may only
 *     get shorter.
 *   - a sentence would be answered with another sentence's translation, its own words taken for a value.
 *   - a value is not of a kind that translate.ts knows. A word of ours, such as the state of a booking, would stand in
 *     English inside the translation: it needs a list in words.ts.
 *   - a translation belongs to no sentence any more, stands in one language only, is there twice or loses a value.
 *   - a file sends more texts than before that this check cannot follow back to where they were written.
 *
 * Which sentences are not for people is decided by rules in lib/failureSentences.ts: answers to the team or to
 * other servers, refusals the app never shows, and texts that name a field, a format or a rule of the code. A text
 * that begins with a small letter may be a note for us or not: translate it, or name it in the baseline's `notes`
 * when nobody but us reads it.
 *
 * Reads files only: no database, no network. Run: pnpm run check:error-translations
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PluralEntry } from "../i18n/index.js";
import { SERVER_LOCALES, SOURCE_LOCALE } from "../i18n/locale.js";
import { ar } from "../i18n/errors/ar/index.js";
import { words as arabicWords } from "../i18n/errors/ar/words.js"; import { ko } from "../i18n/errors/ko/index.js"; import { words as koreanWords } from "../i18n/errors/ko/words.js"; import { zh } from "../i18n/errors/zh/index.js"; import { words as chineseWords } from "../i18n/errors/zh/words.js"; import { es } from "../i18n/errors/es/index.js"; import { words as spanishWords } from "../i18n/errors/es/words.js"; import { pt } from "../i18n/errors/pt/index.js"; import { words as portugueseWords } from "../i18n/errors/pt/words.js"; import { fr } from "../i18n/errors/fr/index.js"; import { words as frenchWords } from "../i18n/errors/fr/words.js"; import { ja } from "../i18n/errors/ja/index.js"; import { words as japaneseWords } from "../i18n/errors/ja/words.js"; import { th } from "../i18n/errors/th/index.js"; import { words as thaiWords } from "../i18n/errors/th/words.js";
import { vi } from "../i18n/errors/vi/index.js";
import { libraries } from "../i18n/errors/vi/libraries.js";
import { words as vietnameseWords } from "../i18n/errors/vi/words.js"; import { extractSqlSentences } from "./lib/sqlSentences.js";
import { compile, listOf, NUMBERS, REFUSAL, translateWith, valuesIn, WRITTEN, type Sentences, type Words } from "../i18n/errors/translate.js";
import { extractFailureSentences, VALUE, type FailureSentence } from "./lib/failureSentences.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const BASELINE = path.resolve(here, "../../scripts/ERROR_TRANSLATIONS_BASELINE.json");

/** Values that only a developer can read (a flag's name, a library's detail): a translation may leave them out. */
const MAY_BE_LEFT_OUT = new Set(["detail", "flag"]);
/** The other values that are carried over as the server writes them: codes, ids, file types, lists of these, moments. No word of ours is one. */
const CARRIED_OVER = new Set([
  ...MAY_BE_LEFT_OUT, "action", "airport", "code", "command", "dates", "end", "hosts", "ids", "item", "reason", "scope", "section", "start", "time", "type", "types", "until", "values", "zone",
]);
/** What a value can look like where nothing says what it is: a number, a word, a few words. */
const SAMPLES = ["7", "sample", "Sample text"];
/** A name that somebody gave a place: also when it reads like a sentence of ours, it stays what it is. */
const A_NAME = "Trip not found. St. Louis";

const namesIn = (text: string) => new Set([...text.matchAll(/\{(\w+)\}/g)].map((found) => found[1]!));
const formsOf = (entry: string | PluralEntry) => (typeof entry === "string" ? [entry] : Object.values(entry));
const withoutStop = (text: string) => text.replace(/(?<!\.)\.$/, "");

export interface Verdict {
  problems: string[];
  /** Sentences for people that were looked at. */
  judged: number;
}

/** Entries of one table against those of another language, and each against its own English. */
function compared(tables: Readonly<Record<string, Sentences>>): string[] {
  const problems: string[] = [];
  const [first, ...others] = Object.keys(tables);
  for (const other of others) {
    for (const key of Object.keys(tables[first!]!)) if (!(key in tables[other]!)) problems.push(`"${key}" is translated for ${first} but not for ${other}`);
    for (const key of Object.keys(tables[other]!)) if (!(key in tables[first!]!)) problems.push(`"${key}" is translated for ${other} but not for ${first}`);
  }
  for (const [language, table] of Object.entries(tables)) {
    for (const [key, entry] of Object.entries(table)) {
      const wanted = [...namesIn(key)].filter((name) => !MAY_BE_LEFT_OUT.has(name));
      const forms = formsOf(entry);
      const said = namesIn(forms.join(" "));
      for (const name of wanted) if (!said.has(name)) problems.push(`${language}: "${key}" loses {${name}}`);
      for (const name of said) if (!namesIn(key).has(name)) problems.push(`${language}: "${key}" has {${name}}, which the English does not`);
      if (forms.some((form) => !form.trim())) problems.push(`${language}: "${key}" is empty`);
    }
  }
  return problems;
}

/** `words`: the lists of words.ts, by language. `notes`: texts with a small first letter that no person reads. */
export function judge(
  sentences: readonly FailureSentence[],
  languages: Readonly<Record<string, Sentences>>,
  baseline: readonly string[],
  fromLibraries: Sentences = {},
  words: Readonly<Record<string, Words>> = {},
  notes: readonly string[] = [],
): Verdict {
  const [first] = Object.keys(languages);
  const keys = Object.keys(languages[first!]!);
  const lists = words[first!] ?? {};
  const problems = compared(languages);
  const listNames = new Set(Object.values(words).flatMap((all) => Object.keys(all)));
  for (const list of listNames) {
    problems.push(...compared(Object.fromEntries(Object.entries(words).map(([language, all]) => [language, all[list] ?? {}]))).map((problem) => `words.ts, ${list}: ${problem}`));
    if (!keys.some((key) => [...namesIn(key)].some((name) => listOf(name) === list))) problems.push(`words.ts: no sentence has a value called {${list}}`);
  }
  for (const key of keys) for (const name of namesIn(key)) {
    if (NUMBERS.has(name) || WRITTEN.has(name) || name === REFUSAL || listNames.has(listOf(name)) || CARRIED_OVER.has(listOf(name))) continue;
    problems.push(`"${key}": what is {${name}}? A word of ours needs a list of that name in words.ts, a code a place in CARRIED_OVER, a number or something people write its own in translate.ts`);
  }

  // The real matcher, over a table that answers with the number of the entry and the values it took from the text.
  const same = (texts: Sentences): Sentences => Object.fromEntries(Object.keys(texts).map((text) => [text, text]));
  const numbered = compile(
    Object.fromEntries(keys.map((key, i) => [key, `«${[i, ...[...namesIn(key)].map((name) => `{${name}}`)].join("|")}»`])),
    Object.fromEntries(Object.entries(lists).map(([list, texts]) => [list, same(texts)])),
  );
  const refusal = `${keys.find((key) => key.includes(" ") && !key.includes("{")) ?? "No such refusal"}.`;
  const sampleOf = (name: string): string => (NUMBERS.has(name) ? "7" : WRITTEN.has(name) ? A_NAME : name === REFUSAL ? refusal : Object.keys(lists[listOf(name)] ?? {})[0]?.replace(/\{\w+\}/g, "sample") ?? "sample");
  const keyOf = new Map(keys.map((key) => [withoutStop(key).replace(/\{\w+\}/g, VALUE), key]));
  const SENTENCES = /(?<=[.!?]) |(?<=^\{\}) /;
  /** The text with a value in each hole that can stand there, by the keys its sentences have; null when they have none. */
  const withValues = (text: string): string | null => {
    const parts = text.split(SENTENCES);
    let known = false;
    const said: string[] = [];
    for (let from = 0, to = parts.length; from < parts.length; from = to, to = parts.length) {
      while (to > from + 1 && !keyOf.has(withoutStop(parts.slice(from, to).join(" ")))) to -= 1;
      const run = parts.slice(from, to).join(" "), key = keyOf.get(withoutStop(run));
      const names = key ? [...key.matchAll(/\{(\w+)\}/g)].map((found) => found[1]!) : [];
      known ||= names.length > 0;
      said.push(run.replaceAll(VALUE, () => sampleOf(names.shift() ?? "")));
    }
    return known ? said.join(" ") : null;
  };
  const isSample = (value: string) => SAMPLES.includes(value) || value === A_NAME || value === refusal || value.startsWith("«");

  const used = new Set<string>();
  const open = new Set(baseline), unread = new Set(notes);
  let judged = 0;
  for (const { text, audience, origins } of sentences) {
    const asked = [withValues(text), ...SAMPLES.map((sample) => text.replaceAll(VALUE, sample))].filter((one) => one !== null);
    const answer = asked.map((one) => translateWith(numbered, SOURCE_LOCALE, one)).find((found) => found !== null);
    for (const [, taken] of (answer ?? "").matchAll(/«(\d+(?:\|(?:«[^»]*»|[^«»])*)?)»/g)) {
      const [index, ...values] = taken!.split(/\|(?![^«]*»)/);
      const key = keys[Number(index)]!, names = [...namesIn(key)];
      used.add(key);
      // Words of the sentence itself inside a value: the entry was written for another sentence. A word of a list is one the entry knows, a code that is left out says nothing.
      const foreign = values.find((value, i) => !isSample(value) && !NUMBERS.has(names[i]!) && !lists[listOf(names[i]!)] && !(MAY_BE_LEFT_OUT.has(names[i]!) && /^[a-z]+(?:_?[A-Za-z][a-z]+)+$/.test(value)));
      if (foreign !== undefined) problems.push(`"${text}" (${origins[0]}) is answered with the translation of "${key}", taking "${foreign}" for a value`);
    }
    // A sentence that stays English as a whole still needs the entries of its parts, beside a value that is a refusal.
    if (answer === undefined) for (const part of text.split(SENTENCES)) { const key = keyOf.get(withoutStop(part)); if (key) used.add(key); }
    if (audience !== "person" && audience !== "diagnostic") continue;
    judged += 1;
    if (answer !== undefined) {
      if (open.delete(text)) problems.push(`"${text}" is translated now: take it out of the baseline`);
      if (unread.delete(text)) problems.push(`"${text}" is translated now: take it out of the baseline's notes`);
    } else if (!open.delete(text) && !(audience === "diagnostic" && unread.delete(text))) problems.push(`no translation for "${text}" (${origins.join(", ")})`);
  }
  for (const text of open) problems.push(`the baseline lists "${text}", which no route sends to people any more: take it out`);
  for (const text of unread) problems.push(`the baseline's notes list "${text}", which no route sends any more: take it out`);

  // "Request is already accepted" may be spelled out beside "Request is already {status}", whichever of the two was found.
  const piecesOf = (key: string) => ({ pieces: withoutStop(key).split(/\{\w+\}/) });
  const saysToo = (one: string, other: string) => namesIn(one).size > 0 && valuesIn(piecesOf(one), withoutStop(other)) !== null;
  for (const key of keys) {
    if (used.has(key) || key in fromLibraries || [...used].some((other) => saysToo(other, key) || saysToo(key, other))) continue;
    problems.push(`"${key}" is translated, but no route sends it any more`);
  }
  return { problems, judged };
}

/** `untraced` are places as "routes/trips.ts:120", `allowed` how many of them a file may have. */
export function judgeUntraced(untraced: readonly string[], allowed: Readonly<Record<string, number>>): string[] {
  const places = new Map<string, string[]>();
  for (const place of untraced) { const [file, line] = place.split(":") as [string, string]; places.set(file, [...(places.get(file) ?? []), line]); }
  const problems: string[] = [];
  for (const [file, lines] of places) {
    if (lines.length > (allowed[file] ?? 0)) problems.push(`${file}: ${lines.length} refusal(s) whose text this check cannot follow, ${allowed[file] ?? 0} allowed (lines ${lines.join(", ")}). Write the sentence where it is sent, or give what carries it a type`);
  }
  for (const [file, count] of Object.entries(allowed)) if ((places.get(file)?.length ?? 0) < count) problems.push(`${file}: ${places.get(file)?.length ?? 0} refusal(s) that cannot be followed, the baseline still says ${count}: lower it`);
  return problems;
}

/** Entries of the area files that the merged table lost, because a later file has the same sentence. */
function repeated(language: string): string[] {
  const folder = path.resolve(here, "../i18n/errors", language);
  const seen = new Map<string, string>();
  const problems: string[] = [];
  for (const [, area] of readFileSync(path.join(folder, "index.ts"), "utf8").matchAll(/from "\.\/(\w+)\.js"/g)) {
    for (const [, quoted] of readFileSync(path.join(folder, `${area}.ts`), "utf8").matchAll(/^ {2}("(?:[^"\\]|\\.)*"):/gm)) {
      const key = JSON.parse(quoted!) as string;
      if (seen.has(key)) problems.push(`${language}: "${key}" is in ${seen.get(key)}.ts and in ${area}.ts`);
      seen.set(key, area!);
    }
  }
  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const languages: Record<string, Sentences> = { vi, ar, ko, zh, es, pt, fr, ja, th };
  const missing = SERVER_LOCALES.filter((locale) => locale !== SOURCE_LOCALE && !(locale in languages));
  const { sentences: sent, files, senders, untraced } = extractFailureSentences(path.resolve(here, "..")), sentences = [...sent, ...extractSqlSentences(path.resolve(here, "../migrations"))];
  const { sentences: baseline, notes, untraced: allowed } = JSON.parse(readFileSync(BASELINE, "utf8")) as { sentences: string[]; notes: string[]; untraced: Record<string, number> };
  const { problems, judged } = judge(sentences, languages, baseline, libraries, { vi: vietnameseWords, ar: arabicWords, ko: koreanWords, zh: chineseWords, es: spanishWords, pt: portugueseWords, fr: frenchWords, ja: japaneseWords, th: thaiWords }, notes);
  problems.push(...judgeUntraced(untraced, allowed));
  for (const locale of missing) problems.push(`${locale} has no folder in src/i18n/errors`);
  for (const language of Object.keys(languages)) problems.push(...repeated(language));
  console.log(`check:error-translations — ${judged} sentence(s) for people checked, sent from ${senders} places in ${files} files; ${baseline.length} still in English only, ${notes.length} notes for us, ${untraced.length} place(s) that could not be followed`);
  if (problems.length) {
    console.error(`\n${problems.slice(0, 80).map((problem) => `  • ${problem}`).join("\n")}\n\n✘ check:error-translations: ${problems.length} problem(s). See the top of src/scripts/checkErrorTranslations.ts.`);
    process.exit(1);
  }
  console.log("✔ check:error-translations PASSED");
}
