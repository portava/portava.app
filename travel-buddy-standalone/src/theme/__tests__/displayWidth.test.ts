/** Widths of names in displayText, measured in the web build at size 40 (width / size). The estimate may be larger, never smaller. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { displayWidth } from '../brand.ts';

const measured: Record<string, number> = {
  'Maya Okonkwo': 6.91, 'Lerato Mokoena': 7.22, 'Aiko Brandt': 5.23, 'Seo Dae-won': 6.02, 'Will Li': 2.58,
  'Emma Wommack': 7.84, 'Mohammed Wambugu': 10.22, WWWWWWWWWW: 9.6, 'Iris Illia': 3.04, 'Mexico City': 5.26, Tokyo: 2.68,
};

test('a name is never estimated narrower than it is drawn', () => {
  for (const [name, width] of Object.entries(measured)) {
    assert.ok(displayWidth(name) >= width, `${name}: ${displayWidth(name)} for ${width}`);
  }
});

test('nor so wide that its letters come out needlessly small', () => {
  for (const [name, width] of Object.entries(measured)) assert.ok(displayWidth(name) <= width * 1.25, `${name}: ${displayWidth(name)} for ${width}`);
});

test('an empty name still has a width to divide by', () => { assert.ok(displayWidth('') > 0); });
