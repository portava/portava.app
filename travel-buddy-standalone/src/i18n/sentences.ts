/**
 * Finished texts of ours that the code puts one behind the other. Most languages write a space there and end a sentence
 * with "."; Chinese and Japanese write "。" and no space, because their signs are wide and bring it along. Thai has no "." at all.
 *
 * For whole sentences only. Pieces of ONE sentence belong into one message with placeholders.
 */
import { appLocale } from './core.ts';

const wide = (): boolean => appLocale() === 'zh' || appLocale() === 'ja';

/** What stands between two sentences, and in front of a remark in brackets: `${text}${sentenceGap()}${next}`. */
export const sentenceGap = (): string => (wide() ? '' : ' ');

/** The end of a sentence. Nothing in Thai, where the space in front of the next one ends it. */
export const fullStop = (): string => (wide() ? '。' : appLocale() === 'th' ? '' : '.');

/** Sentences one behind the other, without the empty ones. In Chinese and Japanese, one that came in English keeps the space behind its ".". */
export const joinSentences = (...sentences: readonly (string | null | undefined | false | 0)[]): string =>
  sentences.filter((one): one is string => !!one).reduce((said, next) => (said ? `${said}${/[.!?]$/.test(said) ? ' ' : sentenceGap()}${next}` : next), '');

/** The text with a full stop behind it, unless it has an end of its own. */
export const withStop = (text: string): string => (!text || /(?:[.!?…؟。！？]|[。！？][”’」』）]|[.!?…؟]\u2069)$/.test(text) ? text : `${text}${fullStop()}`);

/** "Reason: spam". French has a space in front of ":", where no line may end. */
export const labelled = (label: string, value: string | number): string => `${label}${wide() ? '：' : appLocale() === 'fr' ? '\u00a0: ' : ': '}${value}`;

/** A remark behind a text: " (estimated)". The brackets of Chinese and Japanese are wide and need no space. */
export const inBrackets = (remark: string | number): string => (wide() ? `（${remark}）` : ` (${remark})`);

/** A heading and the text below it, read out as two sentences: "Private. Only you see it." */
export const titleThen = (title: string, text: string): string => `${title}${fullStop()}${sentenceGap()}${text}`;

/** The comma between a place and the larger one around it: "Sơn Trà, Đà Nẵng". Things side by side are a list: formatList(). */
export const placeComma = (): string => (appLocale() === 'zh' ? '，' : appLocale() === 'ja' ? '、' : ', ');

/** The comma between things side by side, behind a label or in a row of data: "SIM card, night market". */
export const listComma = (): string => (appLocale() === 'ar' ? '، ' : wide() ? '、' : ', ');

/** Between things that have commas of their own: "Sun, 18:00; Mon, 19:00". */
export const listSemicolon = (): string => ({ ar: '؛ ', zh: '；', ja: '／', fr: '\u00a0; ' }[appLocale() as string] ?? '; ');

/** Between a text and what is said about it: "Checked bags — you collect them". Where a dash is not written so, a colon. */
export const dash = (): string => (['en', 'vi', 'ar'].includes(appLocale()) ? ' — ' : labelled('', ''));
