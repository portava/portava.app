import { codeLabel } from '../i18n/index.ts';
/**
 * A stored code as words: "local_secret" is "Local secret", "restaurant" is "Restaurant".
 * Words that already are words ("Live music") stay as they are. In another language both are looked up.
 */
export const codeWords = (code: string | null | undefined): string => codeLabel((code ?? '').trim());
