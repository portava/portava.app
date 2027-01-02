/**
 * compassMiniMapShared — formatDistanceKm precise rounding
 *
 * No prior test asserted exact output values for the Compass mini-map's
 * distance formatter (existing CompassChatBlocks tests only check the label
 * ends in "km"/"m"). This locks down the three rounding tiers so a future
 * refactor of the shared utility can't silently introduce a unit mismatch
 * (e.g. displaying raw km as "m", or dropping the km/m boundary).
 *
 * Pure-logic test — runs under node:test (see scripts/run-node-tests.mjs).
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { formatDistanceKm, miniMapViewport } from '../compassMiniMapShared.ts';

describe('formatDistanceKm', () => {
  test('formats sub-kilometre distances as rounded meters', () => {
    assert.equal(formatDistanceKm(0.85), '850 m');
    assert.equal(formatDistanceKm(0.001), '1 m');
    assert.equal(formatDistanceKm(0), '0 m');
  });

  test('formats distances under 10km with one decimal place', () => {
    assert.equal(formatDistanceKm(1.5), '1.5 km');
    assert.equal(formatDistanceKm(9.96), '10.0 km');
    assert.equal(formatDistanceKm(1), '1.0 km');
  });

  test('formats distances 10km and above as whole kilometers', () => {
    assert.equal(formatDistanceKm(10), '10 km');
    assert.equal(formatDistanceKm(42.4), '42 km');
    assert.equal(formatDistanceKm(1234.6), '1235 km');
  });

  test('rounds at the 1km boundary consistently (no double count / gap)', () => {
    // Just under 1km rounds to meters; at/just over 1km switches to the km tier.
    assert.equal(formatDistanceKm(0.9996), '1000 m');
    assert.equal(formatDistanceKm(1.0001), '1.0 km');
  });
});

describe('miniMapViewport', () => {
  const y = (lat: number) => 0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI);
  /** Where a point stands on the map, from its top left corner. */
  const on = (p: { lat: number; lng: number }, view: { center: [number, number]; zoom: number }, size: { width: number; height: number }) => {
    const world = 512 * 2 ** view.zoom;
    return { x: size.width / 2 + ((p.lng - view.center[0]) / 360) * world, y: size.height / 2 + (y(p.lat) - y(view.center[1])) * world };
  };
  const size = { width: 300, height: 138 };
  const cases = {
    'a column, as on the iPhone': [{ lat: 35.66, lng: 139.7 }, { lat: 35.67, lng: 139.7 }, { lat: 35.68, lng: 139.7 }],
    'a row': [{ lat: 10.3, lng: 123.8 }, { lat: 10.3, lng: 123.99 }],
    'far apart in the north': [{ lat: 69.6, lng: 18.9 }, { lat: 59.9, lng: 10.7 }],
  };
  for (const [name, points] of Object.entries(cases)) {
    test(`every pin is whole: ${name}`, () => {
      const view = miniMapViewport(points, size)!;
      for (const p of points) {
        const at = on(p, view, size);
        assert.ok(at.x >= 21.9 && at.x <= size.width - 21.9 && at.y >= 21.9 && at.y <= size.height - 21.9, JSON.stringify(at));
      }
    });
  }
  test('one pin stands in the middle with its surroundings, and none gives no map', () => {
    assert.deepEqual(miniMapViewport([], size), null);
    const view = miniMapViewport([{ lat: 35.66, lng: 139.7 }], size)!;
    assert.equal(view.zoom, 13.5);
    assert.ok(Math.abs(view.center[0] - 139.7) < 1e-9 && Math.abs(view.center[1] - 35.66) < 1e-9);
  });
});
