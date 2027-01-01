/**
 * layoverReturnFacts — §16 staleness, §2.1 certification, §15 posture.
 *
 * ── WHAT WOULD TURN THIS RED ─────────────────────────────────────────────────
 * The failure mode this file is built against is a stale badge that never
 * fires. So the assertions are two-sided: every "stale" case is paired with a
 * "not stale" case a few minutes earlier, and the boundary instant itself is
 * pinned. A `stale` that were hard-wired to false would fail the first group;
 * one hard-wired to true would fail the second.
 *
 * The bundle fixture is transcribed from the server's own buildOfflineBundle
 * (artifacts/api-server/src/services/airport/LayoverDegradedService.ts) — every
 * field it emits, none it does not — so a client type that drifted from the
 * wire fails to compile against it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { LayoverCertification, LayoverOfflineBundle } from '../../../services/layover.ts';
import {
  bundleFreshness,
  canClosePlan, cardHasDirections, closeFailedWords, closePlanWords, departureName, dockButtons, dockOffersReturn, endedWords, flightFigure, leaveClosedWords, leaveQuestion, minutesUntil, momentWords, planeMayWait, postureNow, pressAnswer, nothingToCancel, reportAhead, reportedBack, reportNotSaved, returnHourAside, returnHourName, returnMoment,
  countsToReturn,
  describeAbortEffects,
  describeCrewMeetingPoint,
  describeCrewNotification,
  describeDeadline,
  postureHeadline,
  statusCapabilityNote,
  summarizeCertification,
} from '../layoverReturnFacts.ts';

const CERTIFIED_AT = '2026-09-08T10:00:00.000Z';
const CERTIFIED_MS = Date.parse(CERTIFIED_AT);
/** OFFLINE_BUNDLE_TTL_MIN = 15 on the server. */
const STALE_AFTER = '2026-09-08T10:15:00.000Z';
const STALE_AFTER_MS = Date.parse(STALE_AFTER);

const CERT: LayoverCertification = {
  engineVersion: '2026.09.02-3',
  feasibilityVersion: '2026.09.05-1',
  inputHash: 'a1b2c3d4e5f60718',
  computedAt: CERTIFIED_AT,
  verdict: 'tight',
  confidence: 'LOW',
  bufferPercentile: 'p90',
};

const BUNDLE: LayoverOfflineBundle = {
  bundleVersion: '2026.09.08-1',
  sessionId: 'sess-1',
  certifiedAt: CERTIFIED_AT,
  staleAfter: STALE_AFTER,
  certification: CERT,
  returnDeadline: {
    hardReturnTime: '2026-09-08T13:40:00.000Z',
    hardReturnLocal: '21:40',
    returnState: 'NORMAL',
    bufferMinutes: 95,
    returnReminderAt: null,
  },
  airport: {
    iataCode: 'BKK',
    name: 'Suvarnabhumi',
    city: 'Bangkok',
    country: 'Thailand',
    timezone: 'Asia/Bangkok',
    lat: 13.68,
    lng: 100.74,
    terminalInfo: null,
  },
  mapGeometry: { available: false, value: null, reason: 'no_envelope_geometry' },
  route: { available: false, value: null, reason: 'no_routing_provider' },
  flightStatus: { available: false, value: null, reason: 'no_flight_feed' },
  crewMeetingPoint: { available: false, value: null, reason: 'no_crew_storage' },
  translationPhrases: { available: false, value: null, reason: 'no_phrase_catalogue' },
  stops: [],
};

// ── §16 freshness ─────────────────────────────────────────────────────────────

test('inside the TTL the bundle is fresh and reports its real age', () => {
  const f = bundleFreshness(BUNDLE, CERTIFIED_MS + 5 * 60_000);
  assert.equal(f.stale, false);
  assert.equal(f.known, true);
  assert.equal(f.ageMinutes, 5);
  assert.equal(f.freshForMinutes, 10);
});

test('past staleAfter the bundle IS stale — the badge fires', () => {
  const f = bundleFreshness(BUNDLE, CERTIFIED_MS + 23 * 60_000);
  assert.equal(f.stale, true);
  assert.equal(f.ageMinutes, 23);
  assert.equal(f.freshForMinutes, 0);
});

test('the boundary is inclusive: at exactly staleAfter it is stale', () => {
  assert.equal(bundleFreshness(BUNDLE, STALE_AFTER_MS).stale, true);
  assert.equal(bundleFreshness(BUNDLE, STALE_AFTER_MS - 1).stale, false);
});

test('a device clock behind the server clamps age at zero rather than going negative', () => {
  const f = bundleFreshness(BUNDLE, CERTIFIED_MS - 90 * 60_000);
  assert.equal(f.ageMinutes, 0);
  assert.equal(f.stale, false);
});

test('an unparseable bundle is never claimed fresh', () => {
  const broken = { ...BUNDLE, certifiedAt: 'not-a-date', staleAfter: 'nope' };
  const f = bundleFreshness(broken, CERTIFIED_MS);
  assert.equal(f.known, false);
  assert.equal(f.stale, true);
});

test('a missing bundle is unknown, not fresh', () => {
  assert.equal(bundleFreshness(null, CERTIFIED_MS).known, false);
  assert.equal(bundleFreshness(undefined, CERTIFIED_MS).stale, true);
});

// ── §16 what the screen is allowed to claim ──────────────────────────────────

test('a fresh bundle carries no staleness caption', () => {
  const d = describeDeadline(BUNDLE, '2026-09-08T13:40:00.000Z', CERTIFIED_MS + 60_000);
  assert.equal(d.standing, 'live');
  assert.equal(d.stalenessNotice, null);
  assert.equal(d.hardReturnLocal, '21:40');
});

test('a stale bundle keeps the deadline AND names its age', () => {
  const d = describeDeadline(BUNDLE, '2026-09-08T13:40:00.000Z', CERTIFIED_MS + 42 * 60_000);
  assert.equal(d.standing, 'stale');
  // The deadline itself is never dropped — §16 L150.
  assert.equal(d.hardReturnTime, '2026-09-08T13:40:00.000Z');
  assert.match(d.stalenessNotice ?? '', /42 min ago/);
});

test('with no bundle the deadline falls back to the live window and says age is unknown', () => {
  const d = describeDeadline(null, '2026-09-08T13:40:00.000Z', CERTIFIED_MS);
  assert.equal(d.standing, 'unknown');
  assert.equal(d.hardReturnTime, '2026-09-08T13:40:00.000Z');
  assert.notEqual(d.stalenessNotice, null);
});

// ── §2.1 certification ───────────────────────────────────────────────────────

test('the certification line states computedAt and versions, and claims nothing more', () => {
  const c = summarizeCertification(CERT);
  assert.ok(c);
  assert.equal(c.computedAt, CERTIFIED_AT);
  assert.equal(c.versionLine, 'engine 2026.09.02-3 · feasibility 2026.09.05-1');
  assert.equal(c.qualityLine, 'confidence low · buffer p90');
  assert.equal(c.inputHashShort, 'a1b2c3d4');
  // The server writes the method in front. Its name says nothing about these inputs.
  assert.equal(summarizeCertification({ ...CERT, inputHash: 'sha256:9f8e7d6c5b4a' })!.inputHashShort, '9f8e7d6c');
  // No freshness word may appear — the server published an instant, not a claim.
  const all = `${c.versionLine} ${c.qualityLine}`;
  for (const forbidden of ['live', 'current', 'up to date', 'just now', 'fresh']) {
    assert.equal(all.includes(forbidden), false, `certification line must not claim "${forbidden}"`);
  }
});

test('no certification yields no line rather than an invented one', () => {
  assert.equal(summarizeCertification(null), null);
  assert.equal(summarizeCertification(undefined), null);
});

// ── §15 posture ──────────────────────────────────────────────────────────────

const POSTURE_BASE = {
  safeReturnVersion: '2026.09.08-1',
  explorationCollapsed: false,
  returnRoutePrimary: false,
  pinTerminalContext: false,
  notifyCrew: false,
  offerRecoveryHelp: false,
  abortAvailable: true,
  minutesToHardReturn: 120,
} as const;

test('each certified return state gets its own headline and tone', () => {
  const seen = new Set<string>();
  for (const [state, tone] of [
    ['NORMAL', 'calm'],
    ['RETURN_SOON', 'warn'],
    ['RETURN_NOW', 'urgent'],
    ['CONNECTION_AT_RISK', 'critical'],
  ] as const) {
    const h = postureHeadline({ ...POSTURE_BASE, returnState: state, primaryAction: 'explore' });
    assert.equal(h.tone, tone, `${state} tone`);
    assert.equal(seen.has(h.title), false, `${state} must not reuse another state's headline`);
    seen.add(h.title);
  }
});

test('a missing posture falls back to NORMAL rather than throwing', () => {
  assert.equal(postureHeadline(null).tone, 'calm');
});

// ── §15.1 effects ────────────────────────────────────────────────────────────

test('failed effects are reported, and the always-present crew effect is not noise', () => {
  const lines = describeAbortEffects([
    'itinerary_cancel_failed',
    'status_unchanged_flag_off',
    'ledger_write_failed',
    'crew_notify_unavailable',
  ]);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /outside the airport could NOT be removed/);
  assert.match(lines[1], /could not be written into the history/);
});

test('a clean abort produces no failure lines', () => {
  assert.deepEqual(
    describeAbortEffects(['itinerary_cancelled', 'status_marked_returning', 'ledger_recorded', 'crew_notify_unavailable']),
    [],
  );
});

test('the status-capability note only speaks when the status was not applied', () => {
  assert.equal(statusCapabilityNote('enabled', true), null);
  assert.equal(statusCapabilityNote('flag_off', true), null);
  assert.match(statusCapabilityNote('flag_off', false) ?? '', /stays open/);
  assert.match(statusCapabilityNote('flag_on_readers_not_widened', false) ?? '', /stays open/);
});

// ── §16 L154 — the CACHED crew meeting point ─────────────────────────────────
//
// WHAT WOULD TURN THIS RED. `crewMeetingPoint` was typed
// `OfflineCapability<never>` on this side of the wire, so `value` could only
// ever be `null` and no amount of server work could put a label on screen. The
// first case below does not compile against that type — which is the point:
// the type WAS the defect, not a missing branch.
//
// The second and third cases are the ones that stop the fix becoming a lie.
// A capability the server marked unavailable must not render as a blank line
// or as "no meeting point" stated as a fact about the crew; it says the label
// is not in the bundle and names the server's own reason word.

test('a cached meeting point is surfaced verbatim — the server’s label, not a derived one', () => {
  const withPoint: LayoverOfflineBundle = {
    ...BUNDLE,
    crewMeetingPoint: { available: true, value: 'Gate D4 Starbucks', reason: null },
  };
  const m = describeCrewMeetingPoint(withPoint);
  assert.equal(m.label, 'Gate D4 Starbucks');
  assert.equal(m.reason, null);
  assert.match(m.sentence, /Gate D4 Starbucks/);
});

test('an unavailable meeting point names the server’s reason and claims nothing about the crew', () => {
  const m = describeCrewMeetingPoint(BUNDLE);
  assert.equal(m.label, null);
  assert.equal(m.reason, 'no_crew_storage');
  assert.ok(m.sentence.length > 0, 'an unavailable capability still gets a sentence');
  // It must not assert that the crew HAS no meeting point — only that none is
  // cached here. The two are different facts and the bundle only knows one.
  assert.doesNotMatch(m.sentence, /crew has no meeting point/i);
});

test('an available capability carrying a blank label is no label, not an empty meeting point', () => {
  const blank: LayoverOfflineBundle = {
    ...BUNDLE,
    crewMeetingPoint: { available: true, value: '   ', reason: null },
  };
  const m = describeCrewMeetingPoint(blank);
  assert.equal(m.label, null);
  assert.ok(m.sentence.length > 0);
});

test('no bundle at all is not a meeting point of ""', () => {
  const m = describeCrewMeetingPoint(null);
  assert.equal(m.label, null);
  assert.equal(m.reason, null);
  assert.ok(m.sentence.length > 0);
});

// ── §15.1 L144 — whether the crew was told ───────────────────────────────────
//
// WHAT WOULD TURN THIS RED. `crewNotifyUnavailableReason` was typed
// `'no_crew_storage' | null`, so the only reason this client could hold was the
// one that has been FALSE since crew storage landed on 2026-09-16. Case 2 uses
// a reason outside that pair and does not compile against the old type.
//
// `describeAbortEffects` deliberately still drops `crew_notify_unavailable`
// (two tests above pin that) — the EFFECT is a marker, the FIELD is the value,
// and this reads the field.

test('a crew that WAS told is reported to the traveller, with the server’s count', () => {
  const line = describeCrewNotification({
    crewNotified: ['u-2', 'u-3'],
    crewNotifyUnavailableReason: null,
  });
  assert.ok(line);
  assert.match(line, /2/);
  assert.match(line, /crew/i);
});

test('a crew that was NOT told says so, for a reason the old type could not hold', () => {
  const line = describeCrewNotification({
    crewNotified: [],
    crewNotifyUnavailableReason: 'not_in_a_crew',
  });
  assert.ok(line);
  assert.match(line, /not/i);
});

test('an unrecognised reason is reported as "not told" and NEVER as a raw code', () => {
  const line = describeCrewNotification({
    crewNotified: [],
    crewNotifyUnavailableReason: 'some_reason_this_client_predates',
  });
  assert.ok(line);
  assert.doesNotMatch(line, /some_reason_this_client_predates/);
  assert.match(line, /not/i);
});

test('nothing to report is reported as nothing — no empty sentence', () => {
  assert.equal(
    describeCrewNotification({ crewNotified: [], crewNotifyUnavailableReason: null }),
    null,
  );
});

test('one crewmate is singular', () => {
  const line = describeCrewNotification({
    crewNotified: ['u-2'],
    crewNotifyUnavailableReason: null,
  });
  assert.ok(line);
  assert.doesNotMatch(line, /people/i);
});

// ── §16 L154 — the server's crew-meeting-point reasons (census-layover §48) ──
//
// WHAT WOULD TURN THIS RED. The server answered `no_crew_storage` for every
// bundle until §48; it now answers WHY there is no point with one of four
// words. Three of them are facts about the traveller's crew, and the client
// must say each one as itself: "your crew could not be read" collapsed into
// "none was cached" (or worse, "you are not in a crew") is the failed-read-as-
// empty defect, offline, where the traveller cannot check.

const withReason = (reason: string): LayoverOfflineBundle => ({
  ...BUNDLE,
  crewMeetingPoint: { available: false, value: null, reason: reason as never },
});

test('L154: a crew that could not be read is said as that — never as "no crew"', () => {
  const m = describeCrewMeetingPoint(withReason('crew_unreadable'));
  assert.equal(m.label, null);
  assert.equal(m.reason, 'crew_unreadable');
  assert.match(m.sentence, /could not be read/i);
  assert.doesNotMatch(m.sentence, /not in a crew/i);
});

test('L154: no crew is said as no crew', () => {
  const m = describeCrewMeetingPoint(withReason('not_in_crew'));
  assert.equal(m.reason, 'not_in_crew');
  assert.match(m.sentence, /not in a crew/i);
});

test('L154: a crew that set no meeting point is said as that', () => {
  const m = describeCrewMeetingPoint(withReason('no_meeting_point_set'));
  assert.equal(m.reason, 'no_meeting_point_set');
  assert.match(m.sentence, /has not set one/i);
});

test('L154: a bundle built without a crew read claims nothing about the crew', () => {
  const m = describeCrewMeetingPoint(withReason('crew_not_read'));
  assert.equal(m.reason, 'crew_not_read');
  assert.match(m.sentence, /^No crew meeting point saved: /);
  assert.doesNotMatch(m.sentence, /not in a crew|has not set one|could not be read/i);
});

test('L154: the cached point itself still reads verbatim from the new server', () => {
  const m = describeCrewMeetingPoint({
    ...BUNDLE,
    crewMeetingPoint: { available: true, value: 'Terminal 2 food court', reason: null },
  });
  assert.equal(m.sentence, 'Meet your crew at Terminal 2 food court.');
});

// ── §15.1 L144 — the server's TRUE reason the crew was not told (§48) ───────
//
// The server said `no_crew_storage` on every abort, false since 2984. It now
// says `crew_notify_not_enabled`: crews exist, and telling one that a member
// turned back is a disclosure the owner has not switched on (L144 stays
// owner-gated). The traveller is told the practical consequence — nobody was
// messaged for them — not an excuse about storage.

test('L144: "not enabled" tells the traveller to let their crew know themselves', () => {
  const line = describeCrewNotification({ crewNotified: [], crewNotifyUnavailableReason: 'crew_notify_not_enabled' });
  assert.ok(line);
  assert.match(line, /not told/i);
  assert.match(line, /let them know yourself/i);
  assert.doesNotMatch(line, /nothing set up/i);
});

// ── §15.1 L144 (census-layover §74) — the server's COUNT and its reasons ────
//
// The server now publishes `crewNotifiedCount` (never ids) and, when the flag is
// on, says why a crew was not told in words a traveller can act on. None of the
// sentences may reveal WHY a particular crewmate was skipped: a block, or a
// crewmate's paused sharing, is never named to the traveller.

test('L144: the server COUNT is what is reported', () => {
  assert.equal(describeCrewNotification({ crewNotifiedCount: 2, crewNotifyUnavailableReason: null }), '2 crewmates were told you are heading back.');
  assert.equal(describeCrewNotification({ crewNotifiedCount: 1, crewNotifyUnavailableReason: null }), 'One crewmate was told you are heading back.');
});

test('L144: the count wins over a legacy empty list', () => {
  assert.equal(describeCrewNotification({ crewNotified: [], crewNotifiedCount: 1, crewNotifyUnavailableReason: null }), 'One crewmate was told you are heading back.');
  assert.equal(describeCrewNotification({ crewNotified: ['u-2'], crewNotifiedCount: 0, crewNotifyUnavailableReason: 'not_requested' }), 'Your crew was not told you are heading back: you did not ask us to.');
});

test('L144: some told, some not — said as both', () => {
  const line = describeCrewNotification({ crewNotifiedCount: 1, crewNotifyUnavailableReason: 'notify_partially_failed' });
  assert.equal(line, 'One crewmate was told you are heading back. Not everyone in your crew could be reached.');
});

test('L144: every server reason is a "not told" sentence without a raw code, and none names a block or a crewmate\'s settings', () => {
  for (const reason of [
    'crew_notify_not_enabled', 'not_requested', 'not_in_a_crew', 'crew_unreadable', 'no_crewmate_to_tell',
    'blocks_unreadable', 'sharing_preferences_unreadable', 'sharing_not_allowed', 'notify_failed',
  ]) {
    const line = describeCrewNotification({ crewNotifiedCount: 0, crewNotifyUnavailableReason: reason });
    assert.ok(line, reason);
    assert.match(line, /^Your crew was not told you are heading back: /, reason);
    assert.doesNotMatch(line, new RegExp(reason), reason);
    assert.doesNotMatch(line, /block/i, reason);
  }
  assert.match(describeCrewNotification({ crewNotifiedCount: 0, crewNotifyUnavailableReason: 'sharing_not_allowed' })!, /your location sharing is paused or off/);
});

test('L144: the new effect marker adds no effect line (the crew line comes from the fields)', () => {
  assert.deepEqual(describeAbortEffects(['itinerary_cancelled', 'ledger_recorded', 'crew_notified']), []);
});

test('L144 fix round 1 (F3): a notice that missed the abort\'s bound is said as unconfirmed, never as "not told"', () => {
  const line = describeCrewNotification({ crewNotifiedCount: 0, crewNotifyUnavailableReason: 'notify_timed_out' });
  assert.equal(line, 'We could not confirm in time whether your crew was told you are heading back.');
  assert.doesNotMatch(line!, /was not told/);
});

// Which hour the largest print and the foot of the page show: the one to be back by, or the flight's.
test('the hour to be back by counts until nothing is left to head back to', () => {
  const at = (over: Partial<Parameters<typeof countsToReturn>[0]> = {}) => countsToReturn({
    due: false, returning: false, back: false, wantsToLeave: true, usableMinutes: 180,
    hardReturnTime: '2026-09-08T14:00:00.000Z', departureTime: '2026-09-08T18:00:00.000Z', nowMs: Date.parse('2026-09-08T12:00:00.000Z'), late: false, ...over,
  });
  const past = Date.parse('2026-09-08T14:20:00.000Z');
  assert.equal(at(), true);
  assert.equal(at({ wantsToLeave: false }), false);
  assert.equal(at({ usableMinutes: 0 }), false);
  // In the city past the hour: never the hours until the flight.
  assert.equal(at({ due: true, usableMinutes: 0, nowMs: past }), true);
  assert.equal(at({ returning: true, usableMinutes: 0, nowMs: past }), true);
  // Back at the airport by their own report: the hour stands while it lies ahead, and sends nobody back after it.
  assert.equal(at({ back: true }), true);
  assert.equal(at({ back: true, returning: true, usableMinutes: 0 }), true);
  assert.equal(at({ back: true, returning: true, due: true, nowMs: past }), false);
  assert.equal(at({ back: true, due: true }), false); // minutes away: nobody goes out again, and "be back by" would read as if the report were lost
  // The flight has gone.
  assert.equal(at({ due: true, returning: true, nowMs: Date.parse('2026-09-08T18:00:00.000Z') }), false);
});

// ── Where somebody stands on the way back ────────────────────────────────────

const HOUR = 3_600_000, NOON = Date.parse('2026-09-08T12:00:00.000Z'), at = (ms: number) => new Date(ms).toISOString();
const LATER = at(NOON + 2 * HOUR), EARLIER = at(NOON - HOUR);

test('the moment: out, back, left or over', () => {
  const cases: Array<[string, boolean, string, string]> = [
    ['active', false, LATER, 'out'], ['returning', false, LATER, 'out'],
    ['active', true, LATER, 'back'], ['returning', true, LATER, 'back'],
    // The departure time has passed on an open layover. The plane may still be there: nobody has said that it is over.
    ['active', false, EARLIER, 'left'], ['returning', true, EARLIER, 'left'], ['active', false, at(NOON), 'left'],
    ['completed', false, EARLIER, 'over'], ['cancelled', false, EARLIER, 'over'], ['expired', true, EARLIER, 'over'],
    // "I made my flight" is said before the plane leaves.
    ['completed', false, LATER, 'over'],
    // Ended early, and the flight can still be caught: nothing is over, and the hour to be back by still counts.
    ['cancelled', false, LATER, 'out'], ['expired', false, LATER, 'out'],
    // A departure time nobody can read ends nothing.
    ['active', false, 'soon', 'out'], ['cancelled', false, '', 'out'],
  ];
  for (const [status, back, departureTime, moment] of cases) {
    assert.equal(returnMoment({ status, back, departureTime, nowMs: NOON, late: false }), moment, `${status}, back ${back}, departs ${departureTime}`);
  }
});

test('with a delay recorded, a departure time that has passed takes no alarm back', () => {
  const late = (status: string, back = false) => returnMoment({ status, back, departureTime: EARLIER, nowMs: NOON, late: true });
  assert.equal(late('active'), 'out');
  assert.equal(late('returning'), 'out');
  assert.equal(late('active', true), 'back');
  // The server closes a layover by itself soon after its stored departure time. It knows no more of the plane than before.
  for (const status of ['cancelled', 'expired']) { assert.equal(late(status), 'out', status); assert.equal(late(status, true), 'back', status); }
  // "I made my flight" is the traveler's own word: that is over.
  assert.equal(late('completed'), 'over');
});

test('reports that could not be read call nothing over, and take no order to go back', () => {
  const unread = (status: string, departureTime = EARLIER) => returnMoment({ status, back: false, departureTime, nowMs: NOON, late: null });
  for (const status of ['active', 'returning', 'cancelled', 'expired']) assert.equal(unread(status), 'left', status);
  assert.match(momentWords({ moment: 'left', status: 'expired', reported: null, off: false })!.body!, /still there, go to the airport now/);
  assert.equal(unread('completed'), 'over');
  assert.equal(unread('expired', LATER), 'out');
});

test('a delay that is recorded keeps the clock on the hour to be back by, also after the departure time', () => {
  const now = (late: boolean | null, back = false) => countsToReturn({ due: true, returning: false, back, wantsToLeave: true, usableMinutes: 0, hardReturnTime: EARLIER, departureTime: EARLIER, nowMs: NOON, late });
  assert.equal(now(true), true);
  assert.equal(now(false), false);
  assert.equal(now(null), false);
  assert.equal(now(true, true), false); // back at the airport nobody is sent there
  assert.equal(momentWords({ moment: 'back', status: 'active', reported: null, off: false, waits: true })!.body, 'The departure time has passed, but a delay is recorded. Check the departure board.');
  assert.equal(planeMayWait({ departureTime: EARLIER, nowMs: NOON, late: true }), true);
  for (const at of [{ departureTime: LATER, late: true }, { departureTime: EARLIER, late: false }, { departureTime: EARLIER, late: null }]) assert.equal(planeMayWait({ ...at, nowMs: NOON }), false);
});

test('only a report that the server keeps counts as being back', () => {
  assert.deepEqual(reportedBack({ state: 'reentered', reportedAt: EARLIER }), { at: EARLIER });
  assert.equal(reportedBack({ state: 'unknown' }), null);
  assert.equal(reportedBack(null), null);
  assert.equal(reportedBack(undefined), null);
});

test('no sentence names an hour to set off: the server has none', () => {
  for (const returnState of ['NORMAL', 'RETURN_SOON', 'RETURN_NOW', 'CONNECTION_AT_RISK'] as const) {
    for (const returning of [false, true]) {
      const said = postureHeadline({ ...POSTURE_BASE, returnState, primaryAction: 'explore' }, returning);
      assert.doesNotMatch(`${said.title} ${said.body}`, /start back|hard return|landside/i, returnState);
      assert.ok(said.title && said.body);
    }
  }
  assert.match(postureHeadline({ ...POSTURE_BASE, returnState: 'CONNECTION_AT_RISK', primaryAction: 'explore', minutesToHardReturn: -12 }).body, /The time to be back at the airport has passed.*Go to the airport now and talk to your airline/);
  assert.match(postureHeadline({ ...POSTURE_BASE, returnState: 'RETURN_SOON', primaryAction: 'explore' }).body, /when you must be back at the airport, not when to set off/);
  assert.match(postureHeadline({ ...POSTURE_BASE, returnState: 'RETURN_NOW', primaryAction: 'explore', minutesToHardReturn: 0 }).body, /should be at the airport by now/);
});

test('on the way back nobody is told to tap for a plan that is closed, and the tone stays the same', () => {
  for (const returnState of ['NORMAL', 'RETURN_SOON', 'RETURN_NOW', 'CONNECTION_AT_RISK'] as const) {
    const posture = { ...POSTURE_BASE, returnState, primaryAction: 'explore' } as const;
    const said = postureHeadline(posture, true);
    assert.equal(said.tone, postureHeadline(posture).tone);
    assert.doesNotMatch(`${said.title} ${said.body}`, /Tap below|on your plan|have time/);
  }
});

test('without the button nobody is told to tap below', () => {
  const calm = { ...POSTURE_BASE, returnState: 'NORMAL', primaryAction: 'explore' } as const;
  assert.match(postureHeadline(calm).body, /^Tap below/);
  assert.equal(postureHeadline(calm, false, false).body, 'The time below is when you must be back at the airport.');
  assert.equal(postureHeadline(calm, false, false).title, 'You have time');
});

test('the hour to be back by is named for what it is now', () => {
  assert.equal(returnHourName('live', LATER, NOON), 'Be back by');
  assert.equal(returnHourName('live', EARLIER, NOON), 'You had to be back by');
  assert.equal(returnHourName('live', at(NOON), NOON), 'You had to be back by');
  assert.equal(returnHourName('live', LATER, NOON, true), 'If you go out again, be back by');
  assert.equal(returnHourName('live', EARLIER, NOON, true), 'You had to be back by');
  assert.equal(returnHourName('stale', LATER, NOON, true), 'Last confirmed return time');
  for (const standing of ['stale', 'unknown'] as const) for (const hour of [LATER, EARLIER]) assert.equal(returnHourName(standing, hour, NOON), 'Last confirmed return time');
});

test('as a quiet line the same hour still holds for whoever goes out again, and is no order once it has passed', () => {
  const line = (moment: 'back' | 'left' | 'over', hardReturnTime: string, standing: 'live' | 'stale' = 'live', due = false) => returnHourAside({ moment, standing, hardReturnTime, nowMs: NOON, hour: '2:00 PM', due });
  assert.equal(line('back', LATER, 'live', true), 'The time to be back is 2:00 PM. Do not go out again.');
  assert.equal(line('back', LATER, 'stale', true), 'The last confirmed return time is 2:00 PM. Do not go out again.');
  assert.equal(line('back', EARLIER, 'live', true), 'The time to be back was 2:00 PM.');
  assert.equal(line('back', LATER), 'If you go out again, be back by 2:00 PM.');
  assert.equal(line('back', LATER, 'stale'), 'If you go out again: the last confirmed return time is 2:00 PM.');
  assert.equal(line('back', EARLIER), 'The time to be back was 2:00 PM.');
  assert.equal(line('left', EARLIER), 'The time to be back was 2:00 PM.');
  assert.equal(line('over', LATER), 'The time to be back is 2:00 PM.');
});

test('a cancelled flight does not "leave" at its hour', () => {
  assert.equal(departureName({ departureTime: LATER, nowMs: NOON, off: false, sure: true }), 'Your flight leaves at');
  assert.equal(departureName({ departureTime: EARLIER, nowMs: NOON, off: false, sure: true }), 'Your flight was due to leave at');
  for (const sure of [true, false]) assert.equal(departureName({ departureTime: LATER, nowMs: NOON, off: true, sure }), 'Your cancelled flight was planned for');
});

test('a cancelled flight has no hour to be back by for somebody who is back, and keeps it for somebody who is out', () => {
  const at = (back: boolean, off: boolean) => countsToReturn({ due: false, returning: false, back, wantsToLeave: true, usableMinutes: 60, hardReturnTime: LATER, departureTime: LATER, nowMs: NOON, late: false, off });
  assert.deepEqual([at(false, false), at(false, true), at(true, false), at(true, true)], [true, true, true, false]);
});

test('an hour that a recorded delay or a new flight did not move is not said to be when the plane leaves', () => {
  assert.equal(departureName({ departureTime: LATER, nowMs: NOON, off: false, sure: false }), 'The departure time we have is');
  assert.equal(departureName({ departureTime: EARLIER, nowMs: NOON, off: false, sure: false }), 'The departure time we have was');
});

test('with a new flight on record nobody is told that it may have left at the old one\'s hour', () => {
  const said = (moment: 'back' | 'left', status = 'active') => momentWords({ moment, status, reported: null, off: false, renewed: true })!;
  assert.equal(said('left').title, 'The time of your old flight has passed');
  for (const moment of ['left', 'back'] as const) assert.match(said(moment).body!, /not when it leaves\. Under Your flight you can enter its departure time\./);
  assert.match(said('left', 'returning').body!, /you can enter its departure time/); // the server takes it on the way back too
  assert.match(said('left', 'expired').body!, /Ask your airline/); // nothing can be entered then
  assert.doesNotMatch(JSON.stringify([said('left'), said('back')]), /may have left|is next/);
});

test('somebody back whose flight is recorded as departed is not told that it is next', () => {
  const said = momentWords({ moment: 'back', status: 'active', reported: null, off: false, gone: true })!;
  assert.equal(said.body, 'Your flight is recorded as departed. If you missed it, talk to your airline.');
});

test('the clock at the top says what is recorded, not that a cancelled or a delayed plane has departed', () => {
  const at = (departureTime: string, more: Partial<{ off: boolean; late: boolean | null }> = {}) => flightFigure({ departureTime, nowMs: NOON, off: false, late: false, ...more });
  assert.deepEqual(at(LATER), { label: 'Time until departure', word: null });
  assert.equal(at(EARLIER).word, 'Departed');
  assert.equal(at(EARLIER, { late: null }).word, 'Departed');
  assert.match(at(EARLIER, { late: null }).label, /we have/);
  assert.equal(at(EARLIER, { late: true }).word, 'Delayed');
  assert.equal(at(LATER, { late: true }).word, null);
  for (const hour of [LATER, EARLIER]) assert.deepEqual(at(hour, { off: true, late: true }), { label: 'Your flight is recorded as', word: 'Cancelled' });
});

test('while somebody is out the posture speaks; after that the card says what is true now', () => {
  const said = (moment: 'out' | 'back' | 'left' | 'over', more: Partial<{ status: string; reported: string | null; off: boolean }> = {}) => momentWords({ moment, status: 'active', reported: null, off: false, ...more });
  assert.equal(said('out'), null);
  assert.deepEqual(said('back', { reported: '7:50 AM' }), { state: 'Back at the airport', title: 'You reported being back at 7:50 AM', body: 'Your flight is next.' });
  assert.equal(said('back')!.title, 'You reported being back at the airport'); // the hour could not be read
  assert.match(said('back', { off: true })!.body!, /cancelled.*Talk to your airline/);
  // The plane may still be there: that stays an order, to the place that is right for each of them.
  assert.match(said('left')!.body!, /still there, go to the airport now.*talk to your airline/);
  assert.match(said('left', { reported: '7:50 AM' })!.body!, /^You reported being back at 7:50 AM\. .*go to your gate now/);
  assert.doesNotMatch(said('left', { off: true })!.body!, /gate|go to the airport/);
  for (const [status, words] of [['completed', /you made your flight/], ['cancelled', /ended this layover early/], ['expired', /closed when its departure time had passed/]] as const) assert.match(said('over', { status })!.title, words);
  for (const moment of ['back', 'left', 'over'] as const) assert.doesNotMatch(JSON.stringify(said(moment)), /at risk|Head back/);
});

test('why there is nothing to cancel: a sentence for each state, and never the server\'s own word for it', () => {
  assert.equal(nothingToCancel({ status: 'returning', moment: 'out' }), 'You are on your way back, and your plan is closed. There is nothing left to cancel.');
  assert.equal(nothingToCancel({ status: 'returning', moment: 'back' }), 'Your plan is closed. There is nothing left to cancel.');
  assert.equal(nothingToCancel({ status: 'completed', moment: 'over' }), 'There is nothing left to cancel.');
  // Ended early with the flight still ahead: the warning above it is not taken back.
  assert.match(nothingToCancel({ status: 'cancelled', moment: 'out' }), /^You ended this layover early\. .*the time above still counts for your flight\.$/);
  for (const status of ['active', 'returning', 'completed', 'cancelled', 'expired', 'something_new']) for (const moment of ['out', 'back', 'left', 'over'] as const) {
    assert.doesNotMatch(`${nothingToCancel({ status, moment })} ${endedWords(status)}`, /returning|completed|cancelled|expired|something_new/, `${status}, ${moment}`);
  }
});

test('the plan can be closed wherever the server takes it and something is left to close', () => {
  assert.equal(canClosePlan({ status: 'active', stopsOutside: 0 }), true);
  assert.equal(canClosePlan({ status: 'returning', stopsOutside: 0 }), false);
  assert.equal(canClosePlan({ status: 'returning', stopsOutside: 2 }), true); // closing failed half way: the stops are still there
  for (const status of ['completed', 'cancelled', 'expired']) assert.equal(canClosePlan({ status, stopsOutside: 2 }), false);
  // Closed just now by somebody who is back, on a server that keeps the layover open: the button does not ask for it again.
  assert.equal(canClosePlan({ status: 'active', stopsOutside: 0, done: true }), false);
  assert.equal(canClosePlan({ status: 'active', stopsOutside: 1, done: true }), true); // a stop is left, or was added since
  assert.equal(canClosePlan({ status: 'returning', stopsOutside: 1, done: true }), true);
});

test('a plan that could not be closed: nobody back is told to head back, and nobody out is let off', () => {
  for (const kind of ['offline', 'error'] as const) {
    assert.doesNotMatch(closeFailedWords(kind, true), /head back|return/i);
    assert.match(closeFailedWords(kind, true), /do not need to close it for your flight/);
    assert.match(closeFailedWords(kind, false), /Head back all the same/);
  }
  assert.equal(closeFailedWords('error', false, 'Could not start the return'), 'Could not start the return. Head back all the same.');
  assert.match(closeFailedWords('offline', false), /last one confirmed/);
});

test('a press in the dock is answered there: what became of the plan, and that the way back goes on', () => {
  for (const kind of ['partial', 'offline', 'error'] as const) {
    assert.match(pressAnswer(kind, false)!, /Head back all the same\.$/, kind);
    assert.match(pressAnswer(kind, true)!, /You can try again\.$/, kind);
    assert.doesNotMatch(pressAnswer(kind, true)!, /Head back/, kind);
  }
  assert.match(pressAnswer('offline', false)!, /may still be open/); // it may have arrived all the same
  assert.equal(pressAnswer('ok', false), 'Your plan is closed. Head back to the airport.');
  assert.equal(pressAnswer('ok', true), null);
  assert.equal(pressAnswer('already_ended', false), null);
});

test('the buttons of the dock, for each place somebody can be in', () => {
  const at = (canEdit: boolean, returnFirst: boolean, back: boolean, directions = true) => { const d = dockButtons({ canEdit, returnFirst, back, directions }); return `${d.main} ${d.side}`; };
  assert.equal(at(true, false, false), 'remind locals');
  assert.equal(at(true, true, false), 'return directions');
  assert.equal(at(true, true, false, false), 'return locals');
  assert.equal(at(true, false, true), 'null locals'); // back, with hours in hand: a reminder to go back would remind of nothing
  assert.equal(at(true, true, true), 'null null');
  assert.equal(at(false, true, false), 'null directions'); // on the way back
  assert.equal(at(false, false, false), 'null directions');
  assert.equal(at(false, true, false, false), 'null null');
  assert.equal(at(false, true, true), 'null null');
});

test('with the flight cancelled the dock shows the way to the airport, and the reminder is there again for a new flight', () => {
  const at = (more: Partial<Parameters<typeof dockButtons>[0]>) => { const d = dockButtons({ canEdit: true, returnFirst: false, back: false, directions: true, off: true, ...more }); return `${d.main} ${d.side}`; };
  assert.equal(at({}), 'directions locals');
  assert.equal(at({ directions: false }), 'null locals'); // no place to show the way to
  assert.equal(at({ off: false }), 'remind locals'); // a new flight is recorded, and its time: `flightRecord` is neither off nor renewed
  // An order to go back stays first, and somebody back is sent nowhere.
  assert.equal(at({ returnFirst: true }), 'return directions');
  assert.equal(at({ back: true }), 'null locals');
  assert.equal(at({ canEdit: false }), 'null directions');
});

test('a closed layover whose card still sends people back has the directions there, and an open one has them once', () => {
  const at = (more: Partial<Parameters<typeof cardHasDirections>[0]>) => cardHasDirections({ open: false, moment: 'out', back: false, directions: true, ...more });
  assert.equal(at({}), true);
  assert.equal(at({ moment: 'left' }), true); // "if your plane is still there, go to the airport now"
  assert.equal(at({ open: true }), false); // the dock has them
  assert.equal(at({ back: true }), false);
  assert.equal(at({ moment: 'back' }), false);
  assert.equal(at({ moment: 'over' }), false);
  assert.equal(at({ directions: false }), false);
});

test('once somebody is back their crew is not said to be waiting for word that they are on their way', () => {
  const said = (crewNotifyUnavailableReason: string | null, crewNotifiedCount = 0) => describeCrewNotification({ crewNotifiedCount, crewNotifyUnavailableReason: crewNotifyUnavailableReason as never, back: true });
  assert.equal(said('notify_failed'), 'Your crew was not told that you were heading back. Let them know yourself that you are at the airport.');
  assert.match(said('notify_timed_out')!, /^We could not confirm whether your crew was told.*Let them know yourself that you are at the airport\.$/);
  assert.equal(said(null, 2), '2 crewmates were told that you were heading back.');
  assert.match(said('notify_partially_failed', 1)!, /^One crewmate was told.*Not everyone in your crew could be reached\.$/);
  // Nobody waits for a word: nothing is said.
  for (const reason of [null, 'not_requested', 'not_in_a_crew', 'no_crewmate_to_tell', 'no_crew_storage']) assert.equal(said(reason), null, String(reason));
  for (const reason of ['notify_failed', 'notify_timed_out', 'notification_storage_unavailable', 'something_new']) assert.doesNotMatch(said(reason)!, /are heading back|_/, reason);
});

test('the posture is the newest one, and an old one never goes on being calm', () => {
  const said = (returnState: 'NORMAL' | 'RETURN_SOON' | 'RETURN_NOW' | 'CONNECTION_AT_RISK') => ({ ...POSTURE_BASE, returnState, primaryAction: 'explore' as const, minutesToHardReturn: 777 });
  const on = (more: Partial<Parameters<typeof postureNow>[0]>) => postureNow({ read: said('NORMAL'), readAt: at(NOON), pressed: null, pressedAt: null, hardReturnTime: LATER, nowMs: NOON, ...more })!;
  // The answer to a press counts until the page has read a later one.
  assert.equal(on({ pressed: said('RETURN_NOW'), pressedAt: at(NOON) }).returnState, 'RETURN_NOW');
  assert.equal(on({ pressed: said('RETURN_NOW'), pressedAt: null }).returnState, 'RETURN_NOW'); // no telling which is newer
  assert.equal(on({ read: said('CONNECTION_AT_RISK'), pressed: said('NORMAL'), pressedAt: at(NOON - 1) }).returnState, 'CONNECTION_AT_RISK');
  // The minutes are counted now, from the hour that stands beside them.
  assert.equal(on({}).minutesToHardReturn, 120);
  assert.equal(on({ hardReturnTime: at(NOON - 12 * 60_000) }).minutesToHardReturn, -12);
  // An old answer: more urgent by the clock, never calmer.
  assert.equal(on({}).returnState, 'NORMAL');
  assert.equal(on({ hardReturnTime: at(NOON + 31 * 60_000) }).returnState, 'NORMAL');
  assert.equal(on({ hardReturnTime: at(NOON + 30 * 60_000) }).returnState, 'RETURN_SOON');
  assert.equal(on({ hardReturnTime: at(NOON) }).returnState, 'RETURN_NOW');
  assert.equal(on({ hardReturnTime: EARLIER }).returnState, 'RETURN_NOW');
  assert.equal(on({ read: said('CONNECTION_AT_RISK') }).returnState, 'CONNECTION_AT_RISK');
  assert.equal(on({ read: said('RETURN_NOW'), hardReturnTime: at(NOON + 20 * 60_000) }).returnState, 'RETURN_NOW');
  // An hour that nobody can read changes nothing, and nothing is made up where the server said nothing.
  assert.deepEqual(on({ hardReturnTime: 'soon' }), said('NORMAL'));
  assert.equal(postureNow({ read: undefined, readAt: null, pressed: null, pressedAt: null, hardReturnTime: EARLIER, nowMs: NOON }), null);
  assert.equal(minutesUntil(null, NOON), null);
});

test('the button that closes the plan sends nobody back who is back', () => {
  assert.deepEqual(closePlanWords({ status: 'active', back: false, stopsOutside: 2 }), { label: 'Return to airport', spoken: 'Return to airport now', note: null });
  for (const at of [{ status: 'active', back: true, stopsOutside: 2 }, { status: 'returning', back: false, stopsOutside: 1 }, { status: 'active', back: true, stopsOutside: 0 }]) {
    const said = closePlanWords(at);
    assert.doesNotMatch(`${said.label} ${said.spoken}`, /return/i);
    assert.ok(said.spoken.includes(said.label));
    assert.ok(said.note);
  }
  assert.match(closePlanWords({ status: 'active', back: true, stopsOutside: 2 }).note!, /2 stops outside the airport.*removes them/);
  assert.match(closePlanWords({ status: 'returning', back: false, stopsOutside: 1 }).note!, /a stop outside the airport.*removes it/);
});

test('the dock sends to the airport only somebody who is not there', () => {
  assert.equal(dockOffersReturn({ returnFirst: true, back: false }), true);
  assert.equal(dockOffersReturn({ returnFirst: true, back: true }), false);
  assert.equal(dockOffersReturn({ returnFirst: false, back: false }), false);
});

test('"Can I leave?" is a question only for somebody whose plan is open', () => {
  assert.equal(leaveQuestion({ status: 'active', moment: 'out' }), 'open');
  assert.equal(leaveQuestion({ status: 'returning', moment: 'out' }), 'returning');
  assert.equal(leaveQuestion({ status: 'active', moment: 'back' }), 'back');
  assert.equal(leaveQuestion({ status: 'returning', moment: 'back' }), 'back');
  assert.equal(leaveQuestion({ status: 'active', moment: 'left' }), 'left');
  assert.equal(leaveQuestion({ status: 'cancelled', moment: 'out' }), 'over');
  assert.equal(leaveQuestion({ status: 'completed', moment: 'over' }), 'over');
  assert.equal(leaveQuestion({ status: 'something_new', moment: 'out' }), 'open'); // a state this build does not know closes nothing
  for (const closed of ['returning', 'back'] as const) {
    assert.match(leaveClosedWords(closed, false), /the clock alone/);
    assert.match(leaveClosedWords(closed, true), /Do not go out again/); // a "no" is not folded away
  }
});

test('a report that was not saved is said to be none', () => {
  assert.match(reportNotSaved('AIRPORT_REENTRY'), /was not saved.*still counts you as away/);
  assert.match(reportNotSaved('LANDSIDE_EXIT'), /was not saved.*time to be back has not changed/);
  // No answer came: "was not saved" would be a guess.
  for (const type of ['AIRPORT_REENTRY', 'LANDSIDE_EXIT'] as const) { assert.match(reportNotSaved(type, true), /could not confirm.*may still count you/); assert.doesNotMatch(reportNotSaved(type, true), /not saved/); }
  assert.match(reportAhead('AIRPORT_REENTRY'), /you are back is saved.*does not show it yet/);
  assert.match(reportAhead('LANDSIDE_EXIT'), /you left is saved/);
});

test('an hour that is not today is named with its day', () => {
  const NOW_MS = Date.parse('2027-01-01T10:00:00.000Z'), AHEAD = '2027-01-02T16:25:00.000Z', GONE = '2027-01-01T09:00:00.000Z';
  assert.equal(returnHourName('live', AHEAD, NOW_MS, false, 'tomorrow'), 'Be back tomorrow by');
  assert.equal(returnHourName('live', AHEAD, NOW_MS, true, 'on Sun, Jan 3'), 'If you go out again, be back on Sun, Jan 3 by');
  assert.equal(returnHourName('stale', AHEAD, NOW_MS, false, 'tomorrow'), 'Last confirmed return time, tomorrow');
  const name = (more: object) => departureName({ departureTime: AHEAD, nowMs: NOW_MS, off: false, sure: true, day: 'tomorrow', ...more });
  assert.equal(name({}), 'Your flight leaves tomorrow at');
  assert.equal(name({ day: null }), 'Your flight leaves at');
  assert.equal(name({ sure: false, day: 'on Sun, Jan 3' }), 'The departure time we have is on Sun, Jan 3 at');
  assert.equal(name({ off: true }), 'Your cancelled flight was planned for tomorrow at');
  assert.equal(name({ off: true, day: 'on Sun, Jan 3' }), 'Your cancelled flight was planned for Sun, Jan 3 at');
  assert.equal(name({ departureTime: GONE, day: null }), 'Your flight was due to leave at');
});

test('a new flight at an airport without known clocks: nobody is sent to fields that are not there', () => {
  const body = (clocks?: boolean) => momentWords({ moment: 'back', status: 'active', reported: null, off: false, renewed: true, clocks })!.body;
  assert.match(body()!, /Under Your flight you can enter its departure time\.$/);
  assert.equal(body(false), 'A new flight is recorded, but not when it leaves. Ask your airline.');
});

test('somebody without a crew is not told to write to one, and whoever was told is still said', () => {
  const said = (back: boolean, noCrew: boolean, crewNotifyUnavailableReason: string | null = 'crew_notify_not_enabled', crewNotifiedCount = 0) => describeCrewNotification({ crewNotifiedCount, crewNotifyUnavailableReason, back, noCrew });
  for (const back of [true, false]) { assert.equal(said(back, true), null); assert.match(said(back, false)!, /^Your crew was not told/); assert.match(said(back, true, null, 2)!, /^2 crewmates were told/); }
});
