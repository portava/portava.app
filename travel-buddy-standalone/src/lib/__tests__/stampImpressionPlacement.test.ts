/**
 * stampImpressionPlacement — the mark lands on the item that was touched, at
 * the finger, and never at a fixed point of the window.
 *
 * Run with: pnpm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { placeImpression, pointInside, IMPRESSION_EDGE } from '../stampImpressionPlacement.ts';

const card = { width: 360, height: 520 };
const mark = { width: 96, height: 96 };

test('a touch inside the item is used exactly', () => {
  const p = placeImpression(card, { x: 120, y: 300 }, mark);
  assert.deepEqual([p.x, p.y, p.clamped, p.inPlace], [120, 300, false, false]);
  assert.deepEqual([p.dx, p.dy], [120 - 180, 300 - 260]);
});

test('a corner touch moves only as far as keeps the whole mark inside', () => {
  const p = placeImpression(card, { x: 2, y: 517 }, mark);
  assert.equal(p.x, mark.width / 2 + IMPRESSION_EDGE);
  assert.equal(p.y, card.height - mark.height / 2 - IMPRESSION_EDGE);
  assert.equal(p.clamped, true);
});

test('a touch outside the item is brought to its nearest edge, never to another item', () => {
  const p = placeImpression(card, { x: 900, y: -400 }, mark);
  assert.ok(p.x! + mark.width / 2 <= card.width && p.x! - mark.width / 2 >= 0);
  assert.ok(p.y! + mark.height / 2 <= card.height && p.y! - mark.height / 2 >= 0);
  assert.equal(p.clamped, true);
});

test('no touch point lands in the middle of the item (in place)', () => {
  for (const point of [null, undefined, {}, { x: Number.NaN, y: Number.POSITIVE_INFINITY }]) {
    const p = placeImpression(card, point, mark);
    assert.deepEqual([p.x, p.y, p.dx, p.dy, p.inPlace, p.clamped], [180, 260, 0, 0, true, false]);
  }
});

test('one known axis is kept; the other lands in the middle', () => {
  const p = placeImpression(card, { y: 225 }, mark);
  assert.deepEqual([p.x, p.y, p.inPlace], [180, 225, true]);
});

test('an item that is not laid out yet lands in the middle and guesses no position', () => {
  for (const bounds of [null, undefined, { width: 0, height: 0 }, { width: Number.NaN, height: 10 }]) {
    const p = placeImpression(bounds, { x: 40, y: 40 }, mark);
    assert.deepEqual(p, { dx: 0, dy: 0, x: null, y: null, clamped: false, inPlace: true });
  }
});

test('an item smaller than the mark keeps the mark on its middle', () => {
  const p = placeImpression({ width: 60, height: 40 }, { x: 5, y: 5 }, mark);
  assert.deepEqual([p.x, p.y, p.dx, p.dy], [30, 20, 0, 0]);
});

test('the result never depends on the size of the window', () => {
  // The same touch on the same card gives the same answer wherever the card sits on whatever screen.
  const a = placeImpression(card, { x: 300, y: 80 }, mark);
  const b = placeImpression({ ...card }, { x: 300, y: 80 }, { ...mark });
  assert.deepEqual(a, b);
});

test('a tap is turned into the item\'s own coordinates, or into nothing', () => {
  assert.deepEqual(pointInside({ pageX: 250, pageY: 700 }, 20, 560), { x: 230, y: 140 });
  assert.equal(pointInside(null, 20, 560), null);
  assert.equal(pointInside({ pageX: 250, pageY: 700 }, undefined, 560), null);
  assert.equal(pointInside({ pageX: Number.NaN, pageY: 700 }, 20, 560), null);
});
