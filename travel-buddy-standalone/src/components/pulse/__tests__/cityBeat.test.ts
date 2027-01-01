/** What stands on the moving top of Pulse, in which order, and what it says at which minute. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  activitiesAround, AHEAD, collectActivities, countActivities, countWords, duration, FURTHEST, HOUR, keepInFront, MINUTE, MOST, phaseOf, wordsFor, type Activity,
} from '../cityBeat.ts';
import type { CityEvent } from '../../../types/models.ts';
import type { LivePulseItem } from '../../../services/livePulse.ts';
import { eventClock } from '../../../lib/eventDateTime.ts';

const TOKYO = 'Asia/Tokyo';
/** 6 PM in Tokyo. */
const NOW = Date.parse('2026-12-30T09:00:00Z');
const at = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();

const cityEvent = (id: string, minutes: number, more: Partial<CityEvent> = {}) =>
  ({ id, title: `Event ${id}`, startAt: at(minutes), city: 'Tokyo', timezone: TOKYO, attendeeCount: 3, ...more }) as CityEvent;
const liveItem = (id: string, minutes: number | null, more: Partial<LivePulseItem> = {}) =>
  ({ item_id: id, item_type: 'event', title: `Live ${id}`, subtitle: 'Ebisu', city: 'Tokyo', starts_at: minutes === null ? null : at(minutes), ends_at: null, people_count: null, reason_labels: [], ...more }) as LivePulseItem;
const one = (minutes: number, more: Partial<Activity> = {}): Activity =>
  ({ id: `at${minutes}`, title: 'One', place: null, startAt: at(minutes), start: NOW + minutes * MINUTE, end: null, zone: TOKYO, going: null, full: false, fits: false, mine: null, ...more });
const ids = (list: readonly Activity[]) => list.map(item => item.id);

test('an event of both lists is one activity: Live Pulse decides, the city list fills its gaps', () => {
  const all = collectActivities([liveItem('a', 30, { ends_at: at(90) })], [cityEvent('a', 30), cityEvent('b', 60)]);
  assert.deepEqual(ids(all).sort(), ['a', 'b']);
  const a = all.find(item => item.id === 'a')!;
  assert.equal(a.live?.item_id, 'a');
  assert.equal(a.event, undefined, 'reported and opened as the Live Pulse card only');
  assert.equal(a.title, 'Live a');
  assert.equal(a.going, 3);
  assert.equal(a.zone, TOKYO);
  assert.equal(a.end, NOW + 90 * MINUTE);
});

test('an event that only the city list knows runs until its own end', () => {
  const [late] = collectActivities([], [cityEvent('a', -90, { endAt: at(30) })]);
  assert.equal(phaseOf(late!, NOW), 'running');
  assert.equal(wordsFor(late!, NOW).big, '30 min left');
  const [short] = collectActivities([], [cityEvent('b', -30, { endAt: at(-5) })]);
  assert.equal(phaseOf(short!, NOW), 'gone', 'it has ended, although it began less than an hour ago');
});

test('Live Pulse without an end takes that of the city list, and an end before the start is no end', () => {
  const end = (live: Partial<LivePulseItem>, endAt: string | null) => collectActivities([liveItem('a', 10, live)], [cityEvent('a', 10, { endAt })])[0]!.end;
  assert.equal(end({}, at(70)), NOW + 70 * MINUTE);
  assert.equal(end({ ends_at: at(40) }, at(70)), NOW + 40 * MINUTE);
  assert.equal(end({ ends_at: at(5) }, at(5)), null);
  assert.equal(end({}, null), null);
});

test('the same event twice in one answer is still one activity', () => {
  assert.equal(collectActivities([liveItem('a', 30), liveItem('a', 30)], [cityEvent('b', 5), cityEvent('b', 5)]).length, 2);
});

test('nothing stands on the line without a start of its own, and nothing but events', () => {
  const all = collectActivities(
    [liveItem('a', null), liveItem('trip', 10, { item_type: 'trip' }), liveItem('gem', 10, { item_type: 'hidden_gem' })],
    [cityEvent('c', 0, { startAt: undefined as unknown as string }), cityEvent('d', 0, { startAt: 'soon' })]);
  assert.deepEqual(all, []);
});

test('an event of the city that only Live Pulse knows runs on the clock of the city', () => {
  const all = collectActivities([liveItem('a', 30), liveItem('far', 30, { city: 'Lisbon' })], [cityEvent('b', 60)]);
  assert.equal(all.find(item => item.id === 'a')!.zone, TOKYO);
  assert.equal(all.find(item => item.id === 'far')!.zone, null);
});

test('from soon to running to gone, on its own', () => {
  const event = one(61, { end: NOW + 121 * MINUTE });
  const phaseIn = (minutes: number) => phaseOf(event, NOW + minutes * MINUTE);
  assert.deepEqual([0, 1, 60, 61, 120, 121].map(phaseIn), ['later', 'soon', 'soon', 'running', 'running', 'gone']);
});

test('without a named end it is gone an hour after its start, and no end is made up for it', () => {
  assert.equal(phaseOf(one(-59), NOW), 'running');
  assert.equal(phaseOf(one(-60), NOW), 'gone');
  const words = wordsFor(one(-20), NOW);
  assert.equal(words.progress, null);
  assert.equal(words.big, '20 min in');
});

test('the window reaches from what runs already to the coming hours, in the order of time', () => {
  const all = [one(300), one(-30), one(-90), one(20), one(120), one(AHEAD / MINUTE + 30), one(-150, { end: NOW + HOUR })];
  assert.deepEqual(ids(activitiesAround(all, NOW)), ['at-150', 'at-30', 'at20', 'at120', 'at300']);
});

test('a quiet morning looks further ahead, but not past a waking day', () => {
  const far = [one(8 * 60), one(9 * 60), one(10 * 60), one(11 * 60), one(FURTHEST / MINUTE + 1)];
  assert.deepEqual(ids(activitiesAround(far, NOW)), ['at480', 'at540', 'at600']);
  assert.deepEqual(activitiesAround([one(FURTHEST / MINUTE + 1)], NOW), []);
});

test('with free hours set, what fits them leads, with what the viewer has said yes to', () => {
  const all = [one(-10), one(20), one(40, { fits: true }), one(60, { mine: 'joined' }), one(90, { fits: true })];
  assert.deepEqual(ids(activitiesAround(all, NOW)), ['at40', 'at60', 'at90', 'at-10', 'at20']);
  const without = all.map(item => ({ ...item, fits: false }));
  assert.deepEqual(ids(activitiesAround(without, NOW)), ['at-10', 'at20', 'at40', 'at60', 'at90']);
});

test('fitting events are known by the bucket of the page', () => {
  const event = cityEvent('a', 30);
  assert.deepEqual(collectActivities([liveItem('a', 30)], [event, cityEvent('b', 40)], [event]).map(item => item.fits).sort(), [false, true]);
});

test('the rail has an end', () => {
  assert.equal(activitiesAround(Array.from({ length: 40 }, (_, i) => one(i + 1)), NOW).length, MOST);
});

test('the words of the three', () => {
  assert.deepEqual(wordsFor(one(15), NOW), { state: 'Starts soon', big: 'In 15 min', note: eventClock(at(15), TOKYO, false), progress: null });
  const running = wordsFor(one(-30, { end: NOW + 90 * MINUTE }), NOW);
  assert.deepEqual([running.state, running.big, running.note, running.progress], ['On now', '1 h 30 min left', `Until ${eventClock(at(90), TOKYO, false)}`, 0.25]);
  const later = wordsFor(one(150), NOW);
  assert.deepEqual([later.state, later.big, later.note], ['In 2 h 30 min', eventClock(at(150), TOKYO, false), null]);
  assert.equal(wordsFor(one(0), NOW).big, 'Just started');
  assert.ok(wordsFor(one(8 * 60), NOW).note, 'after midnight in Tokyo the ticket names the day');
});

test('the words change with the minute', () => {
  const event = one(2, { end: NOW + 62 * MINUTE });
  assert.deepEqual([0, 1, 2, 3, 61].map(minute => wordsFor(event, NOW + minute * MINUTE).big), ['In 2 min', 'In 1 min', '1 h left', '59 min left', '1 min left']);
});

test('durations in words', () => {
  assert.deepEqual([1, MINUTE, 59 * MINUTE + 1, HOUR, 95 * MINUTE].map(duration), ['1 min', '1 min', '1 h', '1 h', '1 h 35 min']);
});

test('the count is of what was loaded, and a zero says nothing', () => {
  const all = [one(-10), one(-20), one(30), one(200), one(5 * 60 + 59), one(6 * 60 + 1), one(-300), one(9 * 60)];
  // 6 PM in Tokyo: 361 minutes later it is past midnight there, though not everywhere. 9 hours ahead is no longer around this hour.
  assert.deepEqual(countActivities(all, NOW), { now: 2, today: 3, afterMidnight: 0 });
  assert.deepEqual(countActivities([one(350), one(355)], NOW + 30 * MINUTE), { now: 0, today: 2, afterMidnight: 0 });
  assert.deepEqual(countActivities([one(361)], NOW + 30 * MINUTE), { now: 0, today: 0, afterMidnight: 1 });
  assert.deepEqual(countWords({ now: 3, today: 0, afterMidnight: 2 }).map(part => `${part.count} ${part.words}`), ['3 on now', '2 after midnight']);
  assert.deepEqual(countWords({ now: 0, today: 0, afterMidnight: 0 }), []);
});

test('the ticket in front stays in front when others go, come or change places', () => {
  const pitch = 100;
  assert.equal(keepInFront(230, ['a', 'b', 'c', 'd'], ['b', 'c', 'd'], pitch), 130);
  assert.equal(keepInFront(100, ['a', 'b', 'c'], ['x', 'a', 'b', 'c'], pitch), 200);
  assert.equal(keepInFront(110, ['a', 'b', 'c'], ['a', 'c'], pitch), 110, 'the next one takes the place of the one that is gone');
  assert.equal(keepInFront(70, ['a', 'b'], ['a', 'b'], pitch), 70);
  assert.equal(keepInFront(70, ['a', 'b'], ['x', 'y'], pitch), 0);
});
