import { tr } from '../../../i18n/index.ts';

/**
 * Words of ours inside a message that everybody in the chat reads. They are stored in English whatever language the
 * sender uses, and each reader's app says them in its own language.
 */
export const OWN_WORDS = {
  imOk: "I'm OK", // i18n-ignore: stored with the message
  needHelp: 'I need help', // i18n-ignore: stored with the message
  rideBack: 'Share a ride back', // i18n-ignore: stored with the message
} as const;
/** The title of a proposal to meet at a place that somebody shared. */
export const meetAtTitle = (place: string): string => `Meet at ${place}`; // i18n-ignore: stored with the message

/** Such a label or title in the reader's language. What somebody wrote themselves comes back as it is. */
export function ownWords<T extends string | null | undefined>(stored: T): T | string {
  if (stored === OWN_WORDS.imOk) return tr('telegraph.imOk');
  if (stored === OWN_WORDS.needHelp) return tr('telegraph.iNeedHelp');
  if (stored === OWN_WORDS.rideBack) return tr('telegraph.shareARideBack');
  const place = /^Meet at ([\s\S]+)$/.exec(stored ?? '')?.[1];
  return place ? tr('telegraph.meetAt', { place }) : stored;
}
