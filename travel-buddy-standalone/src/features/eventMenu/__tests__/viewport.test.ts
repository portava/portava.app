import assert from 'node:assert/strict';
import { test } from 'node:test';
import { visibleInWindow, measureNativeViewport, type NativeMeasurement, type LayoutElement } from '../viewport.ts';
const box = (
  left: number,
  top: number,
  right: number,
  bottom: number,
  parentElement: LayoutElement | null,
): LayoutElement => ({
  parentElement,
  getBoundingClientRect: () => ({ left, top, right, bottom }),
});
test('viewport evidence requires positive area inside the window and both scrolling containers', () => {
  const page = box(0, 60, 400, 700, null);
  const rail = box(40, 75, 360, 170, page);
  assert.equal(visibleInWindow(box(340, 80, 400, 140, rail), 400, 800), true);
  assert.equal(visibleInWindow(box(360, 80, 395, 140, rail), 400, 800), false);
  assert.equal(visibleInWindow(box(40, 0, 100, 60, rail), 400, 800), false);
  assert.equal(visibleInWindow(box(40, 80, 40, 160, rail), 400, 800), false);
  assert.equal(visibleInWindow(box(40, 80, 100, 140, null), 400, 800), false);
  assert.equal(visibleInWindow(box(40, 80, 100, 140, rail), 30, 800), false);
});

test('measureInWindow waits for the native page, rail and card and excludes edge touches', () => {
  const rect = (x: number, y: number, w: number, h: number): NativeMeasurement => ({
    measureInWindow: cb => cb(x, y, w, h),
  });
  let finish!: (x: number, y: number, w: number, h: number) => void;
  const rail = () => ({ measureInWindow: (cb: typeof finish) => { finish = cb; } });
  const seen: boolean[] = [];
  const measure = (x: number, y: number) =>
    measureNativeViewport(rect(x, y, 20, 20), [() => rect(0, 40, 300, 200), rail], 300, 500, v => seen.push(v));
  measure(100, 50);
  assert.equal(seen.length, 0);
  finish(0, 40, 100, 40);
  measure(99, 50);
  finish(0, 40, 100, 40);
  measure(99, 240);
  finish(0, 230, 100, 40);
  measureNativeViewport(rect(0, 0, 20, 20), [() => null], 300, 500, v => seen.push(v));
  assert.deepEqual(seen, [false, true, false, false]);
});
