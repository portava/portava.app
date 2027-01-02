import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FLOATING_TAB_BAR_HEIGHT, FLOATING_TAB_BAR_LABEL_HEIGHT, FLOATING_TAB_BAR_MAX_FONT_SCALE, floatingTabBarMetrics, tabNameScale } from '../floatingTabBarGeometry.ts';

test('the names under the tabs stay whole on every phone with large text', () => {
  // The bar keeps 14 beside itself and 8 inside, and five tabs share the rest. "Discovery" is 54.6 wide at 11 (measured in a browser).
  for (const width of [320, 340, 359]) assert.ok(54.6 * 9 / 11 * tabNameScale(width) <= (width - 44) / 5, `${width}`);
  for (const width of [360, 375, 390, 402, 430, 768, 1024]) assert.ok(54.6 * tabNameScale(width) <= (Math.min(width - 28, 460) - 16) / 5 - 4, `${width}`);
});

test('where there is room the names grow with the text of the phone, up to the most that the bar is high for', () => {
  assert.ok(tabNameScale(390) > 1.15, `${tabNameScale(390)}`);
  assert.equal(tabNameScale(768), FLOATING_TAB_BAR_MAX_FONT_SCALE);
  assert.equal(tabNameScale(200), 1);
});

test('the bar is as high as its names need, and never higher than that', () => {
  assert.deepEqual(floatingTabBarMetrics(1), { labelHeight: FLOATING_TAB_BAR_LABEL_HEIGHT, extraHeight: 0, height: FLOATING_TAB_BAR_HEIGHT });
  assert.deepEqual(floatingTabBarMetrics(3), floatingTabBarMetrics(FLOATING_TAB_BAR_MAX_FONT_SCALE));
  assert.deepEqual(floatingTabBarMetrics(Number.NaN), floatingTabBarMetrics(1));
});
