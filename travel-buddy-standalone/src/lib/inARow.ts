import { appLocale, formatList } from '../i18n/index.ts';

/** Names in a row inside a sentence. English puts only commas between them here ("police, fire"); the others say "and". */
export const inARow = (names: readonly string[]): string => (appLocale() === 'en' ? names.join(', ') : formatList(names));
