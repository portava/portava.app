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
 */
import { en } from "./catalogs/en/index.js";
import { SOURCE_LOCALE, tr, type MessageKey, type MessageParams, type PluralEntry, type ServerLocale } from "./index.js";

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
        if (i % 2 === 0) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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

/** `value` can put a value of the text into the reader's language too, such as a kind of place inside a sentence. */
export function storedText(
  locale: ServerLocale, namespace: string, english: string, value: (name: string, english: string) => string = (_name, text) => text,
): string {
  if (locale === SOURCE_LOCALE) return english;
  for (const { key, pattern, names, count } of shapesOf(namespace)) {
    const match = pattern.exec(english);
    if (!match) continue;
    const params: MessageParams = count === undefined ? {} : { count };
    names.forEach((name, i) => { params[name] = name === "count" ? Number(match[i + 1]) : value(name, match[i + 1]!); });
    return tr(locale, key, params);
  }
  return english;
}

/**
 * The same for a paragraph that was put together from several messages with a space between them. It is read message by
 * message from the front; from the first words that are not one of them, the rest comes back as it is.
 */
export function storedSentences(
  locale: ServerLocale, namespace: string, english: string, value: (name: string, english: string) => string = (_name, text) => text,
): string {
  if (locale === SOURCE_LOCALE) return english;
  const translated: string[] = [];
  let rest = english;
  while (rest) {
    const start = shapesOf(namespace).map(({ pattern }) => new RegExp(`${pattern.source.slice(0, -1)}(?= |$)`, "s").exec(rest)?.[0]).find((found) => found);
    if (!start) return [...translated, rest].join(" ");
    translated.push(storedText(locale, namespace, start, value));
    rest = rest.slice(start.length).trimStart();
  }
  return translated.join(" ");
}
