/**
 * How the answer of a search is laid out: every row the server sent is on the screen once, and a row already there
 * keeps its place when the next page arrives.
 *
 * Run: node --import tsx/esm --test src/components/search/__tests__/resultGroups.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { factLine, placeResults } from '../resultGroups.ts';

const KINDS = ['travelers', 'events', 'places', 'something_new'];
const rows = (count: number) => Array.from({ length: count }, (_, i) => ({ type: KINDS[i % KINDS.length]!, id: i }));

test('no answer places nothing', () => {
  assert.deepEqual(placeResults([], true), []);
  assert.deepEqual(placeResults([], false), []);
});

test('a search of everything keeps every row once, the first one large, each kind under its name', () => {
  const placed = placeResults(rows(9), true);
  assert.deepEqual(placed.map(p => p.result.id).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(placed.filter(p => p.large).map(p => p.result.id), [0]);
  assert.deepEqual(placed.filter(p => p.heading).map(p => p.heading), ['Events', 'Places', 'More', 'Travelers']);
  for (const p of placed.slice(1)) assert.equal(p.large, false);
});

test('the next page moves no row that is already on the screen', () => {
  // 17: the server takes out what may not be shown, and does not fill the page up again.
  for (const size of [20, 17]) {
    const all: (ReturnType<typeof rows>[number] & { page?: number })[] = rows(50).map((row, i) => (i < size ? row : { ...row, page: i < size + 15 ? 1 : 2 }));
    const ids = (count: number) => placeResults(all.slice(0, count), true).map(p => p.result.id);
    assert.deepEqual(ids(size + 15).slice(0, size), ids(size));
    assert.deepEqual(ids(50).slice(0, size + 15), ids(size + 15));
    assert.equal(new Set(ids(50)).size, 50);
  }
});

test('a search of one kind keeps the order of the server and has no headings', () => {
  const placed = placeResults(rows(5), false);
  assert.deepEqual(placed.map(p => p.result.id), [0, 1, 2, 3, 4]);
  assert.ok(placed.every(p => p.heading === null && !p.large));
});

test('the line under a name says no fact twice and drops none', () => {
  assert.equal(factLine('Night market', 'Tokyo', 'Tokyo, Japan'), 'Tokyo, Japan');
  assert.equal(factLine('Cherry blossoms', 'Kyoto, Japan', 'Kyoto, Japan'), 'Kyoto, Japan');
  assert.equal(factLine('Tokyo', 'Kanto, Japan', 'Tokyo, Japan'), 'Kanto, Japan');
  assert.equal(factLine('Tokyo', null, 'Tokyo, Japan'), 'Tokyo, Japan');
  assert.equal(factLine('Ingrid', '@ingrid', 'Bergen, Norway'), '@ingrid · Bergen, Norway');
  assert.equal(factLine('Kissa', 'cafe', null), 'cafe');
  assert.equal(factLine('Kissa', null, undefined), '');
});
