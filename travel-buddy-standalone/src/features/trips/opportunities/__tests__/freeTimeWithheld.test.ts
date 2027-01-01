/**
 * An empty list of free time is "none" only when every repeating plan of the trip was counted in. The answers are the
 * ones of the server's TripRoutineContext.ts, and the rule is its hasCompleteRoutineCoverage.
 * Run: node --import tsx/esm --test src/features/trips/opportunities/__tests__/freeTimeWithheld.test.ts
 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { freeTimeWithheld, noFreeTimeMeans, NO_FREE_TIME } from '../freeTimeWithheld.ts';

const rules = { status: 'ok', items: [] };
const expansion = { truncated: false, inactiveRuleIds: [], rejected: [], horizonDays: 9 };
const routine = (over: object = {}) => ({ rules, summary: null, occurrences: [], expansion, horizonRefused: null, reading: '', ...over });

for (const [name, answer, means] of [
  ['all repeating plans were counted in', routine(), null],
  ['the trip has repeating plans, and none of them falls into it', routine({ rules: { status: 'ok', items: [{ id: 'r1' }] }, expansion: { ...expansion, inactiveRuleIds: ['r1'] } }), null],
  ['an older server says nothing about them', undefined, null],
  ['they could not be read', routine({ rules: { status: 'unread', reason: 'timeout' }, expansion: null }), 'unread'],
  ['this server has no place for them', routine({ rules: { status: 'no_source', reason: 'no table' }, expansion: null }), 'incomplete'],
  ['there were too many, and the list was cut off', routine({ expansion: { ...expansion, truncated: true } }), 'incomplete'],
  ['one of them was rejected', routine({ expansion: { ...expansion, rejected: [{ ruleId: 'r1', reason: 'BAD_TIMEZONE' }] } }), 'incomplete'],
  ['the trip is too long to work them out', routine({ expansion: null, horizonRefused: 'a recurrence horizon of 200 days exceeds the 120-day maximum' }), 'incomplete'],
  ['the answer has another shape', { rules: {} }, 'incomplete'],
  ['a status that nobody here knows', routine({ rules: { status: 'later' } }), 'incomplete'],
] as const) it(`${name}: ${means ?? 'an empty list means none'}`, () => { assert.equal(freeTimeWithheld(answer), means); });

const now = Date.parse('2026-12-31T23:30:00Z'), until = (endsAt: string) => ({ windows: [{ endsAt }], withheld: null });
for (const [name, free, means] of [
  ['the free time was read, and there is none', { windows: [], withheld: null }, 'none'],
  ['all of it is over', until('2026-12-31T23:30:00Z'), 'none'],
  ['it could not be read', null, 'unknown'],
  ['it was kept back', { windows: [], withheld: 'unread' }, 'withheld'],
  ['it was kept back for good', { windows: [], withheld: 'incomplete' }, 'withheld'],
  ['some of it is still ahead, after midnight', until('2027-01-01T00:30:00Z'), 'unknown'],
  ['nobody can read when it ends', until('soon'), 'unknown'],
] as const) it(`"I'm bored" found no free time, and ${name}: ${means}`, () => { assert.equal(noFreeTimeMeans(free, now), means); });

it('only one of the three says that there is none', () => {
  assert.match(NO_FREE_TIME.none, /^No free time was found/);
  for (const words of [NO_FREE_TIME.withheld, NO_FREE_TIME.unknown]) assert.match(words, /^We cannot say/);
});
