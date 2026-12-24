import { appLocale, codeLabel, codeText } from '../../i18n/index.ts';

const english = appLocale() === 'en';

/** English cards give every word a capital ("Street Food"). Vietnamese and Arabic do not write that way. */
export const CARD_CASE = english ? 'capitalize' : 'none';

/** A category or another code on such a card. Without the style above it brings its own first capital. */
export const cardCode = (code: string): string => (english ? codeText(code) : codeLabel(code));
