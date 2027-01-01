import assert from 'node:assert/strict';
import test from 'node:test';
import { todayIn, tripDayCount } from '../tripDayCount.ts';

const on = (today: string | null, start: string | null = '2026-12-28', end: string | null = '2027-01-04') => tripDayCount(start, end, today);

test('before it begins the days that are left are counted, and the day before is tomorrow', () => {
  assert.deepEqual(on('2026-12-09'), { words: '19 days to go', gone: 0 });
  assert.equal(on('2026-12-27').words, 'Tomorrow');
});
test('while it runs it says which day this is, across the end of a year and of summer time', () => {
  assert.deepEqual(on('2026-12-28'), { words: 'Day 1 of 8', gone: 0 });
  assert.deepEqual(on('2027-01-04'), { words: 'Day 8 of 8', gone: 1 });
  assert.equal(on('2026-10-26', '2026-10-24', '2026-10-28').words, 'Day 3 of 5');
  assert.deepEqual(on('2026-05-01', '2026-05-01', '2026-05-01'), { words: 'Today', gone: 0.5 });
});
test('after it, and without a date to count from, nothing is counted', () => {
  assert.deepEqual(on('2027-01-05'), { words: null, gone: 1 });
  for (const count of [on(null), on('2026-12-28', null, null), on('2026-12-28', '', '')]) assert.deepEqual(count, { words: null, gone: 0 });
  assert.equal(on('2026-12-28', '2026-12-28', null).words, 'Today');
});

test('today is the day where the trip is, not the one in London and not the one on the phone', () => {
  const morning = Date.parse('2026-12-30T20:39:00Z'); // 05:39 on the 31st in Tokyo
  assert.equal(todayIn('Asia/Tokyo', morning), '2026-12-31');
  assert.equal(tripDayCount('2026-12-29', '2027-01-05', todayIn('Asia/Tokyo', morning)).words, 'Day 3 of 8');
  const evening = Date.parse('2026-12-31T03:30:00Z'); // 19:30 on the 30th in Los Angeles
  assert.equal(todayIn('America/Los_Angeles', evening), '2026-12-30');
  assert.equal(tripDayCount('2026-12-31', '2027-01-05', todayIn('America/Los_Angeles', evening)).words, 'Tomorrow');
});
test('without a zone, or with one that does not exist, it is the day on this phone', () => {
  const noon = new Date(2026, 11, 30, 12).getTime(), late = new Date(2026, 11, 30, 23, 50).getTime();
  for (const zone of [null, undefined, '', 'Mars/Olympus']) for (const now of [noon, late]) assert.equal(todayIn(zone, now), '2026-12-30');
});
