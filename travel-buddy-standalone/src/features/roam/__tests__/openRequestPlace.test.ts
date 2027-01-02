/** Where a request whose answer was lost stands on Live Plans, and that it does not move. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { OPENING_MS, fromBefore, openRequestPlace, outingKey, stillOpening, stillStanding, submissionKey, withdrawalsAbove } from '../openRequestPlace.ts';

const lake = outingKey('lake'), arch = outingKey('arch'), plan = submissionKey({ kind: 'publish', parent: 'post' });

test('the page is opening until somebody touches it, and for two seconds at most', () => {
  assert.equal(stillOpening(false, 0), true);
  assert.equal(stillOpening(false, OPENING_MS - 1), true);
  assert.equal(stillOpening(false, OPENING_MS), false);
  assert.equal(stillOpening(true, 0), false);
});

test('what was open before the visit stands above the search, what comes after it does not', () => {
  const before = fromBefore(null, [lake, plan], true);
  assert.deepEqual(before, [lake, plan]);
  const later = fromBefore(before, [lake, plan, arch], true);
  assert.equal(openRequestPlace(lake, later), 'above');
  assert.equal(openRequestPlace(plan, later), 'above');
  assert.equal(openRequestPlace(arch, later), 'search');
});

test('one that was empty at first never fills the place above later', () => {
  assert.deepEqual(fromBefore([], [lake], true), []);
});

test('nothing is put above the search once somebody reads or types', () => {
  assert.deepEqual(fromBefore(null, [lake], false), []);
  assert.equal(withdrawalsAbove([{}], false), false);
  assert.equal(withdrawalsAbove(null, false), false);
});

test('a new request about an outing that was answered stays where it was made', () => {
  const answered = fromBefore([lake], [], true);
  assert.equal(openRequestPlace(lake, fromBefore(answered, [lake], true)), 'search');
});

test('one that is being checked keeps its place although the device lists it no more', () => {
  const none = new Set<string>(), checked = new Set([lake]);
  assert.deepEqual(stillStanding(['lake', 'arch'], ['arch'], checked, outingKey), ['lake', 'arch']);
  assert.deepEqual(stillStanding(['lake', 'arch'], ['arch'], none, outingKey), ['arch'], 'it had its answer');
  assert.deepEqual(stillStanding(['lake'], ['new', 'lake'], none, outingKey), ['lake', 'new'], 'a new one comes last');
  assert.deepEqual(stillStanding([], [], checked, outingKey), [], 'what was never on the page is not put there');
});

test('what was sent again in the meantime is shown as it is now', () => {
  const sent = (body: string) => ({ kind: 'publish', parent: 'post', body });
  assert.deepEqual(stillStanding([sent('old')], [sent('new')], new Set(), submissionKey), [sent('new')]);
});

test('a publication made now stays beside its form', () => {
  assert.equal(openRequestPlace(plan, []), 'publish');
  assert.equal(openRequestPlace(plan, null), 'publish');
  assert.equal(openRequestPlace(submissionKey({ kind: 'group', parent: 'lake' }), []), 'search');
});

test('the check of a withdrawal that was made above the search stands there too', () => {
  assert.equal(openRequestPlace(lake, [], [lake]), 'above');
});

test('what can be withdrawn stands above when there is something, or when it is not known', () => {
  assert.equal(withdrawalsAbove([{}], true), true);
  assert.equal(withdrawalsAbove(null, true), true);
  assert.equal(withdrawalsAbove([], true), false);
});
