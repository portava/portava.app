import { codeWords } from './codeWords.ts';
import { formatDuration } from './dateTime/formatters.ts';

const SHARING: Readonly<Record<string, string>> = {
  public: 'Public', approximate: 'Approximate', reveal_after_save: 'Save to Reveal',
  reveal_after_acceptance: 'Trip Members Only', protected: 'Protected',
};

/** "free" is a word and starts with a capital; "$$" stays as it is. */
export const gemPriceWords = (price: string): string => codeWords(price);

/** Who sees the exact place, in the words of the submit form's choices. */
export const gemSharingWords = (level: string): string => SHARING[level] ?? codeWords(level);

/** How long a layover has to be for this gem: "5 h", "1 h 30 min". */
export const gemLayoverWords = (minutes: number): string => formatDuration(minutes * 60);
