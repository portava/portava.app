/**
 * The viewer's own layover, read out of the trip's map projection and made into something the map can draw
 * (census-trips TR425). What the server sends is pinned in artifacts/api-server/src/test/tripLayoverMapLayer.test.ts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { haversineKm, nextStopOf, optimizeToday, routeLengthKm, tripToMapObjects, type TripMapSource, type TripStop } from '../tripMapModel.ts';
import { composeTripMap } from '../tripMapSources.ts';
import type { Layer, MapPoint, ProjectionRead, TripMapProjection } from '../tripMapProjection.ts';
import { belowItsPlace, layoverMapObject, layoverMarker, layoverTitle, layoversNotDrawn, layoversUnread, ownLayovers } from '../tripLayoverPoints.ts';
import { mapObjectToEntity } from '../../../../types/mapTypes.ts';
import { isRenderable } from '../../../../types/mapObjects.ts';
import type { TripPlanItem } from '../../../../types/models.ts';

const SESSION = '50000000-0000-4000-8000-000000000001';
/** One item of `safetyPoints`, as the server writes it. */
const POINT: MapPoint = {
  id: SESSION, kind: 'layover', lat: 51.47, lng: -0.4543, label: 'London (LHR)',
  meta: { sessionId: SESSION, startsAt: '2027-06-02T11:00:00.000Z', endsAt: '2027-06-02T17:00:00.000Z', underWay: true, iata: 'LHR' },
};
const ENDPOINT: MapPoint = { id: 'seg:from', kind: 'transport_endpoint', lat: 38.7, lng: -9.1, label: 'Santa Apolónia' };

const projection = (safetyPoints: Layer<MapPoint>, extra: Record<string, unknown> = {}): TripMapProjection => ({ tripId: 't1', safetyPoints, ...extra }) as unknown as TripMapProjection;
const read = (p: TripMapProjection): ProjectionRead => ({ state: 'ok', projection: p });
const ok = (...items: MapPoint[]): Layer<MapPoint> => ({ status: 'ok', items });

test('the layover is read out of the safety / logistics layer, and nothing else in it is one', () => {
  const other: MapPoint = { ...POINT, id: 'sr1', kind: 'safe_return' }; // whatever it carries, it does not say that it is a layover
  assert.deepEqual(ownLayovers(projection(ok(ENDPOINT, other, POINT))), [
    { sessionId: SESSION, title: 'Your layover in London (LHR)', lat: 51.47, lng: -0.4543, endsAt: '2027-06-02T17:00:00.000Z', underWay: true },
  ]);
});

test('it says whose it is and where, with what is known of the airport', () => {
  assert.equal(layoverTitle('London (LHR)', 'LHR'), 'Your layover in London (LHR)');
  assert.equal(layoverTitle('LHR', 'LHR'), 'Your layover at LHR');
  assert.equal(layoverTitle('London', null), 'Your layover in London');
  for (const nothing of [null, undefined, '', '  ', 7]) assert.equal(layoverTitle(nothing, 'LHR'), 'Your layover');
});

const on = (id: string, day: unknown, over: Partial<MapPoint> = {}): MapPoint => ({ ...POINT, id, ...over, meta: { ...POINT.meta, sessionId: id, day } });
const titles = (...items: MapPoint[]) => ownLayovers(projection(ok(...items))).map((l) => l.title);

test('on the way out and on the way back through one airport: the day tells the two apart, and only then is it said', () => {
  const doha = { lat: 25.27, lng: 51.61, label: 'Doha (DOH)' };
  assert.deepEqual(titles(on('out', '2027-06-02'), on('back', '2027-06-20'), on('other', '2027-06-20', doha)),
    ['Your layover in London (LHR), Jun 2', 'Your layover in London (LHR), Jun 20', 'Your layover in Doha (DOH)']);
  assert.deepEqual(titles(on('out', '2027-06-02')), ['Your layover in London (LHR)']);
  // A server that does not say the day yet, or something that is none.
  for (const day of [undefined, null, '', 20270602]) assert.deepEqual(titles(on('out', day), on('back', day)), ['Your layover in London (LHR)', 'Your layover in London (LHR)']);
});

test('markers at one place are drawn under each other, the first at the place itself, so that each can be seen and opened', () => {
  const at = (lat: number, lng: number) => ({ lat, lng });
  const layovers = [at(51.47, -0.4543), at(25.27, 51.61), at(51.47, -0.4543), at(51.47, -0.4543)];
  assert.deepEqual(layovers.map((_, i) => belowItsPlace(layovers, i)), [undefined, undefined, [0, 56], [0, 112]]);
  assert.equal(belowItsPlace(layovers, -1), undefined, 'a marker that is not among them stays where it is');
});

test('a point that could not be drawn or opened is left out, never placed at 0,0', () => {
  const broken: unknown[] = [
    { ...POINT, lat: '51.47' }, { ...POINT, lng: Number.NaN }, { ...POINT, lat: null, lng: null },
    { ...POINT, meta: {} }, { ...POINT, meta: undefined }, { ...POINT, meta: { sessionId: ' ' } }, null,
  ];
  assert.deepEqual(ownLayovers(projection(ok(...(broken as MapPoint[])))), []);
});

test('an older server, which sends no layover and no list of them: nothing is found, and nothing is claimed', () => {
  const old = projection(ok(ENDPOINT));
  assert.deepEqual(ownLayovers(old), []);
  assert.deepEqual(layoversNotDrawn(old), []);
  assert.equal(layoversUnread(read(old)), false);
  // Its layer can be unread for a reason of its own. That says nothing about a layover it has never heard of.
  assert.equal(layoversUnread(read(projection({ status: 'unread', reason: 'trip_transport_segments could not be read' }))), false);
});

test('whether it could not be read is told apart from none', () => {
  const unread: Layer<MapPoint> = { status: 'unread', reason: 'your layovers on this trip could not be read' };
  assert.equal(layoversUnread(read(projection(unread, { layoversNotDrawn: [] }))), true);
  assert.deepEqual(ownLayovers(projection(unread, { layoversNotDrawn: [] })), []);
  assert.equal(layoversUnread(read(projection(ok(), { layoversNotDrawn: [] }))), false, 'read, and there is none');
  for (const detail of ['HTTP 503', 'Could not load trip information.', 'TRIP_PROJECTION_SCHEMA_MISMATCH']) assert.equal(layoversUnread({ state: 'unavailable', detail }), true, detail);
  for (const detail of ['HTTP 401', 'HTTP 403', 'HTTP 404']) assert.equal(layoversUnread({ state: 'unavailable', detail }), false, `${detail}: a visitor of the trip, who has no layover on it`);
  assert.equal(layoversUnread({ state: 'off' }), false, 'nothing is asked, so nothing is missing');
});

test('one at an airport without a known position is named and not placed', () => {
  const p = projection(ok(), { layoversNotDrawn: [
    { id: SESSION, label: 'Nowhere (QQQ)', iata: 'QQQ', reason: 'airport_has_no_known_position' },
    { id: 's2', label: null, iata: null, reason: 'airport_has_no_known_position' }, { label: 'no id' }, null, 'nonsense',
  ] });
  assert.deepEqual(layoversNotDrawn(p), [{ sessionId: SESSION, title: 'Your layover in Nowhere (QQQ)' }, { sessionId: 's2', title: 'Your layover' }]);
  assert.deepEqual(ownLayovers(p), []);
});

test('on the map it is one point of the Trips layer that opens /layover/<id>', () => {
  const [l] = ownLayovers(projection(ok(POINT)));
  const obj = layoverMapObject('t1', l!);
  assert.ok(isRenderable(obj));
  assert.deepEqual(obj.geometry, { type: 'Point', coordinates: [-0.4543, 51.47] }, 'a point, and no line to or from it');
  assert.equal(obj.interaction?.detailRoute, `/layover/${SESSION}`);
  assert.deepEqual(obj.interaction?.actions, ['view'], 'nobody can meet at it, save it or share it: it is not a place');
  assert.equal(obj.expiresAt, '2027-06-02T17:00:00.000Z');
  const entity = mapObjectToEntity(obj)!;
  assert.deepEqual([entity.type, entity.lat, entity.lng, entity.detailRoute], ['trips', 51.47, -0.4543, `/layover/${SESSION}`]);
  assert.deepEqual(layoverMarker(entity), { title: 'Your layover in London (LHR)', route: `/layover/${SESSION}` });
});

test('no other marker is taken for a layover', () => {
  const source: TripMapSource = {
    tripId: 't1', stops: [{ id: 'a', title: 'Your layover in London (LHR)', lat: 1, lng: 2, orderIndex: 0, detailRoute: `/layover/${SESSION}` }],
    lodging: { id: 'l', title: 'Hotel', lat: 1, lng: 2 },
  };
  for (const o of tripToMapObjects(source)) assert.equal(layoverMarker({ payload: o }), null, o.id);
  for (const payload of [null, undefined, {}, 'layover', { payload: { role: 'layover' } }, { title: 'x', payload: { role: 'layover' }, interaction: {} }]) assert.equal(layoverMarker({ payload }), null);
});

// ── What the point must never do ─────────────────────────────────────────────

const stop = (id: string, orderIndex: number, lat: number, lng: number): TripStop => ({ id, title: id, lat, lng, orderIndex });
/** The row a layover has in the plan: without coordinates. */
const row = (over: Partial<TripPlanItem>): TripPlanItem => ({
  id: 'x', tripId: 't1', creatorId: 'u1', title: 'x', category: 'activity', status: 'confirmed', sourceType: 'manual', sourceId: null, dayDate: '2027-06-02',
  startsAt: null, endsAt: null, locationName: null, notes: null, sortOrder: 0, visibility: 'members', lat: null, lng: null, locationIsPrivate: false, warnings: [],
  createdAt: '2027-06-01T00:00:00.000Z', updatedAt: '2027-06-01T00:00:00.000Z', ...over,
});

test('the trip does not know the point: no route, no distance, no order of the day and no next stop runs by way of London', () => {
  const tokyo = [stop('sushi', 0, 35.66, 139.70), stop('museum', 1, 35.71, 139.77)];
  const { source } = composeTripMap({
    tripId: 't1', now: '2027-06-02T12:00:00.000Z',
    planItems: [
      row({ id: 'layover-row', title: 'Layover in London (LHR)', category: 'layover' as never, sourceType: 'layover_session' as never, sourceId: SESSION, startsAt: '2027-06-02T11:00:00.000Z', endsAt: '2027-06-02T17:00:00.000Z', locationIsPrivate: true }),
      ...tokyo.map((s) => row({ id: s.id, title: s.id, lat: s.lat, lng: s.lng, sortOrder: s.orderIndex })),
    ],
  });
  assert.deepEqual(source.stops?.map((s) => s.id), ['sushi', 'museum']);
  assert.equal(nextStopOf(source.stops ?? [], '2027-06-02T12:00:00.000Z')?.id, 'sushi');
  assert.ok(routeLengthKm(source.stops ?? []) < 20, 'within Tokyo');
  assert.ok(optimizeToday(source.stops ?? [], { now: '2027-06-02T12:00:00.000Z' }).distanceKm.proposed < 20);
  const drawn = tripToMapObjects(source, { now: '2027-06-02T12:00:00.000Z' });
  assert.ok(!drawn.some((o) => o.payload?.role === 'layover'), 'it comes beside these, not among them');
  assert.ok(haversineKm({ lat: POINT.lat, lng: POINT.lng }, { lat: 35.66, lng: 139.70 }) > 9_000, 'this is how far it would have been');
});
