/**
 * The leg of a connection, and of a flight that is in none, on the card itself: what is said, what can be chosen, and what
 * is sent.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { TripLayoverConnectionsCard } from '../TripLayoverConnectionsCard.tsx';

jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn() } }));
const mockSend = jest.fn();
jest.mock('../../shared/tripApi.ts', () => ({ ...jest.requireActual('../../shared/tripApi.ts'), sendTripWrite: (...a: unknown[]) => mockSend(...a) }));
const mockFlights = jest.fn();
jest.mock('../tripLayoverConnections.ts', () => ({ ...jest.requireActual('../tripLayoverConnections.ts'), fetchTripFlights: (...a: unknown[]) => mockFlights(...a), airportZone: async () => null }));

const flight = (id: string, designator: string) => ({
  id, designator, departureAirport: 'SFO', arrivalAirport: 'LHR', scheduledDepartureAt: null, scheduledArrivalAt: null, departureTerminal: null, arrivalTerminal: null,
  departureGate: null, arrivalGate: null, status: 'unknown', bestKnownDeparture: { at: null, basis: 'unknown' }, bestKnownArrival: { at: null, basis: 'unknown' },
});
const leg = (id: string, from: string, to: string) => ({ id, legType: 'flight', fromStageId: `st-${from}`, toStageId: `st-${to}`, fromLabel: from, toLabel: to, startsAt: null, endsAt: null });
const [home, on] = [leg('l1', 'San Francisco', 'London'), leg('l2', 'London', 'Rome')];
const place = (status: string, arrivalLeg: unknown = null, departureLeg: unknown = null) => ({ status, arrivalLeg, departureLeg, stageId: null });
const connection = (placement?: unknown) => ({
  key: 'in:out', status: 'detected', unknowns: [], airport: 'LHR', arrivalSegment: flight('in', 'BA286'), departureSegment: flight('out', 'BA1442'),
  scheduledGapMinutes: 360, gapMinutes: 360, connectionType: 'single_booking', terminalChange: false,
  missedConnection: { risk: 'on_track', slackMinutes: 195, processMinutes: 165, reasons: [] }, session: null, ...(placement ? { placement } : {}),
});
const body = (placement: unknown, legs: unknown) => ({ state: 'ok' as const, data: { connections: [connection(placement)], degraded: false, degradedReasons: [], legs } as any });
const done = { state: 'done', status: 200, data: { ok: true, segment: {} } };
const sent = () => mockSend.mock.calls.map(([method, path, b]) => [method, path.replace('/api/trips/t1/flight-segments/', ''), b]);
const keys = () => mockSend.mock.calls.map((c) => c[3].idempotencyKey);

beforeEach(() => { mockSend.mockReset().mockResolvedValue(done); });

const LEGS = [home, on];
async function openChoices(load: jest.Mock, verb = 'Choose') {
  await render(<TripLayoverConnectionsCard tripId="t1" load={load} />);
  await fireEvent.press(await screen.findByRole('button', { name: `${verb} the leg for the layover at LHR` }));
}

it('says where the connection sits, and marks the choice that holds', async () => {
  await openChoices(jest.fn().mockResolvedValue(body(place('between_legs', home, on), LEGS)), 'Change'); // as the button is drawn
  expect(screen.getByText('Between two legs: San Francisco → London and London → Rome.')).toBeTruthy();
  expect(screen.getAllByRole('radio').map((r) => [r.props.accessibilityLabel, r.props.accessibilityState.checked])).toEqual([
    ['Not part of a leg', false], ['San Francisco → London', false], ['London → Rome', false], ['Between San Francisco → London and London → Rome', true],
  ]);
});

it('one leg is written to both flights, and what is shown afterwards is what the server says', async () => {
  const load = jest.fn().mockResolvedValueOnce(body(place('no_leg'), LEGS)).mockResolvedValue(body(place('within_leg', on, on), LEGS));
  await openChoices(load);
  await fireEvent.press(screen.getByRole('radio', { name: 'London → Rome' }));
  expect(sent()).toEqual([['PUT', 'in/leg', { legId: 'l2' }], ['PUT', 'out/leg', { legId: 'l2' }]]);
  await waitFor(() => screen.getByText('Part of this leg: London → Rome.'));
  expect(screen.getByText('Saved for both flights.')).toBeTruthy();
  expect(screen.queryAllByRole('radio')).toEqual([]);
  expect(load).toHaveBeenCalledTimes(2);
});

it('two legs that meet put one flight in each, and "Not part of a leg" takes both out', async () => {
  const load = jest.fn().mockResolvedValue(body(place('within_leg', home, home), LEGS));
  await openChoices(load, 'Change');
  await fireEvent.press(screen.getByRole('radio', { name: 'Between San Francisco → London and London → Rome' }));
  await waitFor(() => expect(sent()).toEqual([['PUT', 'in/leg', { legId: 'l1' }], ['PUT', 'out/leg', { legId: 'l2' }]]));
  mockSend.mockClear();
  await fireEvent.press(screen.getByTestId('trip-layover-leg-choose-in:out'));
  await fireEvent.press(screen.getByRole('radio', { name: 'Not part of a leg' }));
  await waitFor(() => expect(sent()).toEqual([['PUT', 'in/leg', { legId: null }], ['PUT', 'out/leg', { legId: null }]]));
});

describe('a flight that is in no connection', () => {
  // The two flights of the connection are in the list as well. Somebody else entered all three.
  const flights = (legId: string | null) => ({ state: 'ok', data: { segments: [flight('in', 'BA286'), flight('out', 'BA1442'), { ...flight('solo', 'U2123'), legId }].map((f) => ({ ...f, createdBy: 'somebody-else' })) } });
  const legButtons = () => screen.getAllByRole('button').map((b) => b.props.accessibilityLabel).filter((l) => / the leg for /.test(l ?? ''));
  async function openList(load: jest.Mock) {
    await render(<TripLayoverConnectionsCard tripId="t1" currentUserId="me" load={load} />);
    await fireEvent.press(await screen.findByText('Flights on this trip'));
    await screen.findByTestId('trip-flight-solo');
  }
  beforeEach(() => { mockFlights.mockReset().mockResolvedValue(flights(null)); });

  it('gets its leg in the list, from anybody on the trip, and then stands there as the server has it', async () => {
    const load = jest.fn().mockResolvedValue(body(place('no_leg'), LEGS));
    mockFlights.mockReset().mockResolvedValueOnce(flights(null)).mockResolvedValue(flights('l2'));
    await openList(load);
    expect(legButtons()).toEqual(['Choose the leg for the layover at LHR', 'Choose the leg for U2123']); // each leg in one place only
    expect(screen.queryByText('Change times')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Choose the leg for U2123' }));
    expect(screen.getAllByRole('radio').map((r) => r.props.accessibilityLabel)).toEqual(['Not part of a leg', 'San Francisco → London', 'London → Rome']);
    await fireEvent.press(screen.getByRole('radio', { name: 'London → Rome' }));
    await screen.findByText('Part of this leg: London → Rome.');
    expect(screen.getByText('Saved.')).toBeTruthy();
    expect(sent()).toEqual([['PUT', 'solo/leg', { legId: 'l2' }]]);
    expect([mockFlights.mock.calls.length, load.mock.calls.length]).toEqual([2, 2]);

    mockSend.mockClear();
    await fireEvent.press(screen.getByRole('button', { name: 'Change the leg for U2123' }));
    expect(screen.getByRole('radio', { name: 'London → Rome' }).props.accessibilityState.checked).toBe(true);
    await fireEvent.press(screen.getByRole('radio', { name: 'Not part of a leg' }));
    await waitFor(() => expect(sent()).toEqual([['PUT', 'solo/leg', { legId: null }]]));
  });

  it.each([['the trip has no legs', []], ['its legs could not be read', null]])('is offered none when %s', async (_, legs) => {
    await openList(jest.fn().mockResolvedValue(body(place(legs ? 'no_leg' : 'unknown'), legs)));
    expect(legButtons()).toEqual([]);
    expect(screen.queryByTestId('trip-layover-leg-solo')).toBeNull();
  });
});

it('two quick taps are one choice', async () => {
  let answer!: (v: unknown) => void;
  mockSend.mockReturnValueOnce(new Promise((r) => { answer = r; }));
  await openChoices(jest.fn().mockResolvedValue(body(place('no_leg'), LEGS)));
  const [first, second] = [screen.getByRole('radio', { name: 'San Francisco → London' }), screen.getByRole('radio', { name: 'London → Rome' })];
  await act(async () => { first.props.onClick(); first.props.onClick(); second.props.onClick(); });
  expect(mockSend).toHaveBeenCalledTimes(1);
  await act(async () => { answer(done); });
  expect(sent()).toEqual([['PUT', 'in/leg', { legId: 'l1' }], ['PUT', 'out/leg', { legId: 'l1' }]]);
});

it('after a lost answer for the second flight the same leg is sent again, also when it looks as if both were in it', async () => {
  // Both were in the first leg, and are to go into the second. Then the page cannot be read again.
  const load = jest.fn().mockResolvedValueOnce(body(place('within_leg', home, home), LEGS)).mockResolvedValue({ state: 'unavailable', detail: 'offline' });
  await openChoices(load, 'Change');
  mockSend.mockResolvedValueOnce(done).mockResolvedValueOnce({ state: 'unavailable', detail: 'offline' });
  await fireEvent.press(screen.getByRole('radio', { name: 'London → Rome' }));
  await screen.findByText(/^Only BA286 was saved\./);
  await fireEvent.press(screen.getByRole('radio', { name: 'San Francisco → London' })); // back to where the page still shows it
  await screen.findByText('Saved for both flights.');
  expect(sent().slice(2)).toEqual([['PUT', 'in/leg', { legId: 'l1' }], ['PUT', 'out/leg', { legId: 'l1' }]]);
});

it('and when the page was read again and shows it as chosen, it is still sent, as a new request', async () => {
  const load = jest.fn().mockResolvedValueOnce(body(place('no_leg'), LEGS)).mockResolvedValue(body(place('within_leg', on, on), LEGS));
  await openChoices(load);
  mockSend.mockResolvedValueOnce(done).mockResolvedValueOnce({ state: 'unavailable', detail: 'offline' });
  await fireEvent.press(screen.getByRole('radio', { name: 'London → Rome' }));
  await screen.findByText('Part of this leg: London → Rome.');
  await fireEvent.press(screen.getByRole('radio', { name: 'London → Rome' }));
  await screen.findByText('Saved for both flights.');
  const [in1, out1, in2, out2] = keys();
  expect([in2 === in1, out2 === out1]).toEqual([false, false]); // the old key could be answered with what it did then
});

it('says which flight was saved when only one was, and while the page cannot be read again a second try is the same request', async () => {
  const load = jest.fn().mockResolvedValueOnce(body(place('no_leg'), LEGS)).mockResolvedValue({ state: 'unavailable', detail: 'offline' });
  await openChoices(load);
  mockSend.mockResolvedValueOnce(done).mockResolvedValueOnce({ state: 'unavailable', detail: 'offline' });
  await fireEvent.press(screen.getByRole('radio', { name: 'San Francisco → London' }));
  await waitFor(() => screen.getByText('Only BA286 was saved. We could not confirm BA1442. Choose the leg again to save both.'));
  await fireEvent.press(screen.getByRole('radio', { name: 'San Francisco → London' }));
  await waitFor(() => screen.getByText('Saved for both flights.'));
  const [in1, out1, in2, out2] = keys();
  expect([in2, out2]).toEqual([in1, out1]);
  expect(in1).not.toBe(out1);
  await fireEvent.press(screen.getByTestId('trip-layover-leg-choose-in:out'));
  await fireEvent.press(screen.getByRole('radio', { name: 'London → Rome' }));
  await waitFor(() => expect(keys()).toHaveLength(6));
  expect(keys()[4]).not.toBe(in1);
});

it('a refusal is said in the server\'s words, and nothing is read again', async () => {
  const load = jest.fn().mockResolvedValue(body(place('no_leg'), LEGS));
  mockSend.mockResolvedValue({ state: 'refused', status: 404, reason: 'not_found', detail: 'No such leg on this trip' });
  await openChoices(load);
  await fireEvent.press(screen.getByRole('radio', { name: 'London → Rome' }));
  await waitFor(() => screen.getByText('No such leg on this trip'));
  expect(mockSend).toHaveBeenCalledTimes(1);
  expect(load).toHaveBeenCalledTimes(1);
});

it('a trip without legs says once where to add one, and offers no choice', async () => {
  const two = body(place('no_leg'), []);
  two.data.connections.push({ ...connection(place('no_leg')), key: 'out:next' });
  await render(<TripLayoverConnectionsCard tripId="t1" load={jest.fn().mockResolvedValue(two)} />);
  expect((await screen.findAllByText(/This trip has no legs yet/)).length).toBe(1);
  expect(screen.queryByText('Choose a leg')).toBeNull();
  expect(screen.queryByText('Not part of a leg yet.')).toBeNull();
});

it('legs that could not be read are said to be that, and never offered as "no leg"', async () => {
  await render(<TripLayoverConnectionsCard tripId="t1" load={jest.fn().mockResolvedValue(body(place('unknown'), null))} />);
  await screen.findByText("We couldn't read this trip's legs just now.");
  expect(screen.getByText('We could not check which leg this belongs to.')).toBeTruthy();
  expect(screen.queryByText(/no legs yet/)).toBeNull();
  expect(screen.queryByTestId('trip-layover-leg-choose-in:out')).toBeNull();
});

it('an older server: no leg, no list of flights, nothing said about either', async () => {
  await render(<TripLayoverConnectionsCard tripId="t1" load={jest.fn().mockResolvedValue(body(undefined, undefined))} />);
  await screen.findByText('LHR · 6h 00m');
  expect(screen.queryByText(/\bleg/i)).toBeNull();
  expect(screen.queryByText('Flights on this trip')).toBeNull();
  expect(screen.getByTestId('trip-layover-start-in:out')).toBeTruthy();
  expect(screen.getByTestId('trip-flight-add')).toBeTruthy();
});
