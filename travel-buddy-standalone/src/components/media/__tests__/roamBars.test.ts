/** Where the things that float over Roam have their room: the timed caption, and the mark of a stopped video. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { displayWidth } from '../../../theme/brand.ts';
import { barPad, barPrint, CAPTION_PADDING, countPrint, captionType, cueRoom, isLowScreen, modeRoom, openPart, PAUSE_MARK, PAUSED_NOTE_LEAST, pausedNoteAt, pauseMarkTop, RAIL_WIDE, railBesideToggle, railPlan, roamBars, toggleRoom } from '../roamBars.ts';

test('a timed caption is large, and one step smaller on a low or narrow screen', () => {
  assert.deepEqual(captionType(390, 844), { fontSize: 18, lineHeight: 23 });
  assert.deepEqual(captionType(320, 568), { fontSize: 17, lineHeight: 22 });
  assert.deepEqual(captionType(320, 693), { fontSize: 17, lineHeight: 22 });
});

test('its room is four lines, or five in a narrow column, and grows with the text of the phone', () => {
  assert.equal(cueRoom(288, 23), 4 * 23 + 2 * CAPTION_PADDING);
  assert.equal(cueRoom(218, 22), 5 * 22 + 2 * CAPTION_PADDING);
  assert.equal(cueRoom(288, 23, 1.5), 4 * 34.5 + 2 * CAPTION_PADDING);
});

test('the mark of a stopped video begins below the bars', () => {
  for (const height of [620, 667, 720, 812, 844, 932]) {
    const { mode, toggle } = roamBars();
    // Without a notch the bars begin at 60, and there is a gap of 8 below each.
    if (!isLowScreen(height)) assert.ok(openPart(height) > 60 + mode + 8 + toggle, `at ${height}`);
  }
});

test('the large mark goes up for words that reach high, and is not used where it would lie on them or on the bars', () => {
  // 844 high, and the bars end at 172.
  assert.equal(pauseMarkTop(844, 172, 600), openPart(844));
  assert.equal(pauseMarkTop(844, 172, 340), 340 - 12 - PAUSE_MARK);
  assert.equal(pauseMarkTop(844, 172, 235), null);
  for (const height of [620, 667, 844, 932]) for (let words = 0; words < height; words += 7) {
    const top = pauseMarkTop(height, 172, words);
    if (top !== null) assert.ok(top >= 172 && top + PAUSE_MARK < words, `${height}, words from ${words}`);
  }
});

test('the small "Paused" always has a place: with the caption, or below the words where there is no room above', () => {
  const place = (low: boolean, caption: boolean, above: number, below: number, fontScale?: number) => pausedNoteAt({ low, caption, above, below, fontScale });
  assert.equal(place(false, true, 200, 40), 'above');
  assert.equal(place(false, false, 200, 40), 'above');
  assert.equal(place(false, false, 20, 40), 'below');
  assert.equal(place(false, false, 40, 40), 'above');
  assert.equal(place(false, false, 40, 40, 2), 'below');
  // On a low screen it does not jump with every caption.
  for (const caption of [true, false]) for (const above of [0, 200]) assert.equal(place(true, caption, above, 24), 'below');
  // The bar of the tabs would cover it there.
  assert.equal(place(true, false, 0, PAUSED_NOTE_LEAST - 1), 'above');
});

test('the mark of a stopped video keeps below "Couldn\'t load more videos", or gives its place to the small one', () => {
  // At 390x844 the note ended at 316 and the mark stood at 304.
  assert.ok(pauseMarkTop(844, 316, 600)! >= 316 + 12);
  assert.equal(pauseMarkTop(844, 220, 600), openPart(844));
  assert.equal(pauseMarkTop(667, 260, 300), null);
});

// How high the rail may be: [window, foot of the rail, end of the header] without and with a bar for the finger, and a notch above.
const RAIL_ROOM = [[568, 172, 56], [568, 206, 56], [568, 206, 103], [640, 172, 56], [640, 206, 103], [667, 172, 56], [667, 206, 103], [844, 172, 56], [844, 206, 103]];

test('the rail ends below the mode selector on every screen, with and without "Compass"', () => {
  for (const [height, foot, header] of RAIL_ROOM) for (const compass of [false, true]) {
    const barEnds = header + 4 + roamBars().mode + 2, budget = height - foot - barEnds - 8, plan = railPlan(budget, compass);
    // Counted once more from the outside: buttons of 44, "Compass" of 56, the number below "Stamp" of 27, and 4 between two of them at the least.
    const buttons = { 'two buttons': 6, 'one button': 5, away: 4 }[plan.share], led = compass && !plan.compassAway;
    const tall = buttons * 44 + (led ? 56 : 0) + (compass || plan.countAway ? 0 : 27) + (buttons - (led ? 0 : 1)) * 4;
    assert.equal(plan.gaps, buttons - (led ? 0 : 1));
    assert.ok(height - foot - tall >= barEnds, `${height}, foot ${foot}, Compass ${compass}: it begins at ${height - foot - tall}, the bar ends at ${barEnds}`);
  }
});

test('no button leaves the rail where there is room for it', () => {
  assert.deepEqual(railPlan(516, true), { countAway: false, compassAway: false, share: 'two buttons', gaps: 6 });
  assert.deepEqual(railPlan(516, false), { countAway: false, compassAway: false, share: 'two buttons', gaps: 5 });
  // 320x568: "Compass" stood on "Gems" there.
  assert.deepEqual(railPlan(282, true), { countAway: false, compassAway: true, share: 'two buttons', gaps: 5 });
});

test('with large text "Compass" stands among the wider buttons, and does not take the room of the words', () => {
  assert.deepEqual([railPlan(516, true, 1.3).compassAway, railPlan(516, true, 2).compassAway], [false, true]);
});

test('the names of the bars grow, and the room beside them gives way before the bar covers its neighbors', () => {
  const modes = ['Watch', 'Grid', 'Gems'], feeds = ['For You', 'Following'];
  assert.deepEqual([barPad(modes, modeRoom(320)), barPad(feeds, toggleRoom(320))], [16, 16]);
  const wide = (names: string[], pad: number, scale: number) => names.reduce((sum, name) => sum + displayWidth(name), 0) * 13.5 * scale + 2 * pad * names.length;
  for (const width of [320, 360, 375, 390]) for (const scale of [1, 1.3, 1.5]) {
    assert.ok(wide(modes, barPad(modes, modeRoom(width), scale), scale) <= modeRoom(width), `modes at ${width}, text ${scale}`);
    // On 320 the two names alone are wider than that room from about 1.4 on.
    if (width > 320 || scale < 1.4) assert.ok(wide(feeds, barPad(feeds, toggleRoom(width), scale), scale) <= toggleRoom(width), `feeds at ${width}, text ${scale}`);
  }
  assert.equal(RAIL_WIDE > 71, true); // "Compass"
});

test('the choice of a feed stands at the left wherever the rail is beside it', () => {
  assert.deepEqual([railBesideToggle(667, 375), railBesideToggle(844, 390), railBesideToggle(844, 360)], [true, false, true]);
  // At 390 with twice the text its end came to 231, and the rail began at 205.
  assert.deepEqual([railBesideToggle(844, 390, 1.2), railBesideToggle(844, 390, 1.35), railBesideToggle(844, 390, 2)], [false, true, true]);
});

// How wide a browser drew these names with twice the text, for each unit of their size.
const DRAWN: [string[], (width: number, scale: number) => number, number][] = [
  [['Watch', 'Grid', 'Gems'], modeRoom, 0.96], [['For You', 'Following'], toggleRoom, 0.96],
];

test('with large text no bar reaches over what stands beside it, and its names are never smaller than usual', () => {
  for (const [names, room, letter] of DRAWN) for (const width of [320, 360, 375, 390, 430]) for (const scale of [1, 1.2, 1.35, 1.6, 2, 3.1]) {
    const has = room(width, scale), drawn = barPrint(names, has, scale) * scale, words = names.reduce((sum, name) => sum + displayWidth(name), 0) * letter * drawn;
    assert.ok(drawn >= 15 - 0.01, `${names[0]} at ${width}, text ${scale}: ${drawn}`);
    if (drawn > 15.01) assert.ok(words + 2 * barPad(names, has, scale) * names.length <= has + 0.5, `${names[0]} at ${width}, text ${scale}: ${words} in ${has}`);
  }
});

test('where there is room the names of the bars grow as far as the phone asks', () => {
  assert.equal(barPrint(['Watch', 'Grid', 'Gems'], modeRoom(768), 2), 15);
  assert.equal(barPrint(['Watch', 'Grid', 'Gems'], modeRoom(390), 1), 15);
  // Smaller text of the phone makes them smaller, as before.
  assert.equal(barPrint(['Watch', 'Grid', 'Gems'], modeRoom(390), 0.85), 15);
});

test('a count grows with the text of the phone as far as the rail may grow, and not at all where it does not have to', () => {
  // "842" at twice the size made the rail 111 wide.
  for (const count of ['7', '842', '12K', '1.2K']) for (const scale of [1, 1.35, 2, 3.1]) {
    const drawn = countPrint(count, scale) * scale;
    assert.ok(drawn >= 13 - 0.01, `${count}, text ${scale}: ${drawn}`);
    if (drawn > 13.01) assert.ok(RAIL_WIDE - 29 + displayWidth(count) * 0.97 * drawn <= 102.5, `${count}, text ${scale}: ${drawn}`);
  }
  assert.equal(countPrint('842', 1), 13);
  assert.equal(countPrint('7', 2), 13);
});
