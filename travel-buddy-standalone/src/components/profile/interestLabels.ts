/** The words for the interests a traveler can choose. A value without one is shown as it is stored, with a capital. */
const INTEREST_LABEL: Record<string, string> = {
  nightlife: 'Nightlife', food: 'Food', beach: 'Beach', luxury: 'Luxury',
  culture: 'Culture', adventure: 'Adventure', wellness: 'Wellness',
  photography: 'Photography', backpacking: 'Backpacking', shopping: 'Shopping',
  business: 'Business', dating: 'Social', events: 'Events',
};

/** A stored value may be all small letters. In a list of answers every one of them begins with a capital. */
export const capital = (word: string): string => word.charAt(0).toLocaleUpperCase() + word.slice(1);

export const interestWord = (interest: string): string => INTEREST_LABEL[interest] ?? capital(interest);
