/**
 * Our own texts that are stored or cached in English and shown later, to a reader of any language.
 *
 *   write   label: tr("en", "compassFactor.closeToYou")          what the row has always held
 *   read    storedText(locale, "compassFactor", row.label)       the same message in the reader's language
 *
 * The English text is the stable key of such a row, also of rows written long before there were languages. It is
 * found again among the messages of one namespace, its values are read back out of it, and the same message is
 * written in the reader's language. Anything that is not one of these messages, such as a name somebody typed,
 * comes back as it is.
 *
 * The app had another name until the end of 2026. A row written before that still holds it: it is recognised, and every
 * reader, the English one too, reads the name of today in it.
 */
import { en } from "./catalogs/en/index.js";
import { SOURCE_LOCALE, tr, type MessageKey, type MessageParams, type PluralEntry, type ServerLocale } from "./index.js"; import { sentences } from "./format.js"; import { orFormerName, withTodaysName } from "./formerName.js";

interface Shape { key: MessageKey; pattern: RegExp; names: string[]; count: number | undefined }

const shapesByNamespace = new Map<string, Shape[]>();
const COUNT_OF_FORM: Record<string, number> = { zero: 0, one: 1, two: 2 };
/** Values with a fixed look. "Dinner at Mai's at 18:00" would otherwise give the sentence two readings. */
const VALUES: Record<string, string> = { count: "(\\d+)", time: "(\\d{1,2}:\\d{2}|\\?)", year: "(\\d{4})" };

function shapesOf(namespace: string): Shape[] {
  const known = shapesByNamespace.get(namespace);
  if (known) return known;
  const found: (Shape & { literal: number })[] = [];
  const messages = (en as unknown as Record<string, Record<string, string | PluralEntry>>)[namespace] ?? {};
  for (const [name, entry] of Object.entries(messages)) {
    for (const [form, template] of typeof entry === "string" ? [["", entry]] : Object.entries(entry)) {
      const names: string[] = [];
      const source = template!.split(/\{(\w+)\}/).map((part, i) => {
        if (i % 2 === 0) return orFormerName(part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        names.push(part);
        return VALUES[part] ?? "(.+?)";
      }).join("");
      found.push({
        key: `${namespace}.${name}` as MessageKey, pattern: new RegExp(`^${source}$`, "s"), names,
        count: names.includes("count") ? undefined : COUNT_OF_FORM[form!], literal: template!.replace(/\{\w+\}/g, "").length,
      });
    }
  }
  // The message with the most words of its own first, so "{place}" cannot take a text another message describes better.
  found.sort((a, b) => b.literal - a.literal);
  shapesByNamespace.set(namespace, found);
  return found;
}

/** For an English reader: the text as it is stored, but for a former name of the app in our own words. */
function inEnglish(namespace: string, english: string): string {
  const today = withTodaysName(english);
  if (today === english) return english;
  const shape = shapesOf(namespace).find(({ pattern }) => pattern.test(english));
  if (!shape) return english;
  // What stands between our words may be what a person wrote, and stays.
  const values = shape.pattern.exec(english)!.slice(1);
  return tr(SOURCE_LOCALE, shape.key, { ...(shape.count === undefined ? {} : { count: shape.count }), ...Object.fromEntries(shape.names.map((name, i) => [name, name === "count" ? Number(values[i]) : values[i]!])) });
}

/** `value` can put a value of the text into the reader's language too, such as a kind of place inside a sentence. */
export function storedText(
  locale: ServerLocale, namespace: string, english: string, value: (name: string, english: string) => string = (_name, text) => text,
): string {
  if (locale === SOURCE_LOCALE) return inEnglish(namespace, english);
  for (const { key, pattern, names, count } of shapesOf(namespace)) {
    const match = pattern.exec(english);
    if (!match) continue;
    const params: MessageParams = count === undefined ? {} : { count };
    names.forEach((name, i) => { params[name] = name === "count" ? Number(match[i + 1]) : value(name, match[i + 1]!); });
    return tr(locale, key, params);
  }
  return english;
}

/** How many characters storedSentences() may hold against the messages, all its attempts together. */
export const MOST_LOOKED_AT = 20_000;

/** Where a sentence can end: behind its stop and a quotation mark, before a space or the end. */
const SENTENCE_ENDS = /[.!?:…]["”’»)]*(?= |$)/g;

/**
 * The same for a paragraph that was put together from several messages with a space between them. A name in it can have
 * a full stop of its own ("Starting from Hotel A. Da Nang."), so the paragraph is cut where all of its parts are
 * messages; the shortest are tried first. Where no such cut exists, a part that is none of them comes back as it is.
 * A text that would take too much looking, which none of ours does, comes back in English: a person may have written it.
 */
export function storedSentences(
  locale: ServerLocale, namespace: string, english: string, value: (name: string, english: string) => string = (_name, text) => text,
): string {
  if (locale === SOURCE_LOCALE) return inEnglish(namespace, english);
  const ends = [...new Set([...[...english.matchAll(SENTENCE_ENDS)].map((end) => end.index! + end[0].length), english.length])];
  let looked = 0;
  const message = (from: number, to: number): string | null => {
    if ((looked += to - from) > MOST_LOOKED_AT) return null;
    const text = english.slice(from, to);
    return shapesOf(namespace).some(({ pattern }) => pattern.test(text)) ? storedText(locale, namespace, text, value) : null;
  };
  // Every start is looked at once: whether the rest behind it can be cut does not depend on how we came there.
  const hopeless = new Set<number>();
  const cut = (from: number): string[] | null => {
    if (from >= english.length) return [];
    if (hopeless.has(from)) return null;
    for (const to of ends) {
      const own = to > from ? message(from, to) : null;
      const rest = own === null ? null : cut(to + 1);
      if (rest) return [own!, ...rest];
    }
    hopeless.add(from);
    return null;
  };
  const whole = cut(0);
  if (whole) return sentences(locale, whole);
  if (looked > MOST_LOOKED_AT) return english;
  const parts: string[] = [];
  for (let from = 0; from < english.length;) {
    const later = ends.filter((to) => to > from);
    const to = later.find((end) => message(from, end) !== null) ?? later[0]!;
    parts.push(message(from, to) ?? english.slice(from, to));
    from = to + 1;
  }
  return looked > MOST_LOOKED_AT ? english : sentences(locale, parts);
}
