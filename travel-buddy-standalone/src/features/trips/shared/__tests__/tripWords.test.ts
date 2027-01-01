/**
 * What the trip cards say in place of the server's notes for developers: no ids,
 * codes, section marks or world time, and times on the trip's own clock.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  actionWords, commitmentWords, conflictWords, countOf, healthWords, lengthWords, plainSentence, tripClock, tripMoment, tripSpan,
} from '../tripWords.ts';

const ID = '8f3c1a2b-0000-4000-8000-000000000001';
const NOW = Date.parse('2026-09-28T12:00:00Z');

describe('lengths and counts', () => {
  it('reads as a person would say it', () => {
    assert.deepEqual([0, 45, 60, 240, 330, 47 * 60, 48 * 60, 75 * 60].map(lengthWords), ['0 min', '45 min', '1 h', '4 h', '5 h 30 min', '47 h', '2 days', '3 days']);
    assert.equal(lengthWords(-5), '0 min');
    assert.deepEqual([countOf(1, 'plan'), countOf(0, 'plan'), countOf(2, 'address', 'addresses')], ['1 plan', '0 plans', '2 addresses']);
  });
});

describe('the trip\'s clock', () => {
  it('prints an instant where the trip is, not where the phone is', () => {
    assert.equal(tripClock('2026-09-28T16:00:00Z', 'Asia/Tokyo'), '1:00 AM');
    assert.equal(tripClock('2026-09-28T16:00:00Z', 'America/New_York'), '12:00 PM');
    assert.equal(tripClock('not a time', 'Asia/Tokyo'), '?');
  });
  it('names the day only when it is not the one the reader is on', () => {
    // At this moment it is 21:00 of the 28th in Tokyo.
    assert.equal(tripMoment('2026-09-28T14:30:00Z', 'Asia/Tokyo', NOW), '11:30 PM');
    assert.equal(tripMoment('2026-09-28T16:00:00Z', 'Asia/Tokyo', NOW), 'Tue 29 Sep, 1:00 AM');
    assert.equal(tripMoment('2026-09-28T16:00:00Z', 'Asia/Tokyo', '2026-09-29'), '1:00 AM', 'a list about that day does not repeat it');
    assert.equal(tripMoment('2026-09-28T14:30:00Z', 'Asia/Tokyo', '2026-09-29'), 'Mon 28 Sep, 11:30 PM');
  });
  it('a span names one day, or both when it runs into another one', () => {
    assert.equal(tripSpan('2026-09-28T13:00:00Z', '2026-09-28T14:30:00Z', 'Asia/Tokyo', NOW), '10:00 PM to 11:30 PM');
    assert.equal(tripSpan('2026-09-29T01:00:00Z', '2026-09-29T03:00:00Z', 'Asia/Tokyo', NOW), 'Tue 29 Sep, 10:00 AM to 12:00 PM');
    assert.equal(tripSpan('2026-09-28T13:00:00Z', '2026-09-28T16:00:00Z', 'Asia/Tokyo', NOW), 'Mon 28 Sep, 10:00 PM to Tue 29 Sep, 1:00 AM');
  });
  it('an unknown zone falls back to the phone\'s clock instead of throwing', () => {
    assert.match(tripMoment('2026-09-28T14:30:00Z', 'Mars/Olympus', NOW), /\d?\d:\d\d.[AP]M$/);
  });
});

describe('what the server says about a trip', () => {
  const notes: Array<[string, string]> = [
    ['TRIP_RISK_REALISED', `risk ${ID} has been realised`], ['TRIP_RISK_OPEN_HIGH', `risk ${ID} is open at high`],
    ['TRIP_DISRUPTION_ACTIVE', `active severe transport disruption ${ID}`], ['REGROUP_OPEN', 'regroup checkpoint "Dragon Bridge" is open: 2 of 3 not yet arrived (§11.3)'],
    ['TRIP_TEMPORAL_CONFLICT', `NO_TIME_TO_TRAVEL: ${ID}`], ['FEASIBILITY_INFEASIBLE', `hop ${ID} is infeasible`], ['FEASIBILITY_UNKNOWN', 'no travel_time_minutes'],
    ['SAFETY_NEEDS_HELP', `member ${ID}`], ['NOBODY_KNOWS_THIS_YET', `trip_risks ${ID}`],
  ];
  it('is a sentence for each reason, with no id, code or section mark in it', () => {
    for (const [code, detail] of notes) {
      const words = healthWords({ code, detail });
      assert.match(words, /^[A-Z].{10,}/, code);
      assert.doesNotMatch(words, /§|_|[0-9a-f]{8}-/, code);
    }
    assert.equal(healthWords({ code: 'REGROUP_OPEN', detail: notes[3]![1] }), 'Meeting at Dragon Bridge: 2 of 3 not there yet');
    assert.equal(healthWords({ code: 'TRIP_DISRUPTION_ACTIVE', detail: notes[2]![1] }), 'A problem with the way you travel was reported');
  });
  it('is a sentence for each open action too, known or not', () => {
    for (const kind of ['resolve_conflict', 'check_on_member', 'regroup', 'review_risk', 'place_commitment', 'something_new']) {
      const words = actionWords({ kind, detail: `${kind}: ${ID} (§11.2)` });
      assert.match(words, /^[A-Z].{10,}/, kind);
      assert.doesNotMatch(words, /§|_|[0-9a-f]{8}-/, kind);
    }
  });
  it('a sentence written for people passes, a note for developers does not', () => {
    assert.equal(plainSentence('Discovery is paused while a safety event is open'), 'Discovery is paused while a safety event is open');
    assert.equal(plainSentence(`commitment ${ID} has no start`), '');
    assert.equal(plainSentence(null), '');
  });
  it('knows the clashes and the things one has to be on time for', () => {
    assert.equal(conflictWords('PLAN_OVERLAP'), 'Two plans overlap in time');
    assert.equal(conflictWords('SOMETHING_ELSE'), null, 'the caller decides what stands in');
    assert.deepEqual(['lodging', 'dinner_booking', ''].map(commitmentWords), ['Check in where you stay', 'Dinner booking', 'Something with a fixed time']);
  });
});
