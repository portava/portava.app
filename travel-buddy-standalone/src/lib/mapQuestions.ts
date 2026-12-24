/** The questions that the map offers for Compass. What is asked is the same in every language; only the label is translated. */
import { tr } from '../i18n/index.ts';

export const MAP_QUESTIONS: readonly { question: string; label: string }[] = [
  { question: 'Live events near me', label: tr('compass.liveEventsNearMe') }, // i18n-ignore: what is asked
  { question: 'Find a Buddy', label: tr('compass.findABuddy') }, // i18n-ignore: what is asked
  { question: 'Where are my friends?', label: tr('compass.whereAreMyFriends') }, // i18n-ignore: what is asked
  { question: 'Hidden gems nearby', label: tr('compass.hiddenGemsNearby') }, // i18n-ignore: what is asked
  { question: 'Trips this weekend', label: tr('compass.tripsThisWeekend') }, // i18n-ignore: what is asked
];

/** What to ask for the words on the screen: the question behind a suggestion, or what the person typed. */
export const questionToAsk = (shown: string): string => MAP_QUESTIONS.find(({ label }) => label === shown)?.question ?? shown;
