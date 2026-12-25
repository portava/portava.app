/**
 * What the trip cards say in place of the server's notes for developers: no ids,
 * codes, section marks or world time, and times on the trip's own clock.
 */
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  actionWords, commitmentWords, conflictWords, countOf, healthWords, lengthWords, plainSentence, tripClock, tripMoment, tripSpan, listed, noAnswerText, written,
} from '../tripWords.ts';
import { ar } from '../../../../i18n/catalogs/ar/index.ts';
import { vi } from '../../../../i18n/catalogs/vi/index.ts';
import { setActiveLocale, tr, withoutMarks, type Catalog } from '../../../../i18n/core.ts'; import { ko as korean } from '../../../../i18n/catalogs/ko/index.ts'; import { APP_LOCALES } from '../../../../i18n/locales.ts'; import { speaking } from '../../../../i18n/testing/speaking.ts';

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
    assert.equal(tripSpan('2026-09-28T13:00:00Z', '2026-09-28T14:30:00Z', 'Asia/Tokyo', NOW), '10:00 PM–11:30 PM');
    assert.equal(tripSpan('2026-09-29T01:00:00Z', '2026-09-29T03:00:00Z', 'Asia/Tokyo', NOW), 'Tue 29 Sep, 10:00 AM–12:00 PM');
    assert.equal(tripSpan('2026-09-28T13:00:00Z', '2026-09-28T16:00:00Z', 'Asia/Tokyo', NOW), 'Mon 28 Sep, 10:00 PM – Tue 29 Sep, 1:00 AM');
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

afterEach(() => setActiveLocale('en', null));

/** Korean, as domain/trips/services/tripNowTexts.ts of the server writes it; `…En` is what it was translated from. */
describe('what a server says that translates its notes', () => {
  const en = {
    regroup: 'regroup checkpoint "Dragon Bridge" is open: 2 of 3 not yet arrived (§11.3)', travel: 'NO_TIME_TO_TRAVEL: 45 min of travel (a lower bound) plus 20 min of preparation does not fit between event and booking',
    disruption: `active severe transport disruption ${ID}`, realised: `risk ${ID} has been realised`, help: "a crew member's Safe Return is in NEEDS_HELP", people: 'Take the bus from the main station instead',
  };
  const ko: Record<keyof typeof en, string> = {
    regroup: '‘Dragon Bridge’ 모임 지점: 3명 중 2명이 아직 도착하지 않았어요', travel: '일정과 예약 사이에 이동 45분과 준비 20분이 들어가지 않아요', disruption: '진행 중인 심각한 교통 문제', realised: '위험이 현실이 됐어요',
    help: '크루 한 명의 안전 귀가에서 도움이 필요해요', people: '중앙역에서 버스를 타세요',
  };
  const both = (name: keyof typeof en) => ({ detail: ko[name], detailEn: en[name] });
  it('gives the same sentence with the same numbers as the English note, in the words of the app', () => {
    setActiveLocale('ko', korean as Catalog);
    for (const [code, name] of [['REGROUP_OPEN', 'regroup'], ['TRIP_TEMPORAL_CONFLICT', 'travel'], ['TRIP_DISRUPTION_ACTIVE', 'disruption'], ['TRIP_RISK_REALISED', 'realised']] as const) {
      assert.equal(healthWords({ code, ...both(name) }), healthWords({ code, detail: en[name] }), code);
      assert.notEqual(healthWords({ code, ...both(name) }), ko[name], code);
    }
    assert.equal(healthWords({ code: 'REGROUP_OPEN', ...both('regroup') }), tr('itinerary.meetingNotThereYet', { place: 'Dragon Bridge', missing: '2', total: '3' }));
    assert.equal(healthWords({ code: 'TRIP_DISRUPTION_ACTIVE', ...both('disruption') }), tr('itinerary.problemTransport'));
    for (const [kind, name] of [['regroup', 'regroup'], ['resolve_conflict', 'travel'], ['check_on_member', 'help'], ['review_risk', 'realised'], ['something_new', 'realised']] as const) {
      assert.equal(actionWords({ kind, ...both(name) }), actionWords({ kind, detail: en[name] }), kind);
    }
    assert.equal(actionWords({ kind: 'resolve_conflict', ...both('travel') }), tr('itinerary.notEnoughTimeTravelBetweenThem'));
  });
  it('has the place and both numbers in every language', async () => {
    for (const locale of APP_LOCALES) {
      const said = withoutMarks(await speaking(locale, () => healthWords({ code: 'REGROUP_OPEN', ...both('regroup') })));
      for (const part of ['Dragon Bridge', '2', '3']) assert.ok(said.includes(part), `${locale}: ${said}`);
      assert.doesNotMatch(said, /§|checkpoint|모임 지점/, locale);
    }
  });
  it('shows its translation where the English was written for people', () => {
    setActiveLocale('ko', korean as Catalog);
    for (const said of [healthWords({ code: 'SOMETHING_NEW', ...both('people') }), actionWords({ kind: 'something_new', ...both('people') }), written(ko.people, en.people)]) assert.equal(said, ko.people);
    assert.equal(written(ko.realised, en.realised), '', 'a note for developers is one in every language');
  });
  it('is still right, only less exact, when the English did not come along', () => {
    setActiveLocale('ko', korean as Catalog);
    assert.equal(healthWords({ code: 'REGROUP_OPEN', detail: ko.regroup }), tr('itinerary.meetingNotAllThere'));
    assert.equal(healthWords({ code: 'TRIP_TEMPORAL_CONFLICT', detail: ko.travel }), tr('itinerary.twoThingsDoNotFit'));
    assert.equal(healthWords({ code: 'TRIP_DISRUPTION_ACTIVE', detail: ko.disruption }), tr('itinerary.problemReported'));
  });
});

describe('what a request that got no answer says', () => {
  const offline = new TypeError('Network request failed'); // from the phone, in English in every language
  it('is in the language of the app, and says what our own code said', () => {
    assert.equal(noAnswerText(offline), 'Network request failed');
    setActiveLocale('vi', vi as Catalog);
    assert.equal(noAnswerText(offline), 'lỗi mạng');
    assert.equal(noAnswerText(new Error('Hãy đăng nhập lại để tiếp tục.')), 'Hãy đăng nhập lại để tiếp tục.');
    assert.equal(noAnswerText(undefined), 'lỗi mạng');
  });
});

describe('a list of names', () => {
  it('has the comma of the language, and keeps each name whole in a line that runs right to left', () => {
    assert.equal(listed(['Linh', 'Mai', 'An']), 'Linh, Mai, An');
    setActiveLocale('ar', ar as Catalog);
    assert.equal(withoutMarks(listed(['Linh', 'Mai', 'An'])), 'Linh، Mai، An');
    assert.equal(listed(['Linh', 'Mai']), '\u2068Linh\u2069، \u2068Mai\u2069');
  });
});
