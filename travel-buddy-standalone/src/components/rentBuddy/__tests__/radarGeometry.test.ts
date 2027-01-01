/** The radar: distances and directions on the globe, points that match the streets of the map, and faces that never lie about who is nearer. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { projectToWorld, unprojectFromWorld } from '../../../features/map/render/collision.ts';
import {
  AFTERGLOW, areaDistance, bearingTo, FARTHEST_KM, glowAt, isPoint, kmBetween, labelBearing, middleOf, onScreen, planRadar, radarCentre, ringLabel, RINGS, ringStepKm, zoomFor,
  type Area, type Spot,
} from '../radarGeometry.ts';

const SHIBUYA = { lat: 35.659, lng: 139.7005 };
const ROOM = { outerPx: 150, face: 48, hub: 26 };
const TOKYO: Area[] = [
  { id: 'tsukiji', lat: 35.665, lng: 139.77 }, { id: 'shibuya', lat: 35.659, lng: 139.7 }, { id: 'yanaka', lat: 35.727, lng: 139.766 },
  { id: 'koenji', lat: 35.705, lng: 139.65 }, { id: 'ebisu', lat: 35.647, lng: 139.71 }, { id: 'asakusa', lat: 35.711, lng: 139.796 },
];
const near = (a: number, b: number, by: number, what = '') => assert.ok(Math.abs(a - b) <= by, `${what} ${a} is not ${b} (within ${by})`);
const length = (p: { x: number; y: number }) => Math.hypot(p.x, p.y);

/** The same areas on every run. */
function scatter(seed: number, count: number, wide: number): Area[] {
  let at = seed;
  const next = () => { at = (at * 1103515245 + 12345) % 2147483648; return at / 2147483648; };
  return Array.from({ length: count }, (_, i) => ({ id: `b${i}`, lat: SHIBUYA.lat + (next() - 0.5) * wide, lng: SHIBUYA.lng + (next() - 0.5) * wide }));
}

function planned(...args: Parameters<typeof planRadar>) {
  const plan = planRadar(...args);
  assert.ok(plan);
  return plan;
}

test('distance and direction are those of the globe', () => {
  near(kmBetween({ lat: 51.5074, lng: -0.1278 }, { lat: 48.8566, lng: 2.3522 }), 343.6, 1.5, 'London to Paris');
  near(bearingTo({ lat: 51.5074, lng: -0.1278 }, { lat: 48.8566, lng: 2.3522 }), 148.1, 0.3, 'London to Paris');
  near(bearingTo({ lat: 0, lng: 0 }, { lat: 1, lng: 0 }), 0, 1e-9, 'north');
  near(bearingTo({ lat: 0, lng: 0 }, { lat: 0, lng: 1 }), 90, 1e-9, 'east');
  near(bearingTo({ lat: 0, lng: 0 }, { lat: 0, lng: -1 }), 270, 1e-9, 'west');
  near(bearingTo({ lat: 0, lng: 179.9 }, { lat: 0, lng: -179.9 }), 90, 1e-9, 'east across the date line');
});

test('the outer ring is the smallest round distance that holds the farthest Buddy', () => {
  assert.equal(ringStepKm(0.1) * RINGS, 0.75);
  assert.equal(ringStepKm(10.4), 4);
  assert.equal(ringStepKm(12), 4);
  assert.equal(ringStepKm(12.1), 5);
  assert.ok(ringStepKm(FARTHEST_KM) * RINGS >= FARTHEST_KM);
});

test('a point on the radar is where MapLibre draws it under this camera', () => {
  const zoom = zoomFor(SHIBUYA.lat, 12, 150);
  for (const area of TOKYO) {
    const at = onScreen(SHIBUYA, zoom, area), c = projectToWorld(SHIBUYA.lat, SHIBUYA.lng, zoom);
    const back = unprojectFromWorld(c.x + at.x, c.y + at.y, zoom);
    near(back.lat, area.lat, 1e-9); near(back.lng, area.lng, 1e-9);
    // And the rings tell the truth about it: so many points from the centre is so many kilometres.
    near(length(at) / 150 * 12, kmBetween(SHIBUYA, area), 0.03, area.id);
  }
});

test('the rings stay true to the map far north and far south', () => {
  for (const centre of [{ lat: 64.147, lng: -21.94 }, { lat: -54.8, lng: -68.3 }, { lat: 0.3, lng: 32.5 }]) {
    const zoom = zoomFor(centre.lat, 10, 150);
    for (const to of [{ lat: centre.lat, lng: centre.lng + 0.05 }, { lat: centre.lat + 0.04, lng: centre.lng }, { lat: centre.lat - 0.03, lng: centre.lng - 0.03 }])
      near(length(onScreen(centre, zoom, to)) / 15, kmBetween(centre, to), 0.05);
  }
});

test('a city on the date line stays in one piece', () => {
  const fiji = { lat: -16.8, lng: 179.98 }, zoom = zoomFor(fiji.lat, 12, 150);
  const over = onScreen(fiji, zoom, { lat: -16.8, lng: -179.98 });
  assert.ok(over.x > 0 && over.x < 150, `${over.x}`);
  near(middleOf([{ lat: 0, lng: 179 }, { lat: 0, lng: -179 }])!.lng, -180, 1e-9);
});

const order = (spots: Spot[]) => spots.map(s => s.id);
function honest(spots: Spot[], face: number) {
  for (const [i, spot] of spots.entries()) {
    if (i) assert.ok(length(spot.face) >= length(spots[i - 1]!.face) - 1e-6, `${spot.id} is farther, and must not be drawn nearer`);
    for (const other of spots.slice(0, i)) assert.ok(Math.hypot(spot.face.x - other.face.x, spot.face.y - other.face.y) >= face, `${spot.id} covers ${other.id}`);
  }
}

test('nearest first, everybody inside, nobody covered and nobody nearer than they are', () => {
  const plan = planned(SHIBUYA, TOKYO, ROOM);
  assert.deepEqual(order(plan.spots), ['shibuya', 'ebisu', 'tsukiji', 'koenji', 'yanaka', 'asakusa']);
  assert.equal(plan.outerKm, 12);
  honest(plan.spots, ROOM.face);
  for (const spot of plan.spots) assert.ok(length(spot.face) <= ROOM.outerPx + 0.01);
  // Whoever has room is drawn on their own area.
  const koenji = plan.spots.find(s => s.id === 'koenji')!;
  near(koenji.face.x, koenji.at.x, 0.01); near(koenji.face.y, koenji.at.y, 0.01);
});

test('the order holds for any crowd, also when all of them meet at one station', () => {
  for (let seed = 1; seed <= 40; seed += 1) {
    const face = seed % 2 ? 48 : 38, plan = planned(SHIBUYA, scatter(seed, 2 + (seed % 19), seed % 5 ? 0.2 : 0.004), { ...ROOM, face });
    honest(plan.spots, face);
  }
  const together = planned(SHIBUYA, Array.from({ length: 20 }, (_, i) => ({ id: `s${i}`, lat: 35.7, lng: 139.75 })), { ...ROOM, face: 38 });
  assert.equal(together.spots.length, 20);
  honest(together.spots, 38);
});

test('an area right on the centre does not cover the mark of the centre', () => {
  const [only] = planned(SHIBUYA, [{ id: 'here', ...SHIBUYA }], ROOM).spots;
  assert.ok(length(only!.face) >= ROOM.hub + ROOM.face / 2 - 0.01);
  assert.equal(only!.km, 0);
});

test('a wrong area on another continent is named, not drawn, and does not shrink the city', () => {
  const plan = planned(SHIBUYA, [...TOKYO, { id: 'lisbon', lat: 38.72, lng: -9.14 }], ROOM);
  assert.equal(plan.outerKm, 12);
  assert.ok(!order(plan.spots).includes('lisbon'));
  assert.deepEqual(plan.beyond.map(b => b.id), ['lisbon']);
});

test('a missing or impossible area is never a place on the radar', () => {
  for (const bad of [null, undefined, {}, { lat: null, lng: null }, { lat: 1 }, { lat: NaN, lng: 2 }, { lat: 91, lng: 0 }, { lat: 0, lng: 181 }]) assert.equal(isPoint(bad as never), false);
  assert.equal(middleOf([]), null);
  assert.deepEqual(planned(SHIBUYA, [], ROOM).spots, []);
});

test('the distances on the rings keep clear of the faces', () => {
  const bearing = labelBearing([{ x: 100, y: 0 }, { x: 60, y: 4 }], 150);
  assert.notEqual(bearing, 90);
});

test('the beam lights a face as it passes, and the light fades behind it', () => {
  assert.equal(glowAt(120, 120), 1);
  assert.equal(glowAt(480, 120), 1); // the second turn
  assert.ok(glowAt(140, 120) > glowAt(170, 120));
  assert.equal(glowAt(119, 120), 0); // not before it arrives
  assert.equal(glowAt(120 + 360 * AFTERGLOW, 120), 0);
  assert.ok(glowAt(5, 355) > 0.8); // over north
});

test('distances are said as roughly as the area is known', () => {
  assert.equal(areaDistance(0.08), 'under 1 km');
  assert.equal(areaDistance(2.04), '2 km');
  assert.equal(areaDistance(6.34), '6.3 km');
  assert.equal(areaDistance(12.4), '12 km');
  assert.deepEqual([0.25, 1.5, 12].map(ringLabel), ['250 m', '1.5 km', '12 km']);
});

test('the centre is the person only when the app already knows that they are in this city, and is named for what it is', () => {
  const here = { city: 'tokyo ', coords: SHIBUYA, source: 'gps_live' }, chosen = {}, areas = TOKYO;
  const known = [{ city: 'Tokyo', lat: 35.6762, lng: 139.6503 }, { city: null, lat: null, lng: null }];
  assert.deepEqual(radarCentre({ city: 'Tokyo', chosen, here, known, areas }), { ...SHIBUYA, kind: 'you' });
  assert.equal(radarCentre({ city: 'Tokyo', chosen, here: { ...here, source: 'last_known' }, known, areas })?.kind, 'last');
  // A typed or stored city has a point too, and nobody stands on it.
  assert.deepEqual(radarCentre({ city: 'Tokyo', chosen, here: { ...here, source: 'manual' }, known, areas }), { lat: 35.6762, lng: 139.6503, kind: 'city' });
  // "Use my current location" gives a city and the point of the person, which is not its middle.
  assert.equal(radarCentre({ city: 'Cebu', chosen: { lat: 10.3, lng: 123.9, own: true }, here: null, known, areas: [] })?.kind, 'you');
  // In another city the person is somewhere else.
  assert.deepEqual(radarCentre({ city: 'Lisbon', chosen: { lat: 38.72, lng: -9.14 }, here, known, areas: [] }), { lat: 38.72, lng: -9.14, kind: 'city' });
  // The place of the account names the city without a point: the list behind it is asked too.
  assert.equal(radarCentre({ city: 'Tokyo', chosen, here: null, known: [{ city: 'Tokyo', lat: null, lng: null }, ...known], areas })?.kind, 'city');
  // The point that came with the choice goes before a known one.
  assert.equal(radarCentre({ city: 'Tokyo', chosen: { lat: 35.7, lng: 139.7 }, here: null, known, areas })?.lat, 35.7);
  assert.equal(radarCentre({ city: 'Cebu', chosen, here, known, areas })?.kind, 'middle');
  assert.equal(radarCentre({ city: 'Cebu', chosen, here, known, areas: [] }), null);
});

test('without room for a ring there is no plan, and the search for a free place does not run for ever', () => {
  // A page that is covered by the next one measures 0 in a browser, which leaves a ring of less than nothing.
  for (const outerPx of [0, -29, NaN, Infinity]) assert.equal(planRadar(SHIBUYA, TOKYO, { ...ROOM, outerPx }), null);
  assert.equal(planned(SHIBUYA, TOKYO, { ...ROOM, outerPx: 1 }).spots.length, TOKYO.length);
  assert.equal(planned({ lat: 90, lng: 0 }, [{ id: 'pole', lat: 89.9, lng: 40 }], ROOM).spots.length, 1);
  assert.equal(planRadar({ lat: NaN, lng: 0 }, TOKYO, ROOM), null);
});
