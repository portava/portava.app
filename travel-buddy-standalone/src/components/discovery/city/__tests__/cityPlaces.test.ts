/**
 * What the city page works out from what is loaded: the parts of the city, what is on today, and where places lie.
 *
 * Run with: node --import tsx/esm --test src/components/discovery/city/__tests__/cityPlaces.test.ts
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DiscoveryPlace } from '../../../../services/discovery.ts';
import type { EventListItem } from '../../../../services/events.ts';
import { eachPlaceOnce, eventsOfToday, neighborhoodsOf, plotPlaces } from '../cityPlaces.ts';

const place = (id: string, name: string, more: Partial<DiscoveryPlace> = {}) => ({ id, name, ...more }) as DiscoveryPlace;
const event = (id: string, startsAt: string, more: Partial<EventListItem> = {}) => ({ id, title: id, startsAt, endsAt: null, timezone: 'Asia/Tokyo', state: 'open', ...more }) as EventListItem;

describe('eachPlaceOnce', () => {
  it('keeps the first copy of a place that came in several lists, by its own id or its catalogue id', () => {
    const all = eachPlaceOnce([place('db/1', 'Pier'), place('node/7', 'Kiosk', { canonicalPlaceId: 'c' })], [place('1', 'Pier again'), place('way/9', 'Kiosk again', { canonicalPlaceId: 'c' }), place('2', 'Market')]);
    assert.deepEqual(all.map(one => one.name), ['Pier', 'Kiosk', 'Market']);
  });

  it('knows a copy that came without the catalogue id', () => {
    const all = eachPlaceOnce([place('db/1', 'Pier', { canonicalPlaceId: 'c' })], [place('comm/1', 'Pier again'), place('node/3', 'Pier once more', { canonicalPlaceId: 'c' }), place('comm/2', 'Market')]);
    assert.deepEqual(all.map(one => one.name), ['Pier', 'Market']);
    const chain = eachPlaceOnce([place('comm/1', 'Pier')], [place('db/1', 'Pier again', { canonicalPlaceId: 'c' })], [place('node/3', 'Pier once more', { canonicalPlaceId: 'c' })]);
    assert.deepEqual(chain.map(one => one.name), ['Pier']);
  });
});

describe('neighborhoodsOf', () => {
  it('names a part of the city only when two different places name it, the fullest first', () => {
    const areas = neighborhoodsOf([
      place('1', 'Golden Gai', { neighborhood: 'Shinjuku' }), place('2', 'Shinjuku Gyoen', { neighborhood: ' shinjuku ' }),
      place('3', 'Nezu Shrine', { neighborhood: 'Yanaka' }), place('4', 'Kayaba Coffee', { neighborhood: 'Yanaka' }), place('5', 'Yanaka Ginza', { neighborhood: 'Yanaka' }),
      place('6', 'Senso-ji', { neighborhood: 'Asakusa' }), place('7', 'Senso-ji ', { neighborhood: 'Asakusa' }), place('8', 'Somewhere'),
    ], 'Tokyo');
    assert.deepEqual(areas.map(area => [area.name, area.places.length]), [['Yanaka', 3], ['Shinjuku', 2]]);
  });
  it('does not call the city a part of itself', () => {
    assert.deepEqual(neighborhoodsOf([place('1', 'a', { neighborhood: 'Tokyo' }), place('2', 'b', { neighborhood: 'tokyo' })], 'Tokyo, Japan'), []);
  });
});

describe('eventsOfToday', () => {
  const now = new Date('2026-12-30T13:00:00Z'); // ten at night in Tokyo
  it('puts what is on first, then what still starts today on the clock of the city', () => {
    const today = eventsOfToday([
      event('tomorrow there', '2026-12-30T15:30:00Z'), event('late tonight', '2026-12-30T14:00:00Z'),
      event('on now', '2026-12-30T12:00:00Z', { endsAt: '2026-12-30T14:00:00Z' }), event('said to be on', '2026-12-30T11:00:00Z', { state: 'started' }),
    ], now);
    assert.deepEqual(today.map(one => [one.event.id, one.on]), [['said to be on', true], ['on now', true], ['late tonight', false]]);
  });
  it('leaves out what is over, cancelled or without a time, and does not guess that something without an end is on', () => {
    assert.deepEqual(eventsOfToday([
      event('over', '2026-12-30T09:00:00Z', { endsAt: '2026-12-30T10:00:00Z' }), event('cancelled', '2026-12-30T14:00:00Z', { state: 'cancelled' }),
      event('began without an end', '2026-12-30T12:00:00Z'), event('no time', null as unknown as string),
    ], now), []);
  });
});

describe('plotPlaces', () => {
  it('lays places out as they lie to each other, north up, and leaves out one that is far away', () => {
    const points = plotPlaces([
      place('nw', 'a', { lat: 35.70, lng: 139.70 }), place('se', 'b', { lat: 35.66, lng: 139.78 }), place('mid', 'c', { lat: 35.68, lng: 139.74 }),
      place('mid2', 'd', { lat: 35.685, lng: 139.745 }), place('osaka', 'e', { lat: 34.69, lng: 135.50 }), place('nowhere', 'f'),
    ]);
    assert.deepEqual(points.map(point => point.key), ['nw', 'se', 'mid', 'mid2']);
    assert.deepEqual([points[0]!.x, points[0]!.y, points[1]!.x, points[1]!.y], [0, 0, 1, 1]);
  });
  it('draws nothing for a single position', () => assert.deepEqual(plotPlaces([place('1', 'a', { lat: 1, lng: 1 }), place('2', 'b')]), []));
});
