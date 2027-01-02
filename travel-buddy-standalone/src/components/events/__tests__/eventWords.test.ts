import test from 'node:test';
import assert from 'node:assert/strict';
import { displayWidth } from '../../../theme/brand.ts';
import { ageWords, kindWords, liveWords, nameParts, nameSize, startsWords, untilWords } from '../eventWords.ts';

const at = (iso: string) => Date.parse(iso);
const event = { startsAt: '2030-05-10T10:00:00Z', endsAt: '2030-05-10T12:00:00Z', timezone: 'Asia/Tokyo' }; // 19:00 to 21:00 there

test('the last word of a name hangs, and a name of one word hangs as a whole', () => {
  assert.deepEqual(nameParts('  Vinyl  and highballs '), { lead: 'Vinyl and', accent: 'highballs' });
  assert.deepEqual(nameParts('Karaoke'), { accent: 'Karaoke' });
});

test('no word of a name is wider than its room, and one that never fits is not drawn as a headline', () => {
  for (const [name, room] of [['Internationales Straßenmusikfestival am Donaukanal', 272], ['Karaoke', 327], ['A night walk through the old harbour', 327]] as const) {
    const size = nameSize(name, room, 62)!;
    assert.ok(size >= 22 && size <= 62);
    for (const word of name.split(' ')) assert.ok(displayWidth(word) * size <= room, `${word} at ${size}`);
  }
  assert.equal(nameSize('Donaudampfschifffahrtsgesellschaftskapitänsfest', 272, 62), null);
});

test('the wait is told in hours on the day itself, and in days of the place before that', () => {
  assert.equal(startsWords(event.startsAt, event.timezone, at('2030-05-10T02:55:00Z')), 'Starts in 7 h 5 min');
  assert.equal(startsWords(event.startsAt, event.timezone, at('2030-05-09T10:00:00Z')), 'Starts tomorrow');
  assert.equal(startsWords(event.startsAt, event.timezone, at('2030-05-06T10:00:00Z')), 'Starts in 4 days');
});

test('a running event says how much is left, but only when somebody named its end', () => {
  const now = at('2030-05-10T11:30:00Z');
  assert.deepEqual(liveWords(event, true, now), { line: '30 min left', progress: 0.75 });
  assert.deepEqual(liveWords({ ...event, endsAt: null }, true, now), { line: 'Started 1 h 30 min ago', progress: null });
});

test('an event that is over or called off, or has no hour, says nothing about the hour', () => {
  const now = at('2030-05-10T11:30:00Z'), nothing = { line: null, progress: null };
  assert.deepEqual(liveWords(event, false, now), nothing);
  assert.deepEqual(liveWords({ ...event, startsAt: null }, true, now), nothing);
});

test('the end names its day only when it is another day at the place', () => {
  assert.match(untilWords(event.startsAt, event.endsAt, event.timezone)!, /^Until 9:00\sPM$/);
  assert.match(untilWords(event.startsAt, '2030-05-10T17:00:00Z', event.timezone)!, /^Until Sat, May 11, 2:00\sAM$/);
  assert.equal(untilWords(event.startsAt, null, event.timezone), null);
});

test('ages and kinds are written out', () => {
  assert.deepEqual([ageWords(21, 45), ageWords(21, null), ageWords(null, 30), ageWords(null, null)], ['Ages 21 to 45', 'Ages 21+', 'Up to age 30', null]);
  assert.equal(kindWords('live_music'), 'Live music');
});
