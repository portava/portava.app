/**
 * The trip around a layover, on its dashboard: what it says, what it offers, what it sends, and the way back.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { LayoverJourneyCard } from '../LayoverJourneyCard.tsx';
import { useLayoverJourney } from '../../../features/trips/layover/useLayoverJourney.ts';

const mockDismissTo = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), router: { dismissTo: (...a: unknown[]) => mockDismissTo(...a) },
  useFocusEffect: (effect: () => void) => jest.requireActual('../../../features/trips/layover/__tests__/pageFocus.ts').useFocusEffect(effect),
}));
beforeEach(() => { mockDismissTo.mockClear(); });

const at = (iso: string | null) => ({ at: iso, basis: iso ? 'scheduled' : 'unknown' });
const flight = (id: string, designator: string, over: Record<string, unknown> = {}) => ({
  id, tripId: 't1', designator, departureAirport: 'LHR', arrivalAirport: 'LHR', status: 'unknown', bestKnownDeparture: at(null), bestKnownArrival: at(null), ...over,
});
const LANDS = '2027-06-02T10:05:00Z', LEAVES = '2027-06-02T16:20:00Z';
const ba286 = flight('in', 'BA286', { departureAirport: 'SFO', bestKnownArrival: at(LANDS) }), ba1442 = flight('out', 'BA1442', { arrivalAirport: 'FCO', bestKnownDeparture: at(LEAVES) });
const leg = { id: 'l1', legType: 'flight', fromStageId: null, toStageId: null, fromLabel: 'San Francisco', toLabel: 'Rome', startsAt: null, endsAt: null };
const place = (status: string) => ({ status, arrivalLeg: status === 'within_leg' ? leg : null, departureLeg: status === 'within_leg' ? leg : null, stageId: null });
const synced = { inSync: true, arrival: { flight: LANDS, layover: LANDS }, departure: { flight: LEAVES, layover: LEAVES } };
const journey = (over: Record<string, unknown> = {}) => ({ trip: { id: 't1', title: 'Rome in June' }, placement: place('within_leg'), arrivalFlight: ba286, departureFlight: ba1442, agreement: synced, candidates: [], ...over });
const UNLINKED = { placement: place('not_linked'), arrivalFlight: null, departureFlight: null, agreement: { inSync: true, arrival: null, departure: null } };
const ok = (over?: Record<string, unknown>) => ({ state: 'ok' as const, data: journey(over) as any });
const done = (over?: Record<string, unknown>) => ({ state: 'done', status: 200, data: journey(over) });

type Props = Omit<React.ComponentProps<typeof LayoverJourneyCard>, 'journey'> & Omit<Parameters<typeof useLayoverJourney>[1], 'live'> & { sessionId: string };
/** The card on a page that holds the read, as the dashboard does. */
function Page({ sessionId, refreshKey, onChanged, onUnsure, load, tie, takeOut, ...props }: Props) {
  const journey = useLayoverJourney(sessionId, { live: false, refreshKey, onChanged, onUnsure, load, tie, takeOut });
  return <LayoverJourneyCard journey={journey} {...props} />;
}
const card = (over: Partial<Props>) => <Page sessionId="s1" status="active" tripId="t1" timezone="Europe/London" place="London" {...over} />;
const show = async (over: Partial<Props>) => { const v = await render(card(over)); await act(async () => {}); return v; };
const reads = (...answers: unknown[]) => answers.reduce<jest.Mock>((m, a, i) => (i === answers.length - 1 ? m.mockResolvedValue(a) : m.mockResolvedValueOnce(a)), jest.fn()) as any;

it('tied to both flights: the trip, the way through it, the leg, and back to the trip', async () => {
  const load = reads(ok());
  await show({ load });
  expect(load.mock.calls).toEqual([['s1']]);
  expect(screen.getByText('Part of your trip: Rome in June')).toBeTruthy();
  expect(screen.getByText('BA286 from SFO → this layover → BA1442 to FCO')).toBeTruthy();
  expect(screen.getByText('Part of this leg: San Francisco → Rome.')).toBeTruthy();
  for (const id of ['layover-journey-times', 'layover-journey-offers', 'layover-journey-no-offers']) expect(screen.queryByTestId(id)).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Back to trip Rome in June' }));
  expect(mockDismissTo.mock.calls).toEqual([['/trip/t1']]);
});

it('when the flight and the layover have different times it says both, and takes the flight\'s from the same two flights', async () => {
  const load = reads(ok({ agreement: { ...synced, inSync: false, arrival: { flight: '2027-06-02T10:45:00Z', layover: LANDS } } }));
  const tie = jest.fn().mockResolvedValue(done()), onChanged = jest.fn();
  await show({ load, tie: tie as any, onChanged });
  expect(screen.getByText('BA286 lands Wed 2 Jun 2027, 11:45 AM (London time)')).toBeTruthy();
  expect(screen.getByText('This layover starts Wed 2 Jun 2027, 11:05 AM (London time)')).toBeTruthy();
  expect(screen.queryByText(/This layover ends/)).toBeNull(); // the other end agrees
  await fireEvent.press(screen.getByText('Use the flight’s times'));
  expect(tie.mock.calls).toEqual([['s1', { tripId: 't1', arrivalSegmentId: 'in', departureSegmentId: 'out' }]]);
  await waitFor(() => screen.getByText('Saved. This layover now has the flight’s times.'));
  expect(screen.queryByTestId('layover-journey-times')).toBeNull();
  expect(onChanged).toHaveBeenCalledTimes(1);
});

it('a flight time nobody knows is said, and there is nothing to take over', async () => {
  await show({ load: reads(ok({ agreement: { inSync: false, arrival: { flight: null, layover: LANDS }, departure: synced.departure } })) });
  expect(screen.getByText('A flight time is missing')).toBeTruthy();
  expect(screen.getByText('BA286 has no landing time yet')).toBeTruthy();
  expect(screen.queryByText('Use the flight’s times')).toBeNull();
});

it('not tied to a flight: the flights that fit, whose trip they are from, and Attach for exactly those', async () => {
  const candidates = [
    { tripId: 't1', tripTitle: 'Rome in June', arrivalSegment: ba286, departureSegment: ba1442 },
    { tripId: 't2', tripTitle: 'Work', arrivalSegment: null, departureSegment: flight('az', 'AZ201', { arrivalAirport: 'LIN', bestKnownDeparture: at('2027-06-02T17:00:00Z') }) },
  ];
  const tie = jest.fn().mockResolvedValue(done()), onChanged = jest.fn();
  await show({ load: reads(ok({ ...UNLINKED, candidates })), tie: tie as any, onChanged });
  expect(screen.getByText('Not tied to a flight yet.')).toBeTruthy();
  expect(screen.getByText('BA286 from SFO lands Wed 2 Jun 2027, 11:05 AM (London time)')).toBeTruthy();
  expect(screen.getByText('BA1442 to FCO leaves Wed 2 Jun 2027, 5:20 PM (London time)')).toBeTruthy();
  expect(screen.getByText('AZ201 to LIN leaves Wed 2 Jun 2027, 6:00 PM (London time)')).toBeTruthy();
  expect(screen.getByText('From your trip Work. The layover moves to that trip.')).toBeTruthy();
  expect(screen.getByText('When you attach a flight, this layover takes its times.')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Attach BA286 and BA1442 to this layover' }));
  expect(tie.mock.calls).toEqual([['s1', { tripId: 't1', arrivalSegmentId: 'in', departureSegmentId: 'out' }]]);
  await waitFor(() => screen.getByText('BA286 from SFO → this layover → BA1442 to FCO'));
  expect(onChanged).toHaveBeenCalledTimes(1);
});

it('a layover in no trip shows what it could be part of, and nothing at all when nothing fits', async () => {
  const candidates = [{ tripId: 't2', tripTitle: null, arrivalSegment: ba286, departureSegment: null }];
  const view = await show({ tripId: null, load: reads(ok({ ...UNLINKED, trip: null, candidates })) });
  expect(screen.getByText('Is this layover part of a trip?')).toBeTruthy();
  expect(screen.getByText('From your trip.')).toBeTruthy();
  expect(screen.queryByText('Back to trip')).toBeNull();
  await view.unmount();
  await show({ tripId: null, load: reads(ok({ ...UNLINKED, trip: null })) });
  expect(screen.toJSON()).toBeNull();
});

it('one flight missing: says which, offers what fits, and says which flight an offer lets go', async () => {
  const other = flight('az', 'AZ201', { bestKnownDeparture: at(LEAVES) });
  await show({ load: reads(ok({ departureFlight: null, placement: place('no_leg'), agreement: { ...synced, departure: null }, candidates: [{ tripId: 't1', tripTitle: 'Rome in June', arrivalSegment: null, departureSegment: other }] })) });
  expect(screen.getByText('BA286 from SFO → this layover → next flight not known')).toBeTruthy();
  expect(screen.getByText('BA286 will no longer be tied to this layover.')).toBeTruthy();
  expect(screen.queryByText(/The layover moves/)).toBeNull();
});

it('flights without a number are named by their airport, or by their place around the layover, never by the word "Flight" in a sentence', async () => {
  const bare = (f: object, over: object = {}) => ({ ...f, designator: null, ...over });
  const candidate = (arrivalSegment: object | null, departureSegment: object | null) => ({ tripId: 't1', tripTitle: null, arrivalSegment, departureSegment });
  const now = { arrivalFlight: bare(ba286, { departureAirport: null }), departureFlight: bare(ba1442, { arrivalAirport: null }) };
  const candidates = [
    candidate(bare(ba286, { id: 'a' }), bare(ba1442, { id: 'b' })), candidate(now.arrivalFlight, bare(ba1442, { id: 'c', arrivalAirport: null })),
    candidate(bare(ba286, { id: 'd', departureAirport: null }), now.departureFlight), candidate(null, bare(ba1442, { id: 'e' })),
  ];
  await show({ load: reads(ok({ ...now, candidates })) });
  expect(screen.getByText('Flight → this layover → flight')).toBeTruthy();
  const offer = (id: string) => within(screen.getByTestId(`layover-journey-offer-${id}`));
  const [LANDING, LEAVING] = ['Wed 2 Jun 2027, 11:05 AM (London time)', 'Wed 2 Jun 2027, 5:20 PM (London time)'];
  for (const text of [`Flight from SFO lands ${LANDING}`, `Flight to FCO leaves ${LEAVING}`, 'The two flights this layover has now will no longer be tied to it.']) expect(offer('a-b').getByText(text)).toBeTruthy();
  for (const text of [`Your flight lands ${LANDING}`, `Your next flight leaves ${LEAVING}`, 'The next flight this layover has now will no longer be tied to it.']) expect(offer('in-c').getByText(text)).toBeTruthy();
  expect(offer('d-out').getByText('The arriving flight this layover has now will no longer be tied to it.')).toBeTruthy();
  expect(offer('a-b').getByRole('button', { name: 'Attach both flights to this layover' })).toBeTruthy();
  expect(offer('none-e').getByRole('button', { name: 'Attach this flight to this layover' })).toBeTruthy();
});

it('nothing fits yet: says how to get there', async () => {
  await show({ load: reads(ok({ ...UNLINKED })) });
  expect(screen.getByText('Add your flights to the trip, and you can attach them here.')).toBeTruthy();
  expect(screen.getByText('Back to trip')).toBeTruthy();
});

it('after the next flight is cancelled the first one alone is no offer: it says to add the new flight', async () => {
  const cancelled = { departureFlight: { ...ba1442, status: 'cancelled' }, candidates: [{ tripId: 't1', tripTitle: null, arrivalSegment: ba286, departureSegment: null }] };
  await show({ load: reads(ok(cancelled)) });
  expect(screen.queryByText('Attach')).toBeNull();
  expect(screen.getByText('Add your flights to the trip, and you can attach them here.')).toBeTruthy();
});

it('"Saved" goes when the times differ again, and does not come back with them', async () => {
  const differs = ok({ agreement: { ...synced, inSync: false, departure: { flight: '2027-06-02T15:50:00Z', layover: LEAVES } } }), load = reads(differs);
  const saved = 'Saved. This layover now has the flight’s times.';
  const view = await show({ load, tie: jest.fn().mockResolvedValue(done()) as any });
  await fireEvent.press(screen.getByText('Use the flight’s times'));
  await waitFor(() => screen.getByText(saved));
  await view.rerender(card({ load, refreshKey: 1 }));
  await waitFor(() => screen.getByText('BA1442 leaves Wed 2 Jun 2027, 4:50 PM (London time)'));
  expect(screen.queryByText(saved)).toBeNull();
  load.mockResolvedValue(ok());
  await view.rerender(card({ load, refreshKey: 2 }));
  await waitFor(() => expect(screen.queryByTestId('layover-journey-times')).toBeNull());
  expect(screen.queryByText(saved)).toBeNull();
});

it('a flight that was removed, and one that is cancelled, are said', async () => {
  const view = await show({ load: reads(ok({ arrivalFlight: null, placement: place('flight_removed') })) });
  expect(screen.getByText('A flight of this layover was removed from the trip. The layover keeps its times.')).toBeTruthy();
  await view.unmount();
  await show({ load: reads(ok({ departureFlight: { ...ba1442, status: 'cancelled' }, agreement: { ...synced, inSync: false, departure: { flight: LANDS, layover: LEAVES } } })) });
  expect(screen.getByText('BA1442 is cancelled.')).toBeTruthy();
  expect(screen.queryByText('Use the flight’s times')).toBeNull();
  expect(screen.getByTestId('layover-journey-no-offers')).toBeTruthy(); // the flight they were moved to can be added
});

it.each(['completed', 'cancelled', 'expired'] as const)('over (%s): the trip and the way back stay, and nothing can be attached', async (status) => {
  const candidates = [{ tripId: 't1', tripTitle: 'Rome in June', arrivalSegment: ba286, departureSegment: ba1442 }];
  await show({ status, load: reads(ok({ departureFlight: null, agreement: { ...synced, inSync: false, arrival: { flight: LEAVES, layover: LANDS } }, candidates })) });
  expect(screen.getByText('Part of your trip: Rome in June')).toBeTruthy();
  expect(screen.getAllByRole('button').map((b) => b.props.accessibilityLabel)).toEqual(['Back to trip Rome in June']);
  expect(screen.queryByTestId('layover-journey-times')).toBeNull();
});

it('a layover that is over is not told what it could still become', async () => {
  const view = await show({ status: 'completed', load: reads(ok({ ...UNLINKED })) });
  expect(screen.queryByText(/yet/)).toBeNull();
  expect(screen.queryByTestId('layover-journey-no-offers')).toBeNull();
  await view.unmount();
  await show({ status: 'completed', load: reads(ok()) });
  expect(screen.getByText('Part of this leg: San Francisco → Rome.')).toBeTruthy();
});

it('on the way back to the airport the difference is said, and nothing is offered that would be refused', async () => {
  await show({ status: 'returning', load: reads(ok({ agreement: { ...synced, inSync: false, departure: { flight: '2027-06-02T16:50:00Z', layover: LEAVES } } })) });
  expect(screen.getByText('BA1442 leaves Wed 2 Jun 2027, 5:50 PM (London time)')).toBeTruthy();
  expect(screen.getAllByRole('button')).toHaveLength(1);
});

describe('"Take it out of this trip"', () => {
  const candidates = [{ tripId: 't1', tripTitle: 'Rome in June', arrivalSegment: ba286, departureSegment: ba1442 }];
  const out = (over: Record<string, unknown> = {}) => done({ ...UNLINKED, trip: null, candidates, ...over });
  let ask: jest.SpyInstance;
  beforeEach(() => { ask = jest.spyOn(Alert, 'alert').mockImplementation(() => {}); });
  afterEach(() => { ask.mockRestore(); });
  const leave = () => fireEvent.press(screen.getByText('Take it out of this trip'));
  const answer = (text: string) => act(async () => { ask.mock.calls[ask.mock.calls.length - 1][2].find((b: { text: string }) => b.text === text).onPress(); });

  it('asks first, takes the layover out, and lists the same flights again: attaching them undoes it', async () => {
    const takeOut = jest.fn().mockResolvedValue(out()) as any, tie = jest.fn().mockResolvedValue(done()) as any, onChanged = jest.fn();
    await show({ load: reads(ok()), takeOut, tie, onChanged });
    expect(screen.getAllByRole('button').map((b) => b.props.testID)).toEqual(['layover-journey-back-to-trip', 'layover-journey-leave']);
    const quiet = screen.getByText('Take it out of this trip');
    await act(async () => { fireEvent.press(quiet); fireEvent.press(quiet); });
    expect(ask.mock.calls.map((c) => c.slice(0, 2))).toEqual([['Take this layover out of Rome in June?', 'It keeps its times. Your flights stay in the trip.']]);
    expect(takeOut).not.toHaveBeenCalled();
    await answer('Take it out');
    expect(takeOut.mock.calls).toEqual([['s1']]);
    expect(screen.getByText('Done. This layover is no longer part of Rome in June.')).toBeTruthy();
    expect(screen.getByText('Is this layover part of a trip?')).toBeTruthy();
    for (const gone of ['Back to trip', 'Take it out of this trip']) expect(screen.queryByText(gone)).toBeNull();
    expect(onChanged).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByText('Attach'));
    expect(tie.mock.calls).toEqual([['s1', { tripId: 't1', arrivalSegmentId: 'in', departureSegmentId: 'out' }]]);
    await waitFor(() => screen.getByText('Part of your trip: Rome in June'));
  });

  it('"Keep it in the trip" sends nothing, and it can be asked again', async () => {
    const takeOut = jest.fn() as any;
    await show({ load: reads(ok()), takeOut });
    await leave();
    await answer('Keep it in the trip');
    await leave();
    expect(ask).toHaveBeenCalledTimes(2);
    expect(takeOut).not.toHaveBeenCalled();
    expect(screen.getByText('Part of your trip: Rome in June')).toBeTruthy();
  });

  it('says that it is out also when nothing fits it any more', async () => {
    await show({ load: reads(ok()), takeOut: jest.fn().mockResolvedValue(out({ candidates: [] })) as any });
    await leave();
    await answer('Take it out');
    expect(screen.getByText('Not part of a trip')).toBeTruthy();
    expect(screen.getByText('Done. This layover is no longer part of Rome in June.')).toBeTruthy();
    expect(screen.queryByTestId('layover-journey-no-offers')).toBeNull();
  });

  it.each(['returning', 'completed', 'cancelled', 'expired'] as const)('is not offered for a layover that is %s', async (status) => {
    await show({ status, load: reads(ok()) });
    expect(screen.getByText('Back to trip')).toBeTruthy();
    expect(screen.queryByText('Take it out of this trip')).toBeNull();
  });

  it('is not offered for a layover that is in no trip', async () => {
    await show({ load: reads(ok({ ...UNLINKED, trip: null, candidates })) });
    expect(screen.getByText('Attach')).toBeTruthy();
    expect(screen.queryByText('Take it out of this trip')).toBeNull();
  });

  it.each([
    ['a refusal is said in the server\'s words, and the layover stays where it is', { state: 'refused', status: 403, reason: 'forbidden', detail: 'That is not possible.' }, /^That is not possible\.$/, [0, 0]],
    ['when it is refused because the layover is over, the dashboard reads it again', { state: 'refused', status: 409, reason: 'session_not_active', detail: 'This layover is over.' }, /^This layover is over\.$/, [1, 0]],
    ['without an answer nothing is claimed, and the dashboard looks quietly at what is stored', { state: 'unavailable', detail: 'offline' }, /We could not confirm this change/, [0, 1]],
  ])('%s', async (_, result, text, calls) => {
    const onChanged = jest.fn(), onUnsure = jest.fn(), load = reads(ok());
    await show({ load, takeOut: jest.fn().mockResolvedValue(result) as any, onChanged, onUnsure });
    await leave();
    await answer('Take it out');
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.getByText('Part of your trip: Rome in June')).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
    expect([onChanged, onUnsure].map((f) => f.mock.calls.length)).toEqual(calls);
  });
});

it('two quick taps attach once', async () => {
  let answer!: (v: unknown) => void;
  const tie = jest.fn(() => new Promise((r) => { answer = r; }));
  await show({ load: reads(ok({ ...UNLINKED, candidates: [{ tripId: 't1', tripTitle: null, arrivalSegment: ba286, departureSegment: ba1442 }] })), tie: tie as any });
  const attach = screen.getByText('Attach').parent!;
  await act(async () => { attach.props.onClick(); attach.props.onClick(); });
  expect(tie).toHaveBeenCalledTimes(1);
  await act(async () => { answer(done()); });
});

it('a refusal is said in the server\'s words; nothing is claimed, the dashboard is left alone, the offers are read again', async () => {
  const candidates = [{ tripId: 't1', tripTitle: null, arrivalSegment: ba286, departureSegment: ba1442 }];
  const load = reads(ok({ ...UNLINKED, candidates }), ok({ ...UNLINKED })), onChanged = jest.fn();
  await show({ load, onChanged, tie: jest.fn().mockResolvedValue({ state: 'refused', status: 409, reason: 'pair_in_use', detail: 'You already have a layover for these two flights.' }) as any });
  await fireEvent.press(screen.getByText('Attach'));
  await waitFor(() => screen.getByText('You already have a layover for these two flights.'));
  expect(onChanged).not.toHaveBeenCalled();
  expect(load).toHaveBeenCalledTimes(2);
  expect(screen.queryByText('Attach')).toBeNull();
});

it('the answer to a pressed "Attach" stands inside that suggestion, and nowhere else; once that one is gone, on the card', async () => {
  const two = [
    { tripId: 't1', tripTitle: null, arrivalSegment: ba286, departureSegment: ba1442 },
    { tripId: 't1', tripTitle: null, arrivalSegment: null, departureSegment: flight('later', 'BA552', { arrivalAirport: 'FCO', bestKnownDeparture: at('2027-06-02T18:35:00Z') }) },
  ];
  const load = reads(ok({ ...UNLINKED, candidates: two })), refused = 'You already have a layover between these two flights.';
  const tie = jest.fn().mockResolvedValue({ state: 'refused', status: 409, reason: 'pair_in_use', detail: refused }) as any;
  await show({ load, tie });
  const [first, second] = ['layover-journey-offer-in-out', 'layover-journey-offer-none-later'].map((id) => () => screen.queryByTestId(id));
  await fireEvent.press(within(first()!).getByText('Attach'));
  await waitFor(() => within(first()!).getByText(refused));
  expect(screen.getAllByText(refused)).toHaveLength(1);
  load.mockResolvedValue(ok({ ...UNLINKED, candidates: [two[1]] }));
  await fireEvent.press(within(first()!).getByText('Attach'));
  await waitFor(() => expect(first()).toBeNull());
  expect(screen.getByText(refused)).toBeTruthy();
  expect(within(second()!).queryByText(refused)).toBeNull();
});

it('while the warning stands at the top of the page it does not offer the flight\'s times a second time', async () => {
  await show({ warned: true, load: reads(ok({ agreement: { ...synced, inSync: false, departure: { flight: '2027-06-02T14:50:00Z', layover: LEAVES } } })) });
  expect(screen.getByText('The flight and this layover have different times')).toBeTruthy();
  expect(screen.queryByText('Use the flight’s times')).toBeNull();
});

it('without an answer it does not claim success, and the dashboard looks quietly at what is stored', async () => {
  const onChanged = jest.fn(), onUnsure = jest.fn();
  await show({ load: reads(ok({ ...UNLINKED, candidates: [{ tripId: 't1', tripTitle: null, arrivalSegment: ba286, departureSegment: ba1442 }] })), onChanged, onUnsure, tie: jest.fn().mockResolvedValue({ state: 'unavailable', detail: 'offline' }) as any });
  await fireEvent.press(screen.getByText('Attach'));
  await waitFor(() => screen.getByText(/We could not confirm this change/));
  expect([onChanged, onUnsure].map((f) => f.mock.calls.length)).toEqual([0, 1]);
});

it.each([
  ['the feature is off', { state: 'off' }],
  ['the server does not know the question yet', { state: 'unavailable', detail: 'HTTP 404', status: 404 }],
  ['it is somebody else\'s layover', { state: 'unavailable', detail: 'Session not found', status: 404, reason: 'session_not_found' }],
])('draws nothing when %s', async (_, answer) => {
  await show({ load: reads(answer) });
  expect(screen.toJSON()).toBeNull();
});

it('a read that failed says so, keeps the way back, and can be made again', async () => {
  const load = reads({ state: 'unavailable', detail: 'HTTP 503', status: 503 }, ok());
  await show({ load });
  expect(screen.getByText("We couldn't check this layover's trip just now.")).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Back to trip' }));
  expect(mockDismissTo).toHaveBeenCalledWith('/trip/t1');
  await fireEvent.press(screen.getByRole('button', { name: "Check this layover's trip again" }));
  await waitFor(() => screen.getByText('Part of your trip: Rome in June'));
});

it('reads again with the dashboard; when that fails the last answer stays, with a word', async () => {
  const load = reads(ok(), { state: 'unavailable', detail: 'offline' });
  const view = await show({ load, refreshKey: 1 });
  await view.rerender(card({ load, refreshKey: 2 }));
  await waitFor(() => screen.getByTestId('layover-journey-unavailable'));
  expect(load).toHaveBeenCalledTimes(2);
  expect(screen.getByText('Part of your trip: Rome in June')).toBeTruthy();
});

it('a late answer for the layover before is not drawn', async () => {
  let late!: (v: unknown) => void;
  const load = jest.fn((id: string) => new Promise((r) => { if (id === 's1') late = r; })) as any;
  const view = await show({ load });
  await view.rerender(card({ load, sessionId: 's2' }));
  await act(async () => { late(ok()); });
  expect(load.mock.calls).toEqual([['s1'], ['s2']]);
  expect(screen.toJSON()).toBeNull();
});

it('of two reads of the same layover the one that was asked last counts, whichever answers last', async () => {
  let first!: (v: unknown) => void;
  const load = jest.fn().mockReturnValueOnce(new Promise((r) => { first = r; })).mockResolvedValue(ok({ trip: { id: 't1', title: 'New title' } })) as any;
  const view = await show({ load, refreshKey: 1 });
  await view.rerender(card({ load, refreshKey: 2 }));
  await waitFor(() => screen.getByText('Part of your trip: New title'));
  await act(async () => { first(ok()); });
  expect(screen.getByText('Part of your trip: New title')).toBeTruthy();
});

it('a read that was on its way before a change does not undo it', async () => {
  let before!: (v: unknown) => void;
  const candidates = [{ tripId: 't1', tripTitle: null, arrivalSegment: ba286, departureSegment: ba1442 }];
  const load = jest.fn().mockResolvedValueOnce(ok({ ...UNLINKED, candidates })).mockReturnValueOnce(new Promise((r) => { before = r; })) as any;
  const tie = jest.fn().mockResolvedValue(done()) as any;
  const view = await show({ load, tie, refreshKey: 1 });
  await view.rerender(card({ load, tie, refreshKey: 2 }));
  await fireEvent.press(screen.getByText('Attach'));
  await act(async () => { before(ok({ ...UNLINKED, candidates })); });
  expect(screen.getByText('BA286 from SFO → this layover → BA1442 to FCO')).toBeTruthy();
  expect(screen.queryByText('Attach')).toBeNull();
});

it('nothing of the layover before is shown while the next one is being read', async () => {
  const load = jest.fn((id: string) => (id === 's1' ? Promise.resolve(ok()) : new Promise(() => {}))) as any;
  const view = await show({ load });
  expect(screen.getByText('Part of your trip: Rome in June')).toBeTruthy();
  await view.rerender(card({ load, sessionId: 's2' }));
  expect(screen.toJSON()).toBeNull();
});
