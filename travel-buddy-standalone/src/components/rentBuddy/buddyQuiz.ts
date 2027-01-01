/** The five questions of Match Me, and what the server gets from the answers. */
import type { MatchPreferences } from '../../services/rentABuddy.ts';

export const QUIZ_STEPS = [
  {
    id: 'language',
    q: 'Do you need a Buddy who speaks your language?',
    options: ['Yes, essential', 'Nice to have', 'Not important'],
  },
  {
    id: 'budget',
    q: 'What’s your hourly budget?',
    options: ['Under $20/hr', '$20–$40/hr', '$40–$70/hr', 'Flexible'],
  },
  {
    id: 'group',
    q: 'How many people are in your group?',
    options: ['Just me', '2 people', '3–5 people', '6+ people'],
  },
  {
    id: 'vibe',
    q: 'What kind of experience are you looking for?',
    options: ['Low-key & chill', 'Active & packed', 'Cultural & educational', 'Social & lively'],
  },
  {
    id: 'setting',
    q: 'Preferred meetup style?',
    options: ['Fully public only', 'Public start, flexible', "Buddy's preference is fine"],
  },
] as const;

/** An answer is stored as it was written from the start, so the words on the page change here and not in the answer. */
export const answerWords = (answer: string): string => answer.replace(/–/g, ' to ').replace(/&/g, 'and').replace(/'/g, '’');

/** Quiz answers -> the backend's MatchPreferences shape, plus the raw Q&A for editing/reference. */
export function preferencesFromQuiz(answers: readonly string[]): MatchPreferences {
  const [languageAns, budgetAns, groupAns, vibeAns, settingAns] = answers;
  const budgetMinUsd =
    budgetAns === '$20–$40/hr' ? 20 : budgetAns === '$40–$70/hr' ? 40 : undefined;
  const budgetMaxUsd =
    budgetAns === 'Under $20/hr' ? 20 : budgetAns === '$20–$40/hr' ? 40 : budgetAns === '$40–$70/hr' ? 70 : undefined;
  const groupSize =
    groupAns === '2 people' ? 2 : groupAns === '3–5 people' ? 4 : groupAns === '6+ people' ? 6 : 1;
  const rawAnswers: Record<string, string> = {};
  QUIZ_STEPS.forEach((step, i) => { if (answers[i]) rawAnswers[step.id] = answers[i]!; });
  return {
    vibe: vibeAns ?? null,
    budgetMinUsd,
    budgetMaxUsd,
    groupSize,
    publicOnly: settingAns === 'Fully public only',
    safetyPrefs: { languageRequired: languageAns === 'Yes, essential' },
    rawAnswers,
  };
}

/** How many come along, for an appointment. A group of three or more is asked for there. */
export const partyOf = (answers: readonly string[]): string => (answers[2] === 'Just me' ? '1' : answers[2] === '2 people' ? '2' : '');
