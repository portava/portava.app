/** Codes from the server that English shows the way they come ("in_progress"). The other languages have words for them. */
import { appLocale, codeLabel, codeText } from '../i18n/index.ts';

export const shownCode = (code: string): string => (appLocale() === 'en' ? code : codeText(code));
/** For the start of a line. */
export const shownCodeLabel = (code: string): string => (appLocale() === 'en' ? code : codeLabel(code));
