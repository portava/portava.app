/** Two outings on one page never sound the same, and nothing is said that is not known. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { datedOutingName, outingName } from '../outingNames.ts';
import { dayTime } from '../../../lib/dateTime/dayTime.ts';

const startsAt = '2040-01-02T10:00:00Z';
const walk = { activity: 'Walk', place: 'Park', meeting: 'Arch', startsAt };

test('an outing is named by what and where, and by its start while it is to come', () => {
  assert.equal(outingName(walk, [walk]), 'Walk, Park');
  const ahead = { ...walk, upcoming: true };
  assert.equal(outingName(ahead, [ahead]), `Walk, Park, ${dayTime(startsAt)}`);
});

test('the same activity at the same place is told apart by where one meets', () => {
  const other = { ...walk, meeting: 'North gate' }, all = [walk, other];
  assert.deepEqual(all.map((one) => outingName(one, all)), ['Walk, Park, meeting at Arch', 'Walk, Park, meeting at North gate']);
  const elsewhere = { ...walk, place: 'Square' };
  assert.equal(outingName(walk, [walk, elsewhere]), 'Walk, Park');
});

test('an outing without a name of its own is named by where and when one meets', () => {
  assert.equal(datedOutingName({ meeting: 'Arch', startsAt }), `Arch, ${dayTime(startsAt)}`);
  assert.equal(datedOutingName({ meeting: 'Arch', startsAt: 'soon' }), 'Arch');
});

test('a start that cannot be read is left out', () => {
  const odd = { ...walk, upcoming: true, startsAt: 'soon' };
  assert.equal(outingName(odd, [odd]), 'Walk, Park');
});
