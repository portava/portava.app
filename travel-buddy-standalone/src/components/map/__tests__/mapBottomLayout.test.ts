/** Every part at the bottom of the full map has its own place, on every phone and in every state of the card. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { cardHeight, LIVE_PULSE_HEIGHT, MAP_STATUS_ROOM, mapBottomLayout, shelfParts, TIME_MACHINE_HEIGHT, ZOOM_BUTTONS_HEIGHT } from '../mapBottomLayout.ts';

// The height of the window, the safe area below, the end of the controls at the top, of the lowest button at the right, of the row All / Picks /
// Venues beside those buttons and of one line below that row.
const PHONES = {
  'iPhone SE': { windowHeight: 667, safeBottom: 0, controlsBottom: 124, buttonsBottom: 280, rowBottom: 184, noticesBottom: 240 },
  'iPhone 13 Pro': { windowHeight: 844, safeBottom: 34, controlsBottom: 151, buttonsBottom: 307, rowBottom: 211, noticesBottom: 267 },
  'iPhone 17 Pro Max': { windowHeight: 956, safeBottom: 34, controlsBottom: 166, buttonsBottom: 322, rowBottom: 226, noticesBottom: 282 },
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

// The first heights and slightly taller ones, without buttons, with one row and with two, with a line below the controls and without.
for (const [phone, screen] of Object.entries(PHONES)) {
  for (const detent of ['collapsed', 'medium'] as const) {
    for (const [timeMachine, livePulse] of [[TIME_MACHINE_HEIGHT, LIVE_PULSE_HEIGHT], [160, 136]] as const) {
      for (const chips of [0, 36, 80]) {
        for (const noticesBottom of [screen.rowBottom, screen.noticesBottom]) {
          test(`${phone}, card ${detent}, cards ${timeMachine} and ${livePulse}, buttons ${chips}, lines to ${noticesBottom}: the shelf crosses nothing`, () => {
            const at = mapBottomLayout({ ...screen, noticesBottom, bar: 96, detent, shelfHeight: 0 });
            const shown = shelfParts({ room: at.shelfRoom, chips, timeMachine, livePulse });
            const height = chips + (shown.timeMachine ? 8 + timeMachine : 0) + (shown.livePulse ? 8 + livePulse : 0);
            const ends = detent === 'medium' ? Math.max(noticesBottom, screen.buttonsBottom) : noticesBottom;
            if (shown.timeMachine || shown.livePulse) assert.ok(screen.windowHeight - at.shelf! - height >= ends, `${height} on ${at.shelfRoom}`);
            assert.ok(!shown.timeMachine || shown.livePulse, 'the Time Machine goes first');
            // What is shown does not change the room, so the second answer is the first one.
            const again = mapBottomLayout({ ...screen, noticesBottom, bar: 96, detent, shelfHeight: height });
            assert.deepEqual(shelfParts({ room: again.shelfRoom, chips, timeMachine, livePulse }), shown);
          });
        }
      }
    }
  }
}

test('a card that has nothing to show takes no room, and a tall phone shows both', () => {
  assert.deepEqual(shelfParts({ room: 160, chips: 0, timeMachine: 149, livePulse: null }), { timeMachine: true, livePulse: false });
  assert.deepEqual(shelfParts({ room: 160, chips: 0, timeMachine: 149, livePulse: 128 }), { timeMachine: false, livePulse: true });
  assert.deepEqual(shelfParts({ room: 100, chips: 36, timeMachine: 149, livePulse: 128 }), { timeMachine: false, livePulse: false });
  // The row for a chosen pin takes its room as well.
  assert.deepEqual(shelfParts({ room: 200, chips: 0, pinActions: 64, timeMachine: 149, livePulse: null }), { timeMachine: false, livePulse: false });
  assert.deepEqual(shelfParts({ room: 229, chips: 0, pinActions: 64, timeMachine: 149, livePulse: null }), { timeMachine: true, livePulse: false });
  const at = mapBottomLayout({ ...PHONES['iPhone 17 Pro Max'], noticesBottom: 226, bar: 96, detent: 'collapsed', shelfHeight: 0 });
  assert.deepEqual(shelfParts({ room: at.shelfRoom, chips: 36, timeMachine: 149, livePulse: 128 }), { timeMachine: true, livePulse: true });
});
