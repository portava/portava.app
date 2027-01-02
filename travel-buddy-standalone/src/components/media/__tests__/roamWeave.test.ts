/** What else is on in the city, between the posts of Roam: what is left out, the order, the places and the words. */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { EventListItem } from '../../../services/events.ts';
import type { GemsFeedItem } from '../../../hooks/useGemsFeed.ts';
import { activityOf, nowWords, orderExtras, placeExtras } from '../roamWeave.ts';

const NOW = Date.parse('2026-12-30T09:20:00Z'), MINUTE = 60_000;
const at = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();
const event = (id: string, starts: number | null, over: Partial<EventListItem> = {}) => ({
  id, title: id, city: 'Tokyo', timezone: 'Asia/Tokyo', startsAt: starts === null ? null : at(starts), endsAt: null,
  category: 'music', coverUrl: null, state: 'open', isHost: false, myRsvp: null, ...over,
}) as unknown as EventListItem;
const gem = (id: string) => ({ id, gemId: `g-${id}` }) as unknown as GemsFeedItem;
const keys = (events: EventListItem[], gems: GemsFeedItem[] = []) => orderExtras(events, gems, NOW).map(extra => extra.key);

test('what is on now comes first, then what starts soon, then the rest by its start', () => {
  assert.deepEqual(keys([event('later', 300), event('soon', 40), event('tonight', 200), event('now', -30)]),
    ['event:now', 'event:soon', 'event:tonight', 'event:later']);
});

test('nothing that is over, called off, undated or there twice', () => {
  assert.deepEqual(keys([
    event('over', -200, { endsAt: at(-10) }), event('open-ended', -61), event('done', -5, { state: 'completed' }), event('off', 20, { state: 'cancelled' }),
    event('undated', null), event('on', -5), event('on', -5),
  ]), ['event:on']);
  assert.equal(activityOf(event('undated', null)), null);
});

test('every third one is a gem while there are both, and nothing is lost when one of them runs out', () => {
  const events = ['a', 'b', 'c', 'd', 'e'].map((id, i) => event(id, 100 + i));
  assert.deepEqual(keys(events, [gem('x'), gem('y')]), ['event:a', 'event:b', 'gem:x', 'event:c', 'event:d', 'gem:y', 'event:e']);
  assert.deepEqual(keys([], [gem('x'), gem('x'), gem('y')]), ['gem:x', 'gem:y']);
  assert.deepEqual(keys([event('a', 1)], [gem('x'), gem('y')]), ['event:a', 'gem:x', 'gem:y']);
});

test('one tile in four, and the next page of posts moves none that is already there', () => {
  const extras = ['a', 'b', 'c', 'd', 'e'], first = placeExtras(extras, 8, false), more = placeExtras(extras, 20, false);
  assert.deepEqual(first, [{ before: 1, extra: 'a' }, { before: 4, extra: 'b' }, { before: 7, extra: 'c' }]);
  assert.deepEqual(more.slice(0, 3), first);
  for (const posts of [12, 40, 200]) {
    const placed = placeExtras(Array.from({ length: 100 }, (_, i) => i), posts, false).length, share = placed / (placed + posts);
    assert.ok(share > 0.2 && share <= 0.27, `${posts} posts: ${share}`);
  }
});

test('a page with few posts goes on with the city below the last one, and one with none is made of it', () => {
  const extras = Array.from({ length: 20 }, (_, i) => i);
  const few = placeExtras(extras, 3, true);
  assert.deepEqual(few.map(one => one.before), [1, ...Array(8).fill(3)]);
  assert.equal(few.length + 3, 12);
  assert.deepEqual(few.map(one => one.extra), extras.slice(0, 9));
  assert.deepEqual(placeExtras(extras, 0, true).map(one => one.before), Array(12).fill(0));
  assert.deepEqual(placeExtras(extras, 0, false), []);
  assert.equal(placeExtras(extras, 30, true).length, 10, 'a long page needs nothing more below it');
});

test('the line counts what was loaded, and says nothing when there is nothing to count', () => {
  const of = (...events: EventListItem[]) => events.map(one => activityOf(one)!);
  assert.deepEqual(nowWords(of(event('a', -5), event('b', -30), event('c', 60)), NOW, 'Tokyo'), { count: 2, words: 'on now in Tokyo', live: true });
  // 18:20 in Tokyo: in two hours it is still today there, in ten it is not.
  assert.deepEqual(nowWords(of(event('a', 120), event('b', 600)), NOW, 'Tokyo'), { count: 1, words: 'later today in Tokyo', live: false });
  assert.deepEqual(nowWords(of(event('b', 600)), NOW, 'Tokyo'), { count: 1, words: 'coming up in Tokyo', live: false });
  assert.equal(nowWords([], NOW, 'Tokyo'), null);
  assert.equal(nowWords(of(event('a', -5)), NOW, null), null);
});
