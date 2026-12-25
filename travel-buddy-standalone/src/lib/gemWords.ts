import { formatDuration } from './dateTime/formatters.ts';

const SHARING: Readonly<Record<string, string>> = {
  public: 'Public', approximate: 'Approximate', reveal_after_save: 'Save to Reveal',
  reveal_after_acceptance: 'Trip Members Only', protected: 'Protected',
};

const firstUp = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);

/** A gem's stored category as words: "local_secret" is "Local secret". */
export const gemCategoryWords = (category: string | null | undefined): string => firstUp((category ?? '').replace(/_/g, ' '));

/** "free" is a word and starts with a capital; "$$" stays as it is. */
export const gemPriceWords = (price: string): string => firstUp(price);

/** Who sees the exact place, in the words of the submit form's choices. */
export const gemSharingWords = (level: string): string => SHARING[level] ?? gemCategoryWords(level);

/** How long a layover has to be for this gem: "5 h", "1 h 30 min". */
export const gemLayoverWords = (minutes: number): string => formatDuration(minutes * 60);
