/** What was sent without an answer is named so that a person knows it again. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { lostSubmission } from '../lostSubmission.ts';
import { dayTime } from '../../../lib/dateTime/dayTime.ts';

const startsAt = '2040-01-02T10:00:00Z';

test('an outing is named by its activity, its meeting place and its start', () => {
  assert.equal(lostSubmission({ kind: 'publish', body: { activity: 'Walk', meeting: 'Arch', startsAt } }), `Your Live Plan, Walk, meeting at Arch, ${dayTime(startsAt)}`);
  assert.equal(lostSubmission({ kind: 'schedule', body: { meeting: 'Arch', startsAt } }), `Your outing, meeting at Arch, ${dayTime(startsAt)}`);
});

test('what is missing or cannot be read is left out, not made up', () => {
  assert.equal(lostSubmission({ kind: 'publish', body: { meeting: ' ', startsAt: 'soon' } }), 'Your Live Plan');
  assert.doesNotMatch(lostSubmission({ kind: 'publish', body: { startsAt } }), /Invalid|undefined|T10:00/);
});

test('a photo or video says who would see it, and shows no path or number', () => {
  assert.equal(lostSubmission({ kind: 'attach', body: { audience: 'public', asset: '1f2e' } }), 'A photo or video for the public recap');
  assert.equal(lostSubmission({ kind: 'attach', body: { audience: 'group', asset: '1f2e' } }), 'A photo or video for the recap of your outing group');
  assert.equal(lostSubmission({ kind: 'group', body: { path: 'u/1f2e.jpg' } }), 'A photo or video for your outing group');
});
