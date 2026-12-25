/**
 * Finished texts of ours that the code puts one behind the other. Most languages write a space there and end a sentence
 * with "."; Chinese writes "。" and no space, because its own signs are as wide as a letter and bring their space along.
 *
 * For whole sentences only. Pieces of ONE sentence belong into one message with placeholders.
 */
import { appLocale } from './core.ts';

const wide = (): boolean => appLocale() === 'zh';

/** What stands between two sentences, and in front of a remark in brackets: `${text}${sentenceGap()}${next}`. */
export const sentenceGap = (): string => (wide() ? '' : ' ');

/** The end of a sentence. */
export const fullStop = (): string => (wide() ? '。' : '.');

/** Sentences one behind the other, without the empty ones. In Chinese, one that came in English keeps the space behind its ".". */
export const joinSentences = (...sentences: readonly (string | null | undefined | false | 0)[]): string =>
  sentences.filter((one): one is string => !!one).reduce((said, next) => (said ? `${said}${/[.!?]$/.test(said) ? ' ' : sentenceGap()}${next}` : next), '');

/** The text with a full stop behind it, unless it has an end of its own. */
export const withStop = (text: string): string => (!text || /(?:[.!?…؟。！？]|[。！？][”’」』）]|[.!?…؟]\u2069)$/.test(text) ? text : `${text}${fullStop()}`);

/** "Reason: spam" */
export const labelled = (label: string, value: string | number): string => `${label}${wide() ? '：' : ': '}${value}`;

/** A remark behind a text: " (estimated)". The brackets of Chinese are wide and need no space. */
export const inBrackets = (remark: string | number): string => (wide() ? `（${remark}）` : ` (${remark})`);

/** A heading and the text below it, read out as two sentences: "Private. Only you see it." */
export const titleThen = (title: string, text: string): string => `${title}${fullStop()}${sentenceGap()}${text}`;

/** The comma between a place and the larger one around it: "Sơn Trà, Đà Nẵng". Things side by side are a list: formatList(). */
export const placeComma = (): string => (wide() ? '，' : ', ');
