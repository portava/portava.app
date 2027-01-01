import { dayTime } from '../../lib/dateTime/dayTime.ts';

type Card = { activity: string | number; place: string; meeting: string; startsAt?: string; upcoming?: boolean };

/** An outing as the buttons under it name it: what, where and, while it is still to come, when. */
const facts = ({ activity, place, startsAt, upcoming }: Card) =>
  [String(activity), place, upcoming && startsAt && Number.isFinite(Date.parse(startsAt)) ? dayTime(startsAt) : ''].filter(Boolean).join(', ');

/** An outing on a page of outings that have no name but the place where one meets. */
export const datedOutingName = ({ meeting, startsAt }: Pick<Card, 'meeting' | 'startsAt'>) =>
  [meeting, startsAt && Number.isFinite(Date.parse(startsAt)) ? dayTime(startsAt) : ''].filter(Boolean).join(', ');

/** Two hosts can offer the same thing at the same place. Then the meeting point tells their outings apart. */
export function outingName<T extends Card>(card: T, all: readonly T[]): string {
  const name = facts(card);
  return all.some((other) => other !== card && facts(other) === name) ? `${name}, meeting at ${card.meeting}` : name;
}
