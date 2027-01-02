import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { wheelThrough } from '../wheelThrough.ts';

type Box = { scrollHeight: number; clientHeight: number; scrollTop: number; overflowY: string; parentElement: Box | null; contains: (el: Box) => boolean };
const box = (more: Partial<Box> = {}): Box => {
  const self: Box = { scrollHeight: 100, clientHeight: 100, scrollTop: 0, overflowY: 'visible', parentElement: null, contains: (el) => { for (let at: Box | null = el; at; at = at.parentElement) if (at === self) return true; return false; }, ...more };
  return self;
};
const list = () => box({ scrollHeight: 900, overflowY: 'auto' });
let under: Box[] = [];
const kept = { document: (globalThis as any).document, getComputedStyle: (globalThis as any).getComputedStyle };
beforeEach(() => {
  (globalThis as any).document = { elementsFromPoint: () => under };
  (globalThis as any).getComputedStyle = (el: Box) => ({ overflowY: el.overflowY });
});
afterEach(() => { Object.assign(globalThis, kept); });
const turn = (floating: Box, target: Box, more: object = {}) =>
  wheelThrough({ currentTarget: floating, nativeEvent: { deltaX: 0, deltaY: 120, deltaMode: 0, clientX: 1, clientY: 1, target, ...more } });

test('over a chip that floats above the list the wheel moves the list', () => {
  const floating = box(), chip = box({ parentElement: floating }), page = box(), below = list();
  under = [chip, floating, below, page];
  turn(floating, chip);
  assert.equal(below.scrollTop, 120);
  turn(floating, chip, { deltaY: 3, deltaMode: 1 }); // a mouse that counts in lines
  assert.equal(below.scrollTop, 168);
});
test('a panel that scrolls by itself keeps its wheel, and one that is part of what floats is never moved for the list', () => {
  const floating = box(), panel = list(), row = box({ parentElement: panel }), below = list();
  panel.parentElement = floating;
  under = [row, panel, floating, below];
  turn(floating, row);
  assert.deepEqual([panel.scrollTop, below.scrollTop], [0, 0]);
  const chip = box({ parentElement: floating });
  turn(floating, chip);
  assert.deepEqual([panel.scrollTop, below.scrollTop], [0, 120]);
});
test('sideways, zooming and an answered wheel stay what they are, and without a list nothing happens', () => {
  const floating = box(), below = list();
  under = [floating, below];
  for (const more of [{ deltaX: 200 }, { ctrlKey: true }, { defaultPrevented: true }]) turn(floating, floating, more);
  assert.equal(below.scrollTop, 0);
  under = [floating, box()];
  assert.doesNotThrow(() => turn(floating, floating));
});
