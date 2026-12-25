/**
 * Values one after another in a line of data: "Grab · walk · 12 min" and "Ana, Ben, Chi". A sentence, which wants an
 * "and" before the last one, uses formatList(). English and Vietnamese just join them. In Arabic each value keeps its
 * own direction and the line runs from the right, or two Latin names beside each other would change places.
 */
import { appLocale, dash, isolate, isRTL, listComma, listSemicolon } from '../i18n/index.ts'; import { beginsWithSign } from './signNames.ts';

const RTL_MARK = '\u200F';
const joined = (values: readonly string[], sign: string): string =>
  isRTL() && values.length > 1 ? `${RTL_MARK}${values.map(isolate).join(sign)}` : values.join(sign);

/** "Grab · walk · 12 min". What is empty or missing is left out. */
export const dotted = (...facts: (string | false | null | undefined)[]): string =>
  joined(facts.filter((fact): fact is string => !!fact), ' · ');

/** "24 Dec, 18:05 – 25 Dec, 09:30" */
export const fromTo = (from: string, to: string, dash = ' – '): string => joined([from, to], dash);

/** "Ana, Ben, Chi" */
export const commaList = (names: readonly string[]): string => joined(names, listComma());

/** "the deadline has passed; every option was ruled out" */
export const clauses = (parts: readonly string[]): string => joined(parts, listSemicolon());

/** "Maria", for "Hosted by Maria". Only in English: the first word of a Vietnamese name is the family's, as in 김 민준 in every language. */
export const firstName = (name: string): string => (appLocale() === 'en' && !beginsWithSign(name) ? name.split(' ')[0]! : name);

/** A name with a remark: "North gate — by the kiosk". A missing remark leaves the name alone. */
export const withNote = (name: string, note: string | null | undefined): string => (note ? joined([name, note], dash()) : name);
