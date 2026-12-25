/** The words around a layover's flights in other languages: what is put together, which hour is said, and what goes out. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { tr, withoutMarks } from '../../../../i18n/index.ts';
import { setActiveLocale, type Catalog } from '../../../../i18n/core.ts';
import { APP_LOCALES, type AppLocale } from '../../../../i18n/locales.ts';
import { speaking } from '../../../../i18n/testing/speaking.ts';
import { shownName } from '../../../../lib/location/shownPlace.ts';
import { formatStoredClock } from '../../../../i18n/format.ts';
import { airportClock, airportClockToday, flightEntryProblem, flightNews, flightTimesChange, legChoices, legSaveWords, type TripFlight, type TripLeg } from '../tripLayoverConnections.ts';

const flight = (id: string, designator: string | null, over: Partial<TripFlight> = {}): TripFlight => ({
  id, designator, departureAirport: 'LHR', arrivalAirport: 'FCO', scheduledDepartureAt: null, scheduledArrivalAt: null, departureTerminal: null, arrivalTerminal: null,
  departureGate: null, arrivalGate: null, status: 'scheduled', bestKnownDeparture: { at: null, basis: 'unknown' }, bestKnownArrival: { at: null, basis: 'unknown' }, ...over,
});
const OTHERS = APP_LOCALES.filter((l) => l !== 'en');

describe('the hour at an airport', () => {
  const LEAVES = '2027-06-02T23:30:00Z', BEFORE = Date.parse('2027-06-02T14:59:00Z'), THAT_DAY = Date.parse('2027-06-02T16:00:00Z');

  it('stands without its day on that day, however a language joins the two', async () => {
    for (const locale of OTHERS) {
      const [full, today, tomorrow, hour] = await speaking(locale, () => [
        airportClock(LEAVES, 'Asia/Tokyo', 'Tokyo'), airportClockToday(LEAVES, 'Asia/Tokyo', 'Tokyo', THAT_DAY), airportClockToday(LEAVES, 'Asia/Tokyo', 'Tokyo', BEFORE), formatStoredClock('08:30'),
      ].map((x) => withoutMarks(String(x))));
      assert.equal(tomorrow, full, locale);
      assert.match(full!, /2027/, locale);
      assert.ok(full!.endsWith(today!) && !/2027/.test(today!) && today!.includes(hour!), `${locale}: ${today}`);
    }
  });
});

describe('what is typed as a flight time', () => {
  const was = { departureLocal: '2027-06-02 15:00', arrivalLocal: '2027-06-02 18:00' };

  it('may have the digits of any keyboard and a year of the Thai calendar, and goes out as the server knows it', () => {
    for (const typed of ['٢٠٢٧-٠٦-٠٢ ١٥:٥٠', '๒๐๒๗-๐๖-๐๒ ๑๕:๕๐', '2570-06-02 15:50'])
      assert.deepEqual(flightTimesChange({ ...was, departureLocal: typed }, was), { ok: true, times: { departureLocal: '2027-06-02T15:50' } }, typed);
    assert.deepEqual(flightTimesChange({ ...was, departureLocal: '2570-06-02 15:00' }, was), { ok: false, problem: 'Nothing is changed yet.' });
  });

  it('is looked at on the clocks of its airport in those digits too', () => {
    const entry = { flight: 'BA286', departureAirport: 'LHR', arrivalAirport: 'FCO', departureLocal: '٢٠٢٧-٠٣-٢٨ ٠١:٣٠', arrivalLocal: '2570-03-28 09:00' };
    assert.match(String(flightEntryProblem(entry, { departureZone: 'Europe/London' })), /^2027-03-28 01:30 does not exist at LHR/);
    assert.equal(flightEntryProblem(entry), null);
  });
});

describe('texts out of two halves', () => {
  // A language that joins the two with another sign, and puts the time in front.
  const HALVES = { layover: {
    atTime: 'lúc {time}', halfFlightNowLands: '{when} thì {flight} hạ cánh', halfNextFlightLeaves: 'chuyến kế tiếp cất cánh {when}', missedLandsAfterLeaves: '{landing}; {leaving}. Lỡ nối chuyến.',
    onlyArrivingFlightWasSaved: 'Chỉ lưu được chuyến đến.', flightWasRefused: '{flight} bị từ chối.',
  } } as unknown as Catalog;
  const inHalves = <T>(run: () => T): T => { setActiveLocale('vi', HALVES); try { return run(); } finally { setActiveLocale('en', null); } };
  const COUNTS = { arrivalTime: '2027-06-02T10:05:00Z', departureTime: '2027-06-02T20:13:00Z' };

  it('follow the order of the language, and only the first word becomes large', () => {
    const news = inHalves(() => flightNews(
      { arrival: flight('in', 'BA286', { bestKnownArrival: { at: '2027-06-02T20:40:00Z', basis: 'estimated' } }), departure: null }, COUNTS, 'UTC', Date.parse('2027-06-02T09:00:00Z'),
    ));
    assert.equal(news?.said, 'Lúc 20:40 thì BA286 hạ cánh; chuyến kế tiếp cất cánh lúc 20:13. Lỡ nối chuyến.');
  });

  it('a flight without a number has a sentence of its own', () => {
    const refused = { state: 'partly', failed: { state: 'refused', status: 409, reason: 'x', detail: 'TRIP_FLIGHT_STALE' } } as const;
    assert.equal(inHalves(() => legSaveWords(refused, { arrivalSegment: flight('in', null), departureSegment: flight('out', 'BA1442') })), 'Chỉ lưu được chuyến đến. BA1442 bị từ chối.');
    assert.equal(legSaveWords(refused, { arrivalSegment: flight('in', null), departureSegment: flight('out', null) }), 'Only the arriving flight was saved. For the next flight it was refused.');
  });
});

it('the name that the server gives a layover in the plan is said in the language of the reader', async () => {
  const saved = 'Layover in London (LHR)', own = 'Layover in London';
  assert.equal(shownName(saved), saved);
  for (const locale of OTHERS) {
    const [shown, words, typed] = await speaking(locale, () => [shownName(saved), tr('layover.layoverInAirport', { city: 'London', airport: 'LHR' }), shownName(own)]);
    assert.deepEqual([shown, typed], [words, own], locale);
    const [unnamed, atAirport] = await speaking(locale, () => [shownName('Layover in stopover city (LHR)'), tr('layover.layoverAtAirport', { airport: 'LHR' })]); // nobody named the city
    assert.equal(unnamed, atAirport, locale);
  }
});

it('two legs of the same name are numbered in every language', async () => {
  const leg = (id: string): TripLeg => ({ id, legType: 'train', fromStageId: null, toStageId: null, fromLabel: 'Hue', toLabel: 'Da Nang', startsAt: null, endsAt: null });
  const labels = (locale: AppLocale) => speaking(locale, () => legChoices([leg('a'), leg('b')]).slice(1).map((c) => withoutMarks(c.label)));
  assert.deepEqual(await labels('en'), ['Hue → Da Nang (1)', 'Hue → Da Nang (2)']);
  assert.deepEqual(await labels('ar'), ['Hue ← Da Nang (1)', 'Hue ← Da Nang (2)']);
  assert.deepEqual(await labels('ja'), ['Hue → Da Nang（1）', 'Hue → Da Nang（2）']);
});
