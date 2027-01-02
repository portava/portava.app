/** "0 places" is an answer, so it stands only where one came. Run: node --import tsx/esm --test src/components/discovery/__tests__/mapPlacesLine.test.ts */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mapPlacesLine, placesOnMap } from '../mapPlacesLine.ts';

describe('what the map knows about its places', () => {
  const map = { asked: true, brings: true, count: 0, loading: false, failed: false, own: null };
  for (const [name, over, known] of [
    ['read, and there are none', {}, 'read'],
    ['still loading', { loading: true }, 'loading'],
    ['nothing could be read', { failed: true }, 'failed'],
    ['asked for again after that', { failed: true, loading: true }, 'loading'],
    ['drawn places are counted, whatever failed or loads since', { count: 3, failed: true, loading: true }, 'read'],
    ['not asked for: the passport, another hour, no city chosen', { asked: false, failed: true }, 'off'],
    ['not asked for, but some are drawn', { asked: false, count: 1 }, 'read'],
    ['their own request failed, while the rest of the map was read', { own: { loading: false, failed: true } }, 'failed'],
    ['their own request runs, while the rest of the map failed', { failed: true, own: { loading: true, failed: false } }, 'loading'],
    ['their own request found none, while the rest of the map failed', { failed: true, own: { loading: false, failed: false } }, 'read'],
    ['the older path answered, which never brings places, and nobody asked for them on their own', { brings: false }, 'off'],
    ['the same, but some are drawn from before', { brings: false, count: 2 }, 'read'],
    ['the same, and their own request found none', { brings: false, own: { loading: false, failed: false } }, 'read'],
    ['which path answers is not known yet', { brings: false, loading: true }, 'loading'],
    ['neither path answered', { brings: false, failed: true }, 'failed'],
  ] as const) it(`${name}: ${known}`, () => { assert.equal(placesOnMap({ ...map, ...over }), known); });
});

describe('the line at the bottom of the map', () => {
  const line = (over: object) => mapPlacesLine({ count: 0, failed: false, loading: false, partial: false, narrow: false, ...over });
  it('gives a number only when there is one', () => {
    assert.deepEqual([line({}), line({ count: 1 }), line({ count: 12 }), line({ partial: true })], ['0 places', '1 place', '12 places', '0 places · Some unavailable']);
    assert.deepEqual([line({ failed: true }), line({ loading: true })], ['Places did not load', 'Loading places…']);
  });
  it('is short on a small phone, and says the same', () => {
    assert.deepEqual([line({ failed: true, narrow: true }), line({ loading: true, narrow: true }), line({ count: 2, narrow: true })], ['Not loaded', 'Loading…', '2 places']);
  });
});
