/** Every part at the bottom of the full map has its own place, on every phone and in every state of the card. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { cardHeight, MAP_STATUS_ROOM, mapBottomLayout, ZOOM_BUTTONS_HEIGHT } from '../mapBottomLayout.ts';

// The height of the window, the safe area below, the end of the controls at the top and of the lowest button at the right.
const PHONES = {
  'iPhone SE': { windowHeight: 667, safeBottom: 0, controlsBottom: 191, buttonsBottom: 293 },
  'iPhone 13 Pro': { windowHeight: 844, safeBottom: 34, controlsBottom: 218, buttonsBottom: 320 },
  'iPhone 17 Pro Max': { windowHeight: 956, safeBottom: 34, controlsBottom: 233, buttonsBottom: 335 },
};
const DETENTS = ['collapsed', 'medium', 'full'] as const;

for (const [phone, screen] of Object.entries(PHONES)) {
  for (const detent of DETENTS) {
    for (const [bar, shelfHeight] of [[0, 0], [96, 0], [96, 72], [182, 0], [182, 150]] as const) {
      test(`${phone}, card ${detent}, bar ${bar}, shelf ${shelfHeight}: nothing lies on anything else`, () => {
        const at = mapBottomLayout({ ...screen, bar, detent, shelfHeight });
        assert.ok(at.card >= Math.max(bar + 1, screen.safeBottom, MAP_STATUS_ROOM), 'the card lies on the bar');
        const cardTop = at.card + Math.min(cardHeight(detent, screen.windowHeight), at.cardMax);
        assert.ok(screen.windowHeight - cardTop >= screen.controlsBottom, 'the card lies on the controls at the top');
        assert.equal(at.shelf === null, detent === 'full');
        if (at.shelf !== null) assert.ok(at.shelf > cardTop, 'the shelf lies on the card');
        if (at.zoom !== null) {
          assert.ok(at.zoom > at.shelf! + shelfHeight - 1, 'the zoom buttons lie on the shelf');
          assert.ok(screen.windowHeight - at.zoom - ZOOM_BUTTONS_HEIGHT >= screen.buttonsBottom, 'the zoom buttons lie on the buttons at the right');
        }
      });
    }
  }
}

test('the zoom buttons are there when the map opens, with the bar and without it', () => {
  for (const phone of ['iPhone 13 Pro', 'iPhone 17 Pro Max'] as const) {
    for (const bar of [0, 96]) assert.notEqual(mapBottomLayout({ ...PHONES[phone], bar, detent: 'medium', shelfHeight: 0 }).zoom, null, `${phone}, ${bar}`);
  }
  assert.notEqual(mapBottomLayout({ ...PHONES['iPhone SE'], bar: 96, detent: 'collapsed', shelfHeight: 0 }).zoom, null);
});
