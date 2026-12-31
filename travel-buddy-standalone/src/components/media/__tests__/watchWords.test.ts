/** How much of the words over a video of Watch stands there: never more than the room between the bars and the last button. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { displayWidth } from '../../../theme/brand.ts';
import { creatorFit, LESS_GAP, linesOfName, lookOfPerson, nameFit, planBesideCaptions, planWords, TEXT_LINE, WORDS_GAP, type WordsAsk, type WordsPart, type WordsPlan } from '../watchWords.ts';

const NAMES = ['Kyoto', 'Shinjuku', 'Paper Crane Market', "The Old Fisherman's Market by the Harbor", 'Museum of the History of Fishing, Boats and Nets of the Northern Islands', 'Donaudampfschifffahrtsgesellschaft', '東京都庭園美術館', 'Shirakawa-go'];

/** What the plan takes, counted once more here from the outside. */
function taken(ask: WordsAsk, plan: WordsPlan): number {
  const scale = Math.max(1, ask.fontScale ?? 1), tall = ask.tall!, heights: number[] = [];
  const more = 1 + 20 * scale, line = TEXT_LINE * scale, there = (part: WordsPart) => !!ask.has[part] && !plan.away.has(part);
  const plain = ['stamp', 'recording', 'featured', 'tags', 'entity', 'audio'] as const;
  for (const part of plain) if (there(part)) heights.push(tall[part] ?? 0);
  if (there('place')) heights.push(nameFit(ask.name!.text, ask.name!.width, { fontScale: ask.fontScale, low: ask.low, room: plan.nameRoom }).height + (plan.under ? 3 + tall.under! : 0));
  if (there('creator')) heights.push(tall.creator! - (plan.handle ? 0 : ask.handle ?? 0));
  if (there('controls')) heights.push(plan.oneRow ? tall.oneRow! : tall.controls!);
  if (there('text')) heights.push(ask.open ? Math.min(plan.textRoom, tall.whole!) + LESS_GAP + 20 * scale : Math.min(tall.whole!, plan.lines * line) + (tall.whole! > plan.lines * line + 3 ? more : 0));
  const real = heights.filter(height => height > 0);
  return real.reduce((sum, height) => sum + height, 0) + WORDS_GAP * (real.length - 1);
}
/** Everything there is, as high as a phone measured it at 375 wide: captions, Trip, Event and Navigate on two rows. */
const full = (over: Partial<WordsAsk> = {}): WordsAsk => {
  const scale = Math.max(1, over.fontScale ?? 1);
  return {
    room: 383, low: false, has: { stamp: true, place: true, recording: true, creator: true, text: true, tags: true, controls: true },
    tall: { stamp: 13 + 17 * scale, under: 20 * scale, recording: 0, creator: 1 + 38 * scale, tags: 19 * scale, controls: 98, oneRow: 24 + 20 * scale, whole: 40 * TEXT_LINE * scale },
    name: { text: NAMES[3], width: 257 }, city: true, ...over,
  };
};

test('a name is never larger than its longest word allows, at any text size of the phone', () => {
  for (const name of NAMES) for (const width of [170, 201, 257, 291]) for (const fontScale of [0.85, 1, 1.3, 2, 3.1]) {
    const { size } = nameFit(name, width, { fontScale });
    const longest = Math.max(...name.split(/\s+/).map(displayWidth)) * size;
    // 16 is the least that is print at all: only a word that is too wide even then is broken.
    if (size > 16) assert.ok(longest <= width, `${name} at ${width}, text ${fontScale}: ${size}`);
  }
});

test('it takes the room that it gets and no more, and smaller print comes before cut words', () => {
  for (const name of NAMES) for (const fontScale of [1, 1.6, 2]) for (let room = 30; room < 220; room += 11) {
    const now = nameFit(name, 257, { fontScale, room });
    if (now.height > room) assert.equal(now.lines, 1, `${name} in ${room}`);
    if (!now.whole) assert.equal(now.size, Math.min(24, nameFit(name, 257, { fontScale }).size), `${name} in ${room} is cut although it could be smaller`);
  }
  const wide = nameFit(NAMES[3], 257), tight = nameFit(NAMES[3], 257, { room: 52 });
  assert.equal(wide.whole, true);
  assert.deepEqual([tight.whole, tight.height <= 52], [true, true]);
  assert.deepEqual([nameFit(NAMES[3], 257, { room: 30 }).lines, nameFit(NAMES[3], 257, { room: 30 }).whole], [1, false]);
});

test('names without a space are counted in lines too', () => {
  assert.equal(linesOfName('Kyoto', 24, 257), 1);
  assert.equal(linesOfName('Paper Crane Market', 32, 200), 2);
  assert.ok(linesOfName('Donaudampfschifffahrtsgesellschaft', 24, 200) > 1);
});

test('closed, the words end below the bars on every screen, and the name stands there whole', () => {
  // [window, bars end at, foot of the words] of 320x568, 360x640, 375x667 and 390x844, without and with a bar for the finger.
  const screens = [[568, 164, 112, 201], [568, 164, 134, 201], [640, 164, 120, 241], [640, 176, 148, 241], [667, 164, 120, 257], [667, 172, 134, 257], [844, 164, 120, 272], [844, 211, 134, 272]];
  for (const [height, bars, foot, width] of screens) for (const text of NAMES.slice(0, 4)) {
    const ask = full({ room: height - bars - foot, low: height < 620, name: { text, width } }), plan = planWords(ask);
    assert.ok(taken(ask, plan) <= ask.room, `${text} at ${height}, foot ${foot}: ${taken(ask, plan)} of ${ask.room}`);
    assert.equal(nameFit(text, width, { low: ask.low, room: plan.nameRoom }).whole, true, `${text} is cut at ${height}, foot ${foot}`);
  }
});

test('where there is room nothing waits', () => {
  const plan = planWords(full({ room: 560 }));
  assert.deepEqual([[...plan.away], plan.lines, plan.oneRow, plan.under, plan.handle], [[], 2, false, true, true]);
});

test('the least important goes first, and the way to the text stays in any case', () => {
  const gone = (room: number, over: Partial<WordsAsk> = {}) => planWords(full({ room, ...over }));
  assert.deepEqual([...gone(370).away], ['tags']);
  assert.deepEqual([gone(300).oneRow, gone(300).away.has('stamp'), gone(260).away.has('stamp')], [true, false, true]);
  for (let room = 90; room < 500; room += 7) for (const fontScale of [1, 1.6, 2, 3.1]) {
    const plan = gone(room, { fontScale });
    for (const part of ['place', 'text', 'controls'] as const) assert.equal(plan.away.has(part), false, `${part} at ${room}`);
    // Who made it is the very last to go, after all that can go before.
    if (plan.away.has('creator')) assert.deepEqual([plan.away.has('stamp'), plan.handle, plan.lines, plan.under], [true, false, 0, false], `${room}, text ${fontScale}`);
    // A step that was taken is not taken back for a smaller room.
    const less = gone(room - 7, { fontScale });
    for (const part of plan.away) assert.ok(less.away.has(part));
    assert.ok(less.lines <= plan.lines);
  }
});

test('who made it goes only where the words would reach over the bars, and not for the end of a very long name', () => {
  const at = (room: number) => planWords(full({ room, low: true, fontScale: 2, handle: 35, second: 40, tall: undefined, name: { text: NAMES[4], width: 201 } }));
  // Nothing measured yet: the name of the person with "Follow" 77, "Show more" 41, the buttons 44, and one line of the place.
  const least = 77 + 41 + 44 + 26 + 30;
  assert.equal(at(least).away.has('creator'), false);
  assert.equal(at(least - 20).away.has('creator'), true);
});

test('a handle on a line of its own gives way before the name of the place is cut', () => {
  const ask = full({ room: 262, low: true, fontScale: 2, handle: 30, tall: { ...full({ fontScale: 2 }).tall, creator: 95 }, name: { text: 'Paper Crane Market', width: 228 } });
  assert.equal(planWords(ask).handle, false);
  assert.equal(planWords({ ...ask, room: 700 }).handle, true);
});

test('open, the text and what stands with it never reach over the bars, and at least a few lines can be read at once', () => {
  for (const room of [240, 260, 292, 351, 383, 499, 560]) for (const fontScale of [1, 1.3, 1.6, 2]) for (const text of NAMES.slice(0, 4)) {
    const ask = full({ room, fontScale, open: true, low: room < 300, name: { text, width: 228 } }), plan = planWords(ask);
    assert.ok(taken(ask, plan) <= room, `${text} in ${room}, text ${fontScale}: ${taken(ask, plan)}`);
    assert.ok(plan.textRoom >= 3 * TEXT_LINE * fontScale, `${plan.textRoom} in ${room}, text ${fontScale}`);
    assert.equal(plan.away.has('text'), false);
    // Half a line at the foot says that it goes on.
    assert.ok(Math.abs((plan.textRoom / (TEXT_LINE * fontScale)) % 1 - 0.5) < 0.05);
  }
});

test('a short text that is open drives nothing away', () => {
  const ask = full({ room: 560, open: true });
  const plan = planWords({ ...ask, tall: { ...ask.tall, whole: 3 * TEXT_LINE } });
  assert.deepEqual([...plan.away], []);
  assert.ok(plan.textRoom >= 3 * TEXT_LINE);
});

test('with large text a name grows as far as its longest word fits the line, and goes on in a second line', () => {
  // Beside the picture of the person on a phone of 375, and of 320.
  for (const width of [211, 182]) for (const name of ['Ona Sample', 'Jane Doe', 'Konstantinopoulou Papadopoulou']) for (const fontScale of [1, 1.3, 2, 3.1]) {
    const fit = creatorFit({ name, handle: '@ona.sample', follow: true, width, fontScale }), drawn = fit.size * fontScale;
    const longest = Math.max(...name.split(' ').map(displayWidth)) * drawn;
    assert.ok(longest <= width + 0.01 || drawn <= 13.01, `${name} at ${width}, text ${fontScale}: ${drawn}`);
    assert.ok(drawn >= Math.min(16 * fontScale, 13), 'never smaller than words can be');
    assert.equal(fit.lines, fontScale > 1.2 ? 2 : 1);
  }
  assert.equal(creatorFit({ name: 'Ona Sample', handle: '@ona.sample', follow: true, width: 211 }).size, 16);
});

test('a handle that would be a letter or two beside "Follow" takes a line of its own', () => {
  const at = (fontScale: number, follow = true) => creatorFit({ name: 'Ona Sample', handle: '@ona.sample', follow, width: 211, fontScale });
  assert.deepEqual([at(1).apart, at(1).tall], [false, 0]);
  assert.deepEqual([at(2).apart, at(2).tall], [true, 35]);
  assert.equal(at(2, false).apart, false); // nothing stands beside it
});

test('each look of the row of the person counts with the height that was measured for it', () => {
  // At 320x568 with twice the text: counted as one line of 40, drawn as two. Worked out from one another the heights were 35 off.
  // The numbers do not follow from each other here, as on a phone.
  const real = { creator: 160, noHandle: 131, oneLine: 97 }, tall = { ...full({ fontScale: 2 }).tall, ...real };
  const at = (room: number, seen: WordsAsk['tall'] = tall) => planWords(full({ room, low: true, fontScale: 2, handle: 35, second: 40, tall: seen, name: { text: NAMES[3], width: 174 } }));
  const looks = new Set<string>();
  for (let room = 200; room < 620; room += 5) {
    const plan = at(room), look = lookOfPerson(plan), counted = real[look];
    looks.add(look);
    const parts = [...(['stamp', 'recording', 'tags'] as const)].filter(part => !plan.away.has(part)).map(part => tall[part]!).filter(Boolean);
    if (!plan.away.has('creator')) parts.push(counted);
    parts.push(plan.oneRow ? tall.oneRow! : tall.controls!, Math.min(tall.whole!, plan.lines * TEXT_LINE * 2) + 41);
    parts.push(nameFit(NAMES[3], 174, { fontScale: 2, low: true, room: plan.nameRoom }).height + (plan.under ? 3 + tall.under! : 0));
    // One line of the place is the least there is.
    if (room > 250) assert.ok(parts.reduce((sum, part) => sum + part, 0) + WORDS_GAP * (parts.length - 1) <= room + 0.5, `${look} in ${room}`);
  }
  assert.deepEqual([...looks].sort(), ['creator', 'noHandle', 'oneLine']);
});

test('what is measured settles: the same heights give the same plan, and no look asks for the one before it', () => {
  const real = { creator: 152, noHandle: 117, oneLine: 77 };
  for (let room = 200; room < 620; room += 4) {
    let tall: NonNullable<WordsAsk['tall']> = { ...full({ fontScale: 2 }).tall, creator: undefined }, last = '', turns = 0;
    delete tall.creator;
    for (; turns < 8; turns++) {
      const plan = planWords(full({ room, low: true, fontScale: 2, handle: 35, second: 40, oneLine: 77, tall, name: { text: NAMES[3], width: 174 } })), look = lookOfPerson(plan);
      const now = JSON.stringify([look, [...plan.away], plan.lines, plan.nameRoom]);
      if (now === last) break;
      last = now; tall = { ...tall, [look]: real[look] };
    }
    assert.ok(turns < 6, `it does not settle in ${room}`);
  }
});

test('where the name has a single line it is as large as all of it fits, and never smaller than usual', () => {
  for (const name of ['Ona Sample', 'Bo', 'Konstantinopoulou Papadopoulou']) for (const width of [128, 182, 211]) for (const fontScale of [1, 1.35, 2, 3.1]) {
    const { alone, size } = creatorFit({ name, handle: '@ona.sample', verified: true, follow: true, width, fontScale }), drawn = alone.size * fontScale;
    assert.ok(alone.size <= size + 0.001);
    if (drawn > 16.01) assert.ok(displayWidth(name) * 0.96 * drawn <= width + 0.01, `${name} at ${width}, text ${fontScale}: ${drawn}`);
    assert.ok(drawn >= Math.min(16, size * fontScale) - 0.01, `${name} at ${width}, text ${fontScale}: ${drawn}`);
  }
});

test('beside captions the place waits first and only then the text, the person stays, and all come back without them', () => {
  // The buttons of the captions with what they say, and those of the place in the same row.
  const tall = { ...full().tall, controls: 194, oneRow: 90 }, at = (room: number) => { const ask = full({ room, tall, name: { text: NAMES[2], width: 257 } }); return { ask, ...planBesideCaptions(ask) }; };
  assert.deepEqual([at(600).wait, [...at(600).plan.away]], [[], []]);
  // 375x667 has 383, and a caption of four lines needs 116 of it. Nothing has to wait there: "Show more" is in sight.
  const phone = at(383 - 116);
  assert.deepEqual([phone.wait, phone.plan.oneRow, phone.plan.away.has('place'), phone.plan.away.has('text')], [[], true, false, false]);
  assert.deepEqual([at(180).wait, at(150).wait], [['stamp', 'place'], ['stamp', 'place', 'text']]);
  for (let room = 150; room < 600; room += 3) {
    const { ask, plan, wait } = at(room), has = { ...ask.has, ...Object.fromEntries(wait.map(part => [part, false])) };
    assert.ok(taken({ ...ask, has }, plan) <= room, `${room}: ${taken({ ...ask, has }, plan)}`);
    assert.equal(plan.away.has('creator'), false, `the person at ${room}`);
  }
});
