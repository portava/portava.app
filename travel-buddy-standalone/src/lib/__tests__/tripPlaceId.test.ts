/**
 * Which id a served place is bookmarked under, and which places only the map data knows.
 *
 * Run: node --import tsx/esm --test src/lib/__tests__/tripPlaceId.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bookmarkPlaceId, isMapPlaceId } from '../tripPlaceId.ts';

const UUID = 'aaaaaaaa-0000-4000-8000-000000000001';

test('a community place has one bookmark, under its uuid, whichever surface served it', () => {
  for (const id of [UUID, `db/${UUID}`, `place:${UUID}`, `db/${UUID.toUpperCase()}`]) assert.equal(bookmarkPlaceId(id), UUID);
});

test('every other id is bookmarked as it is', () => {
  for (const id of ['node/123', 'way/7', 'relation/9', 'stop-2', 'db/123', `post:${UUID}`, `event:${UUID}`]) assert.equal(bookmarkPlaceId(id), id);
});

test('only an id of the map data names a map place', () => {
  for (const id of ['node/123', 'way/7', 'relation/9']) assert.equal(isMapPlaceId(id), true, id);
  for (const id of [UUID, `db/${UUID}`, `place:${UUID}`, 'stop-2', 'node/', 'node/12a', 'node/12/3', 'xnode/12', 'osm/node/12', '']) assert.equal(isMapPlaceId(id), false, id);
});
