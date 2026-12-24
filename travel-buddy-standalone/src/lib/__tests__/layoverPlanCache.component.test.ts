/**
 * layoverPlanCache — census §16 L151 and §20 L233, the CLIENT half.
 *
 * ── WHAT THIS PINS ───────────────────────────────────────────────────────────
 * `layoverDeadlineCache` says in its own header what it deliberately does NOT
 * cache: *"Only the deadline and its certification instants. Not the plan, not
 * the map, not the envelope … §16 gives each of those its own row (L151-L155)
 * and each is a separate decision about what may be shown from a cache."*
 *
 * This is two of those decisions, made explicitly:
 *   L151  the AIRPORT and the certified AREA (the envelope's two radii). Not a
 *         route — there is no routed provider, and a cache cannot invent one.
 *   L233  the PLAN, so a traveller who lost signal after leaving still has the
 *         stops they were going to, captioned last-certified.
 *
 * ── WHAT WOULD TURN THIS RED ─────────────────────────────────────────────────
 * The failure this file is built against is a cache that RENEWS the bound it
 * stores — writing a fresh `staleAfter` at write time turns an hour-old plan
 * into a current one, which is the single thing §16 exists to prevent. So
 * `staleAfter` is asserted byte-for-byte against what was handed in, and every
 * rejection path (no bundle, another session's record, an unknown version,
 * unparseable bytes) is asserted to answer `null` rather than a partial record.
 */
import assert from 'node:assert/strict';

import AsyncStorage from '@react-native-async-storage/async-storage';
import type { LayoverOfflineBundle, LayoverSafeEnvelope } from '../../services/layover.ts';
import {
  CACHED_PLAN_VERSION,
  cacheCertifiedPlan,
  cachedPlanKey,
  readCachedPlan,
} from '../layoverPlanCache.ts';

/** The server's own bundle shape (LayoverDegradedService.buildOfflineBundle). */
function bundle(over: Partial<LayoverOfflineBundle> = {}): LayoverOfflineBundle {
  return {
    bundleVersion: '2026.09.08-1',
    sessionId: 'sess-1',
    certifiedAt: '2026-09-22T09:00:00.000Z',
    staleAfter: '2026-09-22T09:15:00.000Z',
    certification: {} as LayoverOfflineBundle['certification'],
    returnDeadline: {
      hardReturnTime: '2026-09-22T13:00:00.000Z',
      hardReturnLocal: '16:00',
      returnState: 'NORMAL',
      bufferMinutes: 170,
      returnReminderAt: null,
    },
    airport: {
      iataCode: 'IST',
      name: 'Istanbul Airport',
      city: 'Istanbul',
      country: 'Türkiye',
      timezone: 'Europe/Istanbul',
      lat: 41.2753,
      lng: 28.7519,
      terminalInfo: null,
    },
    mapGeometry: { available: false, value: null, reason: 'no_envelope_geometry' },
    route: { available: false, value: null, reason: 'no_routing_provider' },
    flightStatus: { available: false, value: null, reason: 'no_flight_feed' },
    crewMeetingPoint: { available: false, value: null, reason: 'no_crew_storage' },
    translationPhrases: { available: false, value: null, reason: 'no_phrase_catalogue' },
    stops: [
      { title: 'Blue Mosque', durationMin: 60, travelMin: 45, insideAirport: false },
      { title: 'Lounge', durationMin: 30, travelMin: 0, insideAirport: true },
    ],
    ...over,
  } as LayoverOfflineBundle;
}

const SCHEDULE = {
  usableMinutes: 180,
  departureTime: '2026-09-22T15:00:00.000Z',
  boardingTime: '2026-09-22T14:30:00.000Z',
};

const ENVELOPE: LayoverSafeEnvelope = {
  centre: { lat: 41.2753, lng: 28.7519 },
  radiusMetres: 42_000,
  usableMinutes: 180,
  maxOneWayMinutes: 60,
  basis: 'straight_line_lower_bound',
  certifiedOutward: true,
  certifiedInward: false,
  confidence: 'LOW',
  uncertaintyBudgetMinutes: 20,
  plannedMaxOneWayMinutes: 45,
  plannedRadiusMetres: 31_000,
};

beforeEach(async () => {
  await AsyncStorage.clear();
});

// Run under jest (not the node:test runner) because the module under test
// writes through AsyncStorage, whose native module is null outside jest-expo —
// jest.config.js maps it to the official in-memory mock. `assert/strict` is
// kept for the assertions themselves so the failure messages name the field.

test('a written plan reads back with the server bound VERBATIM', async () => {
  const b = bundle();
  assert.equal(await cacheCertifiedPlan('sess-1', b, ENVELOPE, SCHEDULE), true);

  const rec = await readCachedPlan('sess-1');
  assert.ok(rec);
  // THE LOAD-BEARING ASSERTION: not extended, not renewed, not recomputed.
  assert.equal(rec.staleAfter, b.staleAfter);
  assert.equal(rec.certifiedAt, b.certifiedAt);
  assert.equal(rec.bundleVersion, b.bundleVersion);
  assert.equal(rec.airport.iataCode, 'IST');
  assert.equal(rec.airport.timezone, 'Europe/Istanbul');
  assert.deepEqual(rec.stops.map((s) => s.title), ['Blue Mosque', 'Lounge']);
  assert.equal(rec.stops[1]?.insideAirport, true);
  // L151's AREA half: the certified radii, both of them, and nothing derived.
  assert.equal(rec.envelope?.radiusMetres, 42_000);
  assert.equal(rec.envelope?.plannedRadiusMetres, 31_000);
  assert.equal(rec.envelope?.usableMinutes, 180);
  // L156's inputs: the certified window and the schedule it assumed, which are
  // the only things `localReplan` can be asked with offline.
  assert.equal(rec.schedule?.usableMinutes, 180);
  assert.equal(rec.schedule?.departureTime, SCHEDULE.departureTime);
  assert.equal(rec.schedule?.boardingTime, SCHEDULE.boardingTime);
});

test('an absent schedule is stored as absent, so the replan rule cannot be asked', async () => {
  assert.equal(await cacheCertifiedPlan('sess-1', bundle(), ENVELOPE), true);
  const rec = await readCachedPlan('sess-1');
  // `null`, never a fabricated schedule: a rule asked with invented inputs
  // would answer, and its answer would be about nothing.
  assert.equal(rec?.schedule, null);
});

test('a plan with NO stops is a real answer and is stored as one', async () => {
  assert.equal(await cacheCertifiedPlan('sess-1', bundle({ stops: [] }), null), true);
  const rec = await readCachedPlan('sess-1');
  assert.ok(rec);
  assert.deepEqual(rec.stops, []);
  // No envelope was published for this airport; the absence is stored as an
  // absence and never as a zero-radius disc, which would block everything.
  assert.equal(rec.envelope, null);
});

test('no bundle writes NOTHING and leaves an existing record standing', async () => {
  await cacheCertifiedPlan('sess-1', bundle(), ENVELOPE, SCHEDULE);
  assert.equal(await cacheCertifiedPlan('sess-1', null, ENVELOPE, SCHEDULE), false);
  assert.equal(await cacheCertifiedPlan('sess-1', undefined, ENVELOPE, SCHEDULE), false);

  const rec = await readCachedPlan('sess-1');
  // A response that said nothing about the plan is not a reason to take the
  // traveller's last one away.
  assert.ok(rec);
  assert.equal(rec.stops.length, 2);
});

test('another session’s record is never served', async () => {
  await cacheCertifiedPlan('sess-1', bundle(), ENVELOPE, SCHEDULE);
  const raw = await AsyncStorage.getItem(cachedPlanKey('sess-1'));
  assert.ok(raw);
  await AsyncStorage.setItem(cachedPlanKey('sess-2'), raw);
  assert.equal(await readCachedPlan('sess-2'), null);
});

test('an unknown stored version, and junk bytes, both read as nothing cached', async () => {
  await AsyncStorage.setItem(
    cachedPlanKey('sess-1'),
    JSON.stringify({ v: CACHED_PLAN_VERSION + 1, sessionId: 'sess-1' }),
  );
  assert.equal(await readCachedPlan('sess-1'), null);

  await AsyncStorage.setItem(cachedPlanKey('sess-1'), '{not json');
  assert.equal(await readCachedPlan('sess-1'), null);
});

test('a bundle without certification instants is refused rather than half-stored', async () => {
  assert.equal(
    await cacheCertifiedPlan('sess-1', bundle({ certifiedAt: '' }), ENVELOPE),
    false,
  );
  assert.equal(await readCachedPlan('sess-1'), null);
});

// ── §16 L154 — the crew meeting point survives the network dying (§48) ───────
//
// WHAT WOULD TURN THIS RED. The server now puts the traveller's own crew
// meeting point on the bundle, but the cache stored only the plan, the airport
// and the area — so the one crew fact worth having offline was dropped at the
// moment it mattered. And each "no" must survive too: a crew read that FAILED
// (`crew_unreadable`) re-read as "nothing saved" is the failed-read-as-empty
// defect, offline, where it cannot be checked.

test('L154: a cached crew meeting point reads back verbatim', async () => {
  const b = bundle({ crewMeetingPoint: { available: true, value: 'Gate D4 Starbucks', reason: null } });
  assert.equal(await cacheCertifiedPlan('sess-1', b, ENVELOPE, SCHEDULE), true);
  const rec = await readCachedPlan('sess-1');
  assert.deepEqual(rec?.crewMeetingPoint, { available: true, value: 'Gate D4 Starbucks', reason: null });
});

test('L154: the server’s reason for no meeting point is kept, not flattened to "nothing"', async () => {
  const b = bundle({ crewMeetingPoint: { available: false, value: null, reason: 'crew_unreadable' as never } });
  assert.equal(await cacheCertifiedPlan('sess-1', b, ENVELOPE, SCHEDULE), true);
  const rec = await readCachedPlan('sess-1');
  assert.deepEqual(rec?.crewMeetingPoint, { available: false, value: null, reason: 'crew_unreadable' });
});

test('L154: an available point with a blank label is stored as no label', async () => {
  const b = bundle({ crewMeetingPoint: { available: true, value: '   ', reason: null } });
  assert.equal(await cacheCertifiedPlan('sess-1', b, ENVELOPE, SCHEDULE), true);
  const rec = await readCachedPlan('sess-1');
  assert.equal(rec?.crewMeetingPoint?.available, false);
  assert.equal(rec?.crewMeetingPoint?.value, null);
});

test('L154: a record written before the field existed reads with the point ABSENT, not invented', async () => {
  assert.equal(await cacheCertifiedPlan('sess-1', bundle(), ENVELOPE, SCHEDULE), true);
  const raw = JSON.parse((await AsyncStorage.getItem(cachedPlanKey('sess-1')))!);
  delete raw.crewMeetingPoint;
  await AsyncStorage.setItem(cachedPlanKey('sess-1'), JSON.stringify(raw));
  const rec = await readCachedPlan('sess-1');
  assert.ok(rec, 'the rest of an older record is still served');
  assert.equal(rec.crewMeetingPoint, null);
});

test('L155: cached return phrases read back verbatim', async () => {
  const set = { language: 'th', languageName: 'Thai', phrases: [{ key: 'please_help', english: 'Please help me.', local: 'ช่วยด้วย' }] };
  const b = bundle({ translationPhrases: { available: true, value: set, reason: null } });
  assert.equal(await cacheCertifiedPlan('sess-1', b, ENVELOPE, SCHEDULE), true);
  const rec = await readCachedPlan('sess-1');
  assert.deepEqual(rec?.translationPhrases, { available: true, value: set, reason: null });
});

test('L155: the server’s reason for no phrases is kept', async () => {
  const b = bundle({ translationPhrases: { available: false, value: null, reason: 'language_not_in_catalogue' } });
  assert.equal(await cacheCertifiedPlan('sess-1', b, ENVELOPE, SCHEDULE), true);
  const rec = await readCachedPlan('sess-1');
  assert.deepEqual(rec?.translationPhrases, { available: false, value: null, reason: 'language_not_in_catalogue' });
});

test('L155: a phrase missing its English is not shown with a sentence missing — the set is dropped whole', async () => {
  const set = { language: 'th', languageName: 'Thai', phrases: [{ key: 'please_help', english: '', local: 'ช่วยด้วย' }] };
  const b = bundle({ translationPhrases: { available: true, value: set, reason: null } as never });
  assert.equal(await cacheCertifiedPlan('sess-1', b, ENVELOPE, SCHEDULE), true);
  const rec = await readCachedPlan('sess-1');
  assert.equal(rec?.translationPhrases?.available, false);
  assert.equal(rec?.translationPhrases?.value, null);
});

import type { LayoverPhraseSet } from '../../services/layover.ts';
test('L155: multilingual return and per-stop contexts survive the real device cache', async () => {
  const phrase = { key: 'where_is_stop', english: 'Where is Garden?', local: 'Où se trouve Garden ?' };
  const set: LayoverPhraseSet = { language: 'fr', languageName: 'French', phrases: [phrase], reviewStatus: 'native_review_pending',
    languageOptions: [{ language: 'fr', languageName: 'French', phrases: [phrase], stops: [{ stopTitle: 'Garden', phrases: [phrase] }] },
      { language: 'en', languageName: 'English', phrases: [{ ...phrase, local: phrase.english }], stops: [] }] };
  assert.equal(await cacheCertifiedPlan('sess-1', bundle({ translationPhrases: { available: true, value: set, reason: null } }), ENVELOPE, SCHEDULE), true);
  assert.deepEqual((await readCachedPlan('sess-1'))?.translationPhrases?.value, set);
});

test('L155: what a phrase means in the language of the app survives the device cache, and a broken one is left out', async () => {
  const phrase = { key: 'please_help', english: 'Please help me.', local: '助けてください。', meaning: 'Xin hãy giúp tôi.' };
  const plain = { key: 'flight_soon', english: 'I have a flight to catch soon.', local: 'もうすぐ飛行機に乗らなければなりません。' };
  const set: LayoverPhraseSet = { language: 'ja', languageName: 'tiếng Nhật', phrases: [phrase, plain], reviewStatus: 'native_review_pending', languageOptions: [{ language: 'ja', languageName: 'tiếng Nhật', phrases: [phrase, plain], stops: [] }] };
  const sent = { ...set, phrases: [phrase, { ...plain, meaning: 7 }] } as never;
  assert.equal(await cacheCertifiedPlan('sess-1', bundle({ translationPhrases: { available: true, value: sent, reason: null } }), ENVELOPE, SCHEDULE), true);
  assert.deepEqual((await readCachedPlan('sess-1'))?.translationPhrases?.value, set);
});
