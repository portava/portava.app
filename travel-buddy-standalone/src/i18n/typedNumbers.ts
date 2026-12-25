/**
 * Numbers a person types. The keypad of a Vietnamese phone has a comma for the decimals ("12,5") and an Arabic
 * keyboard its own digits ("١٢٫٥"), as a Thai one has ("๑๒.๕"): parseFloat reads the first as 12 and the others as nothing.
 * Nor can it read the wide signs of a Chinese or Japanese keyboard ("１２．５").
 */
import { appLocale, intlLocale, phoneLocaleTag, tr } from './core.ts';
import { LOCALES } from './locales.ts';

// Marks that change only the direction. They come along when a number is copied out of right-to-left text.
const DIRECTION_MARKS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** For codes, phone numbers and typed dates: the same text with the digits 0-9, and "19:00" for the wide signs of a Chinese or Japanese keyboard, "１９：００". */
export function latinDigits(text: string): string {
  return text.replace(DIRECTION_MARKS, '').replace(/[\u0660-\u0669\u06f0-\u06f9\u0e50-\u0e59]/g, (digit) => String(digit.charCodeAt(0) & 0xf)).replace(/[\uff01-\uff5e]/g, (wide) => String.fromCharCode(wide.charCodeAt(0) - 0xfee0)).replace(/\u3000/g, ' ');
}

const signs = new Map<string, string>();
/** "." or ",": what a regional format writes before the decimals. */
export function decimalSign(tag: string): string {
  let sign = signs.get(tag);
  if (sign === undefined) {
    try { sign = /1(.)5/.exec(latinDigits((1.5).toLocaleString(tag)))?.[1]; } catch { /* a tag Intl does not know */ }
    signs.set(tag, sign = sign === ',' ? ',' : '.');
  }
  return sign;
}

let keypadSign: string | null = null;
/** The decimal sign in the phone's own settings; null when it does not say. For boot.ts and tests. */
export function setPhoneDecimalSign(sign: string | null): void { keypadSign = sign === '.' || sign === ',' ? sign : null; }

/** The phone's own convention, not the app's: it decides which sign the keypad has. */
const phoneSign = (): string => keypadSign ?? decimalSign(phoneLocaleTag() ?? LOCALES[appLocale()].defaultTag);

/**
 * For the text a number field starts with: 12.5 the way this phone's keypad writes it. What it gives is read back as the
 * same number. `decimals` are those of the field; a stored number with more of them is rounded to what the field can hold.
 */
export function asTyped(value: number | string, decimals = Infinity): string {
  const stored = (String(value).split('.')[1] ?? '').length > decimals ? Number(value).toFixed(decimals) : String(value);
  const text = stored.replace('.', phoneSign());
  return /^-?\d{1,3}[.,]\d{3}$/.test(text) && typedNumberText(text, decimals) === null ? `${text}0` : text; // "1,250" may be thousands, "1,2500" not
}

/** "1 234 567", "1.234.567" and the Indian "12,34,567"; not "1.2.3". */
const inGroups = (parts: string[]): boolean =>
  /^\d{1,3}$/.test(parts[0]) && parts[0] !== '0' && /^\d{3}$/.test(parts[parts.length - 1])
  && (parts.slice(1, -1).every((p) => /^\d{3}$/.test(p)) || (parts[0].length < 3 && parts.slice(1, -1).every((p) => /^\d{2}$/.test(p))));

/** The whole part without its separators, or null when they do not stand between thousands. */
function whole(text: string): string | null {
  const signs = new Set(text.replace(/\d/g, ''));
  if (signs.size === 0) return text;
  const parts = signs.size === 1 ? text.split([...signs][0]) : [];
  return parts.length > 1 && inGroups(parts) ? parts.join('') : null;
}

/**
 * What was typed, as code writes a number: "12,5" and "١٢٫٥" are "12.5", "1.234,50" is "1234.50". Null when it is no
 * number, when it could be two different ones, and when the field cannot hold it.
 *
 * `decimals` says how many the field can hold: 0 for people, years and minutes, 2 for dollars, 0 for dong, 3 for Kuwaiti
 * dinars. It decides what one sign with three digits behind it means: "2.500" and "2,500" are 2500 people and 2500
 * dollars on every phone. Only where three decimals are possible do the signs count, and there the phone and the app
 * must agree: with the app in English on a German phone, "1.250" dinars may be either.
 */
export function typedNumberText(typed: string, decimals: number): string | null {
  const text = latinDigits(typed).trim().replace(/\u060c/g, ',').replace(/\u3002/g, '.').replace(/[\s\u00a0\u202f]+/g, ' ').replace(/^\u2212/, '-').replace(/[’`]/g, "'");
  const [, minus, body] = /^([+-]?) ?([\d.,\u066b\u066c' ]*\d[.,\u066b]?)$/.exec(text) ?? [];
  if (body === undefined) return null;
  const last = body.search(/[.,\u066b][^.,\u066b]*$/);
  const sign = body[last];
  const [before, after] = last < 0 ? [body, ''] : [body.slice(0, last), body.slice(last + 1)];
  const others = before.replace(/\d/g, '');
  const three = last >= 0 && sign !== '\u066b' && /^\d{3}$/.test(after);
  let thousands = three && others.includes(sign);
  if (three && others === '' && inGroups([before, after])) {
    thousands = decimals < 3 || sign !== phoneSign();
    if (decimals >= 3 && thousands !== (sign !== decimalSign(intlLocale()))) return null;
  }
  if (!thousands && others.includes(sign)) return null; // "1,2,3"
  const left = thousands ? whole(body) : whole(before === '' ? '0' : before);
  if (left === null || !/^\d*$/.test(thousands ? '' : after)) return null;
  if (!thousands && /[1-9]/.test(after.slice(decimals))) return null; // half a person, a tenth of a cent
  const digits = left.replace(/^0+(?=\d)/, ''), fraction = thousands ? '' : after.slice(0, decimals);
  return `${minus === '-' ? '-' : ''}${digits}${fraction === '' ? '' : `.${fraction}`}`;
}

/** The typed number, or null when there is none, it is unclear or the field cannot hold it. Never NaN. For `decimals` see above. */
export function parseTypedNumber(typed: string | null | undefined, decimals: number): number | null {
  const text = typed ? typedNumberText(typed, decimals) : null;
  return text === null ? null : Number(text);
}

/** For ages, counts and minutes: a whole number, or null. */
export function parseTypedInteger(typed: string | null | undefined): number | null {
  const value = parseTypedNumber(typed, 0);
  return Number.isSafeInteger(value) ? value : null;
}

/** For a field that is a lower limit, before it is read: there "18+" means 18, and the app writes it so itself. */
export const lowerLimit = (typed: string): string => typed.replace(/(\S)\s*\+\s*$/, '$1');

/** "Min age: enter a number such as 20." `field` is its name on the screen, `decimals` how many it can hold. */
export function numberNeeded(field: string, decimals = 0): string {
  const example = decimals === 0 ? '20' : asTyped(decimals < 3 ? (12.5).toFixed(decimals) : '1250.500', decimals);
  return tr('common.enterNumberSuchAs', { field, example });
}

/** A field of a form: its name on the screen, what stands in it, and how many decimals it can hold (none when left out). */
export type NumberField = readonly [label: string, typed: string | null | undefined, decimals?: number];
/**
 * What to tell the person about the first of these fields whose text is no number it can hold, or one below zero; null
 * when all are fine. An empty field is fine here. A form asks this before it saves: what parseTyped...() cannot read is
 * null, like an empty field, and an age limit or a price that somebody typed must not be left out or saved as nothing.
 */
export function numberProblem(...fields: NumberField[]): string | null {
  const wrong = fields.find(([, typed, decimals = 0]) => typed?.trim()
    && ((decimals === 0 ? parseTypedInteger(typed) : parseTypedNumber(typed, decimals)) ?? -1) < 0);
  return wrong ? numberNeeded(wrong[0], wrong[2]) : null;
}

/**
 * For a field whose text is checked with a pattern first: the typed number as code writes it ("12,5" is "12.5"), and ''
 * for an empty field. What is no number, or none this field can hold, is "NaN", so that the check refuses it.
 */
export const plainNumber = (typed: string, decimals: number): string => (typed.trim() === '' ? '' : typedNumberText(typed, decimals) ?? 'NaN');

/**
 * A latitude or longitude. It has no thousands, so either sign stands before its decimals: "16.054", "16,054". South and
 * west may be written behind it: "33.96° S" is -33.96, and in Spanish, Portuguese and French west is "O", in Portuguese east "L". Null for everything else, such as degrees with minutes.
 */
export function parseTypedCoordinate(typed: string | number | null | undefined): number | null {
  const text = latinDigits(String(typed ?? '')).trim().replace(/^\u2212/, '-').replace(/[,\u066b]/, '.').replace(/O$/i, (west) => (/^(es|pt|fr)$/.test(appLocale()) ? 'W' : west)).replace(/L$/i, (east) => (appLocale() === 'pt' ? 'E' : east));
  const [, sign, digits, side] = /^([-+]?)(\d+(?:\.\d*)?|\.\d+)\s*°?\s*([NESW]?)$/i.exec(text) ?? [];
  if (digits === undefined || (sign && side)) return null;
  return Number(digits) * (sign === '-' || /[SW]/i.test(side) ? -1 : 1);
}
