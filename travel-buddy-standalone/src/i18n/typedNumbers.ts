/**
 * Numbers a person types. The keypad of a Vietnamese phone has a comma for the decimals ("12,5") and an Arabic
 * keyboard its own digits ("١٢٫٥"): parseFloat reads the first as 12 and the second as nothing.
 */
import { appLocale, phoneLocaleTag } from './core.ts';
import { LOCALES } from './locales.ts';

// Marks that change only the direction. They come along when a number is copied out of right-to-left text.
const DIRECTION_MARKS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** For codes, phone numbers and typed dates: the same text with the digits 0-9. */
export function latinDigits(text: string): string {
  return text.replace(DIRECTION_MARKS, '').replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (digit) => String(digit.charCodeAt(0) & 0xf));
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

/** The phone's own convention, not the app's: it decides which sign the keypad has. */
const phoneSign = (): string => decimalSign(phoneLocaleTag() ?? LOCALES[appLocale()].defaultTag);

/** For the text a number field starts with: 12.5 the way this phone's keypad writes it. What it gives is read back as the same number. */
export const asTyped = (value: number | string): string => String(value).replace('.', phoneSign());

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
 * number, or could be two different ones. One sign with three digits after it ("1.234") is read the way the phone
 * itself writes numbers; "12,5" can only be a decimal, on any phone.
 */
export function typedNumberText(typed: string): string | null {
  const text = latinDigits(typed).trim().replace(/\u060c/g, ',').replace(/[\s\u00a0\u202f]+/g, ' ').replace(/^\u2212/, '-').replace(/[’`]/g, "'");
  const [, minus, body] = /^([+-]?) ?([\d.,\u066b\u066c' ]*\d[.,\u066b]?)$/.exec(text) ?? [];
  if (body === undefined) return null;
  const last = body.search(/[.,\u066b][^.,\u066b]*$/);
  const sign = body[last];
  const [before, after] = last < 0 ? [body, ''] : [body.slice(0, last), body.slice(last + 1)];
  const others = before.replace(/\d/g, '');
  const thousands = last >= 0 && sign !== '\u066b' && /^\d{3}$/.test(after)
    && (others.includes(sign) || (others === '' && inGroups([before, after]) && sign !== phoneSign()));
  if (!thousands && others.includes(sign)) return null; // "1,2,3"
  const left = thousands ? whole(body) : whole(before === '' ? '0' : before);
  if (left === null || !/^\d*$/.test(thousands ? '' : after)) return null;
  const digits = left.replace(/^0+(?=\d)/, '');
  return `${minus === '-' ? '-' : ''}${digits}${thousands || after === '' ? '' : `.${after}`}`;
}

/** The typed number, or null when there is none or it is unclear. Never NaN. */
export function parseTypedNumber(typed: string | null | undefined): number | null {
  const text = typed ? typedNumberText(typed) : null;
  return text === null ? null : Number(text);
}

/** For ages, counts and minutes: the whole part, as parseInt() takes it, or null. */
export function parseTypedInteger(typed: string | null | undefined): number | null {
  const value = Math.trunc(parseTypedNumber(typed) ?? NaN);
  return Number.isSafeInteger(value) ? value : null;
}

/**
 * For a field whose text is checked with a pattern first: the typed number as code writes it ("12,5" is "12.5"). What
 * is no number comes back as it was typed, so that the check refuses it.
 */
export const plainNumber = (typed: string): string => typedNumberText(typed) ?? typed.trim();

/** A latitude or longitude. It has no thousands, so either sign stands before its decimals: "16.054", "16,054". */
export function parseTypedCoordinate(typed: string | null | undefined): number | null {
  const text = latinDigits(typed ?? '').trim().replace(/^\u2212/, '-').replace(/[,\u066b]/, '.');
  const found = /^[-+]?(?:\d+(?:\.\d+)?|\.\d+)/.exec(text); // what follows ("° N") does not count, as before
  return found ? Number(found[0]) : null;
}
