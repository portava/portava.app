import { codeWords } from './codeWords.ts';
import { formatDuration } from './dateTime/formatters.ts'; import { tr } from '../i18n/index.ts';

const SHARING: Readonly<Record<string, string>> = {
  public: tr('common.public'), approximate: tr('gems.approximate'), reveal_after_save: tr('gems.saveToReveal'),
  reveal_after_acceptance: tr('gems.tripMembersOnly'), protected: tr('gems.protected'),
};

/** "free" is a word and starts with a capital; "$$" stays as it is. */
export const gemPriceWords = (price: string): string => (price === 'free' ? tr('gems.free') : codeWords(price));

/** Who sees the exact place, in the words of the submit form's choices. */
export const gemSharingWords = (level: string): string => SHARING[level] ?? codeWords(level);

/** How long a layover has to be for this gem: "5 h", "1 h 30 min". */
export const gemLayoverWords = (minutes: number): string => formatDuration(minutes * 60);
