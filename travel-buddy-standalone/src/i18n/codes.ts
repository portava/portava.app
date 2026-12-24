import { messageTemplate } from './core.ts';

/**
 * Words for a code the server sends, such as a status, a category or a reason: codeText('in_review') is
 * "in review". The list of codes is open, because a newer server may send one this version has never heard of:
 * that one is shown as its own words in English instead of nothing. Codes with a translation stand in the
 * `codes` language file under their own name.
 *
 * Only for codes. Text that people wrote, names and time zones are not looked up here.
 */
export function codeText(code: string): string {
  const key = code.trim().replace(/\W+/g, '_').toLowerCase();
  const known = messageTemplate(`codes.${key}`, undefined);
  return known === `codes.${key}` ? code.replace(/_/g, ' ') : known;
}

/** codeText for the start of a line or a label. */
export function codeLabel(code: string): string {
  const text = codeText(code);
  return text.charAt(0).toLocaleUpperCase() + text.slice(1);
}
