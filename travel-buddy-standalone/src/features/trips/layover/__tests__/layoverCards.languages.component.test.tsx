/**
 * The cards around a layover in other languages: no English is left on them, and the times, flights and airports are in
 * their places. What the cards do is tested in English, each in its own file.
 */
import { inLanguage } from '../../../../i18n/testing/inLanguage.ts';
import type { LayoverJourneyState } from '../useLayoverJourney.ts';
import type { TripFlight } from '../tripLayoverConnections.ts';

// NOTE: intentional stub: the cards only open pages with it.
jest.mock('expo-router', () => ({ router: { push: jest.fn(), dismissTo: jest.fn() }, useFocusEffect: () => {} }));

const NOW = Date.parse('2027-06-02T08:00:00Z');
const flight = (id: string, designator: string | null, over: Partial<TripFlight> = {}): TripFlight => ({
  id, designator, createdBy: 'me', departureAirport: 'LHR', arrivalAirport: 'FCO', scheduledDepartureAt: '2027-06-02T16:20:00Z', scheduledArrivalAt: '2027-06-02T18:55:00Z', departureTerminal: null,
  arrivalTerminal: null, departureGate: null, arrivalGate: null, status: 'unknown', bestKnownDeparture: { at: '2027-06-02T15:50:00Z', basis: 'estimated' }, bestKnownArrival: { at: '2027-06-02T10:45:00Z', basis: 'estimated' }, ...over,
});
const leg = { id: 'l1', legType: 'flight', fromStageId: null, toStageId: null, fromLabel: 'Hue', toLabel: null, startsAt: null, endsAt: null };
const placement = { status: 'within_leg' as const, arrivalLeg: leg, departureLeg: leg, stageId: null };
const unknown = flight('x', null, { status: 'cancelled' });

describe.each(['vi', 'ar', 'ko', 'zh', 'es', 'pt', 'fr', 'ja', 'th'] as const)('the cards around a layover in %s', (locale) => {
  const app = inLanguage(locale, () => ({
    ...require('../TripFlightsList.tsx') as typeof import('../TripFlightsList.tsx'),
    ...require('../TripRunningLayover.tsx') as typeof import('../TripRunningLayover.tsx'),
    ...require('../../map/LayoverOnMap.tsx') as typeof import('../../map/LayoverOnMap.tsx'),
    ...require('../../map/tripLayoverPoints.ts') as typeof import('../../map/tripLayoverPoints.ts'),
    ...require('../../../../components/layover/LayoverJourneyCard.tsx') as typeof import('../../../../components/layover/LayoverJourneyCard.tsx'),
    ...require('../../../../i18n/index.ts') as typeof import('../../../../i18n/index.ts'), ...require('../../../../lib/meetupTime.ts') as typeof import('../../../../lib/meetupTime.ts'),
    startsLeftToRight: (require('../../../../i18n/core.ts') as typeof import('../../../../i18n/core.ts')).startsLeftToRight,
  }));
  let clock: jest.SpyInstance;
  beforeEach(() => { clock = jest.spyOn(Date, 'now').mockReturnValue(NOW); });
  afterEach(() => { clock.mockRestore(); });
  /** Everything on the screen, without the invisible marks. */
  const shown = () => { const { screen, withoutMarks } = app(); return withoutMarks(JSON.stringify(screen.toJSON())); };

  it('the flights of the trip', async () => {
    const { TripFlightsList, render, fireEvent, screen, englishOnScreen, showClock } = app(), hint = { es: 'AAAA-MM-DD HH:MM', pt: 'AAAA-MM-DD HH:MM', fr: 'AAAA-MM-JJ HH:MM' }[locale as string] ?? 'YYYY-MM-DD HH:MM';
    const segments = [flight('a', 'BA286'), unknown];
    await render(<TripFlightsList tripId="t1" currentUserId="me" legs={[leg]} load={jest.fn(async () => ({ state: 'ok' as const, data: { segments } }))} zoneOf={jest.fn(async () => 'Europe/London')} />);
    await fireEvent.press(screen.getByTestId('trip-flights-toggle'));
    await screen.findByTestId('trip-flight-planned-a');
    await fireEvent.press(screen.getByTestId('trip-flight-edit-a'));
    expect(englishOnScreen('layover')).toEqual([]);
    for (const part of ['BA286', 'LHR', 'FCO', showClock('17:20', 'numeric'), showClock('16:50', 'numeric')]) expect(shown()).toContain(part);
    expect(screen.getAllByPlaceholderText(hint)).toHaveLength(2);
    await fireEvent.press(screen.getByTestId('trip-flight-times-save-a')); // nothing was changed
    expect(screen.getByTestId('trip-flight-times-problem-a').props.children).not.toBe('');
    expect(englishOnScreen('layover')).toEqual([]);
  });

  it('what became of a flight that somebody else removed: its number does not turn the line round', async () => {
    const { TripFlightsList, render, fireEvent, screen, isRTL, startsLeftToRight } = app();
    const load = jest.fn(async () => ({ state: 'ok' as const, data: { segments: [] as TripFlight[] } })).mockResolvedValueOnce({ state: 'ok', data: { segments: [flight('a', 'BA286')] } });
    const change = jest.fn(async () => ({ state: 'refused' as const, status: 404, reason: 'not_found', detail: 'not_found' }));
    await render(<TripFlightsList tripId="t1" currentUserId="me" load={load} change={change} zoneOf={jest.fn(async () => 'Europe/London')} />);
    await fireEvent.press(screen.getByTestId('trip-flights-toggle'));
    await fireEvent.press(await screen.findByTestId('trip-flight-edit-a'));
    await fireEvent.changeText(screen.getByTestId('trip-flight-a-departureLocal'), '2027-06-02 17:50');
    await fireEvent.press(screen.getByTestId('trip-flight-times-save-a'));
    const said = (await screen.findByTestId('trip-flights-notice')).props.children as string;
    expect(said).toContain('BA286');
    expect(startsLeftToRight(said)).toBe(!isRTL());
  });

  it('the running layover, with a flight that moved', async () => {
    const { TripRunningLayover, render, englishOnScreen, showClock } = app();
    const running = { sessionId: 's1', status: 'active', state: 'RETURN_SOON', iata: 'LHR', city: 'London', arrivalTime: '2027-06-02T10:05:00Z', departureTime: '2027-06-02T16:20:00Z', timezone: 'Europe/London',
      connectionKey: null, placement, handedOver: true, arrivalFlight: flight('in', 'BA286', { status: 'diverted' }), departureFlight: flight('out', 'BA560') };
    await render(<TripRunningLayover part="now" layovers={{ read: { state: 'ok', data: { connections: [], degraded: false, degradedReasons: [], running: [running] } }, stale: false, refresh: async () => {}, retry: async () => {} }} />);
    expect(englishOnScreen('layover')).toEqual([]);
    for (const part of ['BA286', 'BA560', 'London', 'Hue', showClock('16:50', 'numeric'), showClock('17:20', 'numeric')]) expect(shown()).toContain(part);
  });

  it('the trip around the layover, with other flights that fit', async () => {
    const { LayoverJourneyCard, render, englishOnScreen } = app();
    const time = (at: string | null) => ({ flight: at, layover: '2027-06-02T10:05:00Z' });
    const data = { trip: { id: 't1', title: 'Rome' }, placement, arrivalFlight: flight('in', 'BA286'), departureFlight: unknown, agreement: { inSync: false, arrival: time('2027-06-02T10:45:00Z'), departure: time(null) },
      candidates: [{ tripId: 't2', tripTitle: null, arrivalSegment: flight('a', 'AZ201'), departureSegment: flight('b', 'AZ7') }, { tripId: 't2', tripTitle: null, arrivalSegment: flight('c', null), departureSegment: null }] };
    const journey = { read: { state: 'ok', data }, stale: true, sending: null, result: null, telling: false, tells: false, untold: null } as unknown as LayoverJourneyState;
    await render(<LayoverJourneyCard journey={journey} status="active" tripId="t1" timezone="Europe/London" place="London" />);
    expect(englishOnScreen('layover')).toEqual([]);
    for (const part of ['Rome', 'BA286', 'AZ201', 'AZ7', '2027']) expect(shown()).toContain(part);
  });

  it('the layover beside the map', async () => {
    const { LayoverOnMap, LayoverNotOnMap, LayoverUnread, layoverTitle, render, englishOnScreen } = app();
    const title = layoverTitle('London (LHR)', 'LHR');
    await render(<><LayoverOnMap layover={{ sessionId: 's1', title, lat: 1, lng: 2, endsAt: null, underWay: true }} open={() => {}} /><LayoverNotOnMap title={title} /><LayoverUnread retry={() => {}} /></>);
    expect(englishOnScreen('layover', 'map')).toEqual([]);
    expect(shown().split('London (LHR)').length).toBeGreaterThan(3); // the row, its label for a screen reader, and the one that is not on the map
  });
});
