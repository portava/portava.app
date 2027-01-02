/**
 * census-layover L267 (+ L11's flight entry): the Trips card shows the trip's
 * layovers — detected from its flights by the server — with their risk and the
 * traveller's layover status, and passes the two flights into session creation.
 */
import React from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { TripLayoverConnectionsCard } from '../TripLayoverConnectionsCard.tsx';
import * as page from './pageFocus.ts';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), router: { push: jest.fn() },
  useFocusEffect: (effect: () => void) => jest.requireActual('./pageFocus.ts').useFocusEffect(effect),
}));
const mockFlights = jest.fn();
jest.mock('../tripLayoverConnections.ts', () => ({ ...jest.requireActual('../tripLayoverConnections.ts'), fetchTripFlights: (...a: unknown[]) => mockFlights(...a), airportZone: async () => null }));

const flight = (id: string, designator: string, over: Record<string, unknown> = {}) => ({
  id, designator, departureAirport: 'SFO', arrivalAirport: 'LHR', scheduledDepartureAt: null, scheduledArrivalAt: null,
  departureTerminal: null, arrivalTerminal: '5', departureGate: null, arrivalGate: null, status: 'unknown',
  bestKnownDeparture: { at: null, basis: 'unknown' }, bestKnownArrival: { at: null, basis: 'unknown' }, ...over,
});
const connection = (over: Record<string, unknown> = {}) => ({
  key: 'in:out', status: 'detected', unknowns: [], airport: 'LHR',
  arrivalSegment: flight('in', 'BA286'), departureSegment: flight('out', 'BA1442', { departureTerminal: '3' }),
  scheduledGapMinutes: 360, gapMinutes: 360, connectionType: 'single_booking', terminalChange: true,
  missedConnection: { risk: 'on_track', slackMinutes: 195, processMinutes: 165, reasons: [] },
  session: null, ...over,
});
const ok = (connections: unknown[]) => ({ state: 'ok' as const, data: { connections, degraded: false, degradedReasons: [] } as any });

it('with either flag off the card draws nothing', async () => {
  const load = jest.fn().mockResolvedValue({ state: 'off' });
  await render(<TripLayoverConnectionsCard tripId="t1" load={load} />);
  await waitFor(() => expect(load).toHaveBeenCalled());
  expect(screen.queryByTestId('trip-layovers-card')).toBeNull();
  expect(screen.queryByTestId('trip-layovers-unavailable')).toBeNull();
});

it('a detected connection shows the airport, the gap, the flights, the booking, the terminal change and the risk; Start hands both flights over and opens the layover', async () => {
  const load = jest.fn().mockResolvedValueOnce(ok([connection()])).mockResolvedValue(ok([connection({ session: { sessionId: 's1', status: 'active', state: 'DETECTED' } })]));
  const start = jest.fn().mockResolvedValue({ state: 'done', status: 201, data: { session: { id: 's1' }, existed: false } });
  const open = jest.fn();
  await render(<TripLayoverConnectionsCard tripId="t1" load={load} start={start} open={open} />);
  await waitFor(() => screen.getByText('6h 00m'));
  // As on a boarding pass: the airport and the time in it, the flight it comes after on the left and the next one on the right.
  for (const said of ['LHR', 'BA286', 'from SFO', 'BA1442', 'One booking']) expect(screen.getByText(said)).toBeTruthy();
  expect(screen.getByTestId('trip-layover-terminal-in:out').props.accessibilityLabel).toBe('Terminal change: 5 to 3');
  expect(screen.getByText('Connection on track')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('trip-layover-start-in:out'));
  await waitFor(() => expect(start).toHaveBeenCalledWith('t1', expect.objectContaining({ arrivalSegment: expect.objectContaining({ id: 'in' }), departureSegment: expect.objectContaining({ id: 'out' }) })));
  await waitFor(() => expect(open).toHaveBeenCalledWith('s1'));
  await waitFor(() => screen.getByText('Layover: Detected'));
});

it('a connection with my layover shows its §4.1 state in words, and Open', async () => {
  const load = jest.fn().mockResolvedValue(ok([connection({ session: { sessionId: 's9', status: 'active', state: 'DISRUPTED' }, missedConnection: { risk: 'missed', slackMinutes: null, processMinutes: 165, reasons: ['inbound_lands_after_onward_cutoff'] } })]));
  const open = jest.fn();
  await render(<TripLayoverConnectionsCard tripId="t1" load={load} open={open} />);
  await waitFor(() => screen.getByText('Layover: Flight changed, rechecking'));
  expect(screen.getByText('On the latest times, this connection is missed')).toBeTruthy();
  expect(screen.queryByTestId('trip-layover-start-in:out')).toBeNull();
  await fireEvent.press(screen.getByTestId('trip-layover-open-in:out'));
  expect(open).toHaveBeenCalledWith('s9');
});

it('two quick taps on Open open the layover once, and it opens again after coming back', async () => {
  const open = jest.fn();
  await render(<TripLayoverConnectionsCard tripId="t1" load={jest.fn().mockResolvedValue(ok([connection({ session: { sessionId: 's9', status: 'active', state: 'DETECTED' } })]))} open={open} />);
  const button = await screen.findByTestId('trip-layover-open-in:out');
  await act(async () => { fireEvent.press(button); fireEvent.press(button); });
  expect(open.mock.calls).toEqual([['s9']]);
  await act(async () => { page.leave(); });
  await act(async () => { page.comeBack(); });
  await fireEvent.press(screen.getByTestId('trip-layover-open-in:out'));
  expect(open).toHaveBeenCalledTimes(2);
});

it('a tight connection says how many minutes short, not just "tight"', async () => {
  const load = jest.fn().mockResolvedValue(ok([connection({ missedConnection: { risk: 'at_risk', slackMinutes: -15, processMinutes: 165, reasons: ['shorter_than_process_buffer'] } })]));
  await render(<TripLayoverConnectionsCard tripId="t1" load={load} />);
  await waitFor(() => screen.getByText("Tight connection 15 min short of this airport's transfer buffer"));
});

it('an undetermined connection names the missing time and offers no Start', async () => {
  const load = jest.fn().mockResolvedValue(ok([connection({ status: 'undetermined', gapMinutes: null, unknowns: ['onward_departure_unknown'] })]));
  await render(<TripLayoverConnectionsCard tripId="t1" load={load} />);
  await waitFor(() => screen.getByText('Gap unknown'));
  expect(screen.getByText('LHR')).toBeTruthy();
  expect(screen.getByText('Not enough to go on: when the next flight leaves.')).toBeTruthy();
  expect(screen.queryByTestId('trip-layover-start-in:out')).toBeNull();
});

it('a refused start is shown by name and nothing is opened', async () => {
  const load = jest.fn().mockResolvedValue(ok([connection()]));
  const start = jest.fn().mockResolvedValue({ state: 'refused', status: 400, reason: 'already_departed', detail: 'The onward flight of this connection has already left.' });
  const open = jest.fn();
  await render(<TripLayoverConnectionsCard tripId="t1" load={load} start={start} open={open} />);
  await waitFor(() => screen.getByTestId('trip-layover-start-in:out'));
  await fireEvent.press(screen.getByTestId('trip-layover-start-in:out'));
  await waitFor(() => screen.getByText('The onward flight of this connection has already left.'));
  expect(open).not.toHaveBeenCalled();
});

it('a failed read says so, with a retry; it is never drawn as "no layovers"', async () => {
  const load = jest.fn().mockResolvedValueOnce({ state: 'unavailable', detail: 'HTTP 503' }).mockResolvedValue(ok([]));
  await render(<TripLayoverConnectionsCard tripId="t1" load={load} />);
  await waitFor(() => screen.getByTestId('trip-layovers-unavailable'));
  expect(screen.queryByTestId('trip-layovers-none')).toBeNull();
  await fireEvent.press(screen.getByTestId('trip-layovers-retry'));
  await waitFor(() => screen.getByTestId('trip-layovers-none'));
});

it('Add a flight: a bad entry is caught before sending; a good one is sent once per intent, and a retry reuses the key', async () => {
  const load = jest.fn().mockResolvedValue(ok([]));
  const addFlight = jest.fn()
    .mockResolvedValueOnce({ state: 'unavailable', detail: 'network error' })
    .mockResolvedValueOnce({ state: 'done', status: 201, data: { segment: { id: 'x' } } });
  await render(<TripLayoverConnectionsCard tripId="t1" load={load} addFlight={addFlight} />);
  await waitFor(() => screen.getByTestId('trip-flight-add'));
  await fireEvent.press(screen.getByTestId('trip-flight-add'));
  await fireEvent.changeText(screen.getByTestId('trip-flight-flight'), '286');
  // How to write each thing is read beside its field, so it is still there once somebody types.
  await fireEvent.changeText(screen.getByTestId('trip-flight-departureLocal'), '2027');
  expect(screen.getAllByText('Write it as YYYY-MM-DD HH:MM')).toHaveLength(2);
  for (const hint of ['Airline code and number, for example BA286', '3-letter airport codes, for example LHR']) expect(screen.getByText(hint)).toBeTruthy();
  await fireEvent.changeText(screen.getByTestId('trip-flight-departureLocal'), '');
  await fireEvent.press(screen.getByTestId('trip-flight-save'));
  await waitFor(() => screen.getByTestId('trip-flight-problem'));
  expect(addFlight).not.toHaveBeenCalled();
  await fireEvent.changeText(screen.getByTestId('trip-flight-flight'), 'BA286');
  await fireEvent.changeText(screen.getByTestId('trip-flight-departureAirport'), 'SFO');
  await fireEvent.changeText(screen.getByTestId('trip-flight-arrivalAirport'), 'LHR');
  await fireEvent.changeText(screen.getByTestId('trip-flight-departureLocal'), '2030-06-01 17:00');
  await fireEvent.changeText(screen.getByTestId('trip-flight-arrivalLocal'), '2030-06-02 11:05');
  await fireEvent.press(screen.getByTestId('trip-flight-save'));
  await waitFor(() => screen.getByTestId('trip-flight-not-added'));
  await fireEvent.press(screen.getByTestId('trip-flight-save'));
  await waitFor(() => expect(addFlight).toHaveBeenCalledTimes(2));
  const [first, second] = addFlight.mock.calls;
  expect(first[1]).toEqual(expect.objectContaining({ flight: 'BA286', departureAirport: 'SFO', arrivalAirport: 'LHR', departureLocal: '2030-06-01 17:00' }));
  expect(second[2]).toBe(first[2]);
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
});

// ── the page's read, and what a newer server adds ────────────────────────────

const shared = (read: unknown, stale = false) => ({ read: read as any, stale, refresh: jest.fn(async () => {}), retry: jest.fn(async () => {}) });
const newer = (connections: unknown[], over: Record<string, unknown> = {}) => { const o = ok(connections); return { ...o, data: { ...o.data, legs: [], running: [], ...over } }; };

it('a flight is typed on the clocks of its own airports: a day or an hour that is not there, or there twice, is said and not sent', async () => {
  const addFlight = jest.fn().mockResolvedValue({ state: 'done', status: 201, data: {} });
  const zoneOf = jest.fn(async (iata: string) => { if (iata === 'JFK') return 'America/New_York'; if (iata === 'LHR') return 'Europe/London'; throw new Error('offline'); });
  await render(<TripLayoverConnectionsCard tripId="t1" load={jest.fn().mockResolvedValue(ok([]))} addFlight={addFlight} zoneOf={zoneOf} />);
  await fireEvent.press(await screen.findByTestId('trip-flight-add'));
  const type = async (entry: Record<string, string>) => {
    for (const [k, v] of Object.entries(entry)) await fireEvent.changeText(screen.getByTestId(`trip-flight-${k}`), v);
    await fireEvent.press(screen.getByTestId('trip-flight-save'));
    return screen.queryByTestId('trip-flight-problem')?.props.children;
  };
  const good = { flight: 'BA117', departureAirport: 'lhr', arrivalAirport: 'JFK', departureLocal: '2027-06-01 08:25', arrivalLocal: '2027-06-01 11:20' };
  expect(await type({ ...good, departureLocal: '2027-10-31 01:30' })).toMatch(/^2027-10-31 01:30 comes twice at LHR/);
  expect(await type({ ...good, departureLocal: '2027-06-31 08:25' })).toBe('2027-06-31 is not a real date. Check the day and the month.');
  expect(await type({ ...good, arrivalLocal: '2027-03-14 02:30' })).toMatch(/^2027-03-14 02:30 does not exist at JFK/);
  expect(addFlight).not.toHaveBeenCalled();
  // An airport nobody can look up now is for the server to judge.
  expect(await type({ ...good, departureAirport: 'XXX', departureLocal: '2027-10-31 01:30', arrivalLocal: '2027-10-31 05:30' })).toBeUndefined();
  expect(addFlight).toHaveBeenCalledTimes(1);
});

it('two quick taps on "Add flight" send it once, also while its airports are looked up', async () => {
  let known!: (z: string) => void;
  const zone = new Promise<string>((r) => { known = r; });
  const addFlight = jest.fn().mockResolvedValue({ state: 'done', status: 201, data: {} });
  await render(<TripLayoverConnectionsCard tripId="t1" load={jest.fn().mockResolvedValue(ok([]))} addFlight={addFlight} zoneOf={() => zone} />);
  await fireEvent.press(await screen.findByTestId('trip-flight-add'));
  for (const [k, v] of Object.entries({ flight: 'BA117', departureAirport: 'LHR', arrivalAirport: 'JFK', departureLocal: '2027-06-01 08:25', arrivalLocal: '2027-06-01 11:20' })) await fireEvent.changeText(screen.getByTestId(`trip-flight-${k}`), v);
  const save = screen.getByTestId('trip-flight-save');
  await act(async () => { save.props.onClick(); save.props.onClick(); });
  expect(addFlight).not.toHaveBeenCalled();
  await act(async () => { known('Europe/London'); });
  expect(addFlight).toHaveBeenCalledTimes(1);
});

it('a next flight that leaves before the landing is said in words, never as a time with a minus', async () => {
  const load = jest.fn().mockResolvedValue(ok([connection({ gapMinutes: -20, missedConnection: { risk: 'missed', slackMinutes: null, processMinutes: 165, reasons: ['inbound_lands_after_onward_cutoff'] } })]));
  await render(<TripLayoverConnectionsCard tripId="t1" load={load} />);
  await screen.findByText('Next flight leaves 20 min before you land');
  expect(screen.getByText('On the latest times, this connection is missed')).toBeTruthy();
  expect(screen.queryByText(/0h 20m/)).toBeNull();
});

it('a flight that was diverted leaves no time in the airport to show', async () => {
  const load = jest.fn().mockResolvedValue(ok([connection({ missedConnection: { risk: 'missed', slackMinutes: null, processMinutes: null, reasons: ['inbound_diverted'] } })]));
  await render(<TripLayoverConnectionsCard tripId="t1" load={load} />);
  await screen.findByText('Diverted');
  expect(screen.getByText('Your inbound flight is diverted, so this connection is missed')).toBeTruthy();
  expect(screen.queryByText('6h 00m')).toBeNull();
});

it('says which flight is cancelled or diverted also while a time is missing', async () => {
  for (const [reason, large, line] of [
    ['onward_cancelled', 'Cancelled', 'Your onward flight is cancelled'],
    ['inbound_cancelled', 'Cancelled', 'Your inbound flight is cancelled'],
    ['inbound_diverted', 'Diverted', 'Your inbound flight is diverted, so this connection is missed'],
  ] as const) {
    const load = jest.fn().mockResolvedValue(ok([connection({ status: 'undetermined', gapMinutes: null, unknowns: ['onward_departure_unknown'], missedConnection: { risk: 'missed', slackMinutes: null, processMinutes: null, reasons: [reason] } })]));
    const view = await render(<TripLayoverConnectionsCard tripId="t1" load={load} />);
    await screen.findByText(large);
    expect(screen.getByText(line)).toBeTruthy();
    expect(screen.getByText('Not enough to go on: when the next flight leaves.')).toBeTruthy();
    expect(screen.queryByTestId('trip-layover-start-in:out')).toBeNull();
    await view.unmount();
  }
});

it('a layover cannot be started for a next flight that is cancelled', async () => {
  const load = jest.fn().mockResolvedValue(ok([connection({ departureSegment: flight('out', 'BA1442', { status: 'cancelled' }), missedConnection: { risk: 'missed', slackMinutes: null, processMinutes: null, reasons: ['onward_cancelled'] } })]));
  await render(<TripLayoverConnectionsCard tripId="t1" load={load} />);
  await screen.findByText('Your onward flight is cancelled');
  expect(screen.queryByText('Start this layover')).toBeNull();
  expect(screen.getByText('Cancelled')).toBeTruthy();
  expect(screen.queryByText('6h 00m')).toBeNull(); // no time to look forward to
});

it('with the page\'s read it asks nothing itself, and asks the page to read again after a start', async () => {
  const load = jest.fn(), layovers = shared(ok([connection()]));
  const start = jest.fn().mockResolvedValue({ state: 'done', status: 201, data: { session: { id: 's1' }, existed: false } });
  await render(<TripLayoverConnectionsCard tripId="t1" layovers={layovers} load={load} start={start} open={jest.fn()} />);
  await fireEvent.press(screen.getByTestId('trip-layover-start-in:out'));
  await waitFor(() => expect(layovers.refresh).toHaveBeenCalledTimes(1));
  expect(load).not.toHaveBeenCalled();
});

it('when the page could not read again, the last answer stays with a word that it is not fresh, and can be asked for again', async () => {
  const layovers = shared(ok([connection()]), true);
  const view = await render(<TripLayoverConnectionsCard tripId="t1" layovers={layovers} />);
  expect(screen.getByText(/We couldn't check your layovers again/)).toBeTruthy();
  expect(screen.getByText('6h 00m')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Check your layovers again' }));
  expect(layovers.refresh).toHaveBeenCalledTimes(1);
  await view.rerender(<TripLayoverConnectionsCard tripId="t1" layovers={shared(ok([connection()]))} />);
  expect(screen.queryByTestId('trip-layovers-stale')).toBeNull();
});

it('only an airport that could not be read is said to be one', async () => {
  const view = await render(<TripLayoverConnectionsCard tripId="t1" layovers={shared(newer([connection()], { degraded: true, degradedReasons: ['leg_labels_unreadable'] }))} />);
  expect(screen.queryByTestId('trip-layovers-degraded')).toBeNull();
  await view.rerender(<TripLayoverConnectionsCard tripId="t1" layovers={shared(newer([connection()], { degraded: true, degradedReasons: ['airport_profiles_unreadable'] }))} />);
  expect(screen.getByTestId('trip-layovers-degraded')).toBeTruthy();
});

it('the list of flights is there without a connection too, and an open one has the flight that was just added', async () => {
  mockFlights.mockResolvedValueOnce({ state: 'ok', data: { segments: [] } }).mockResolvedValue({ state: 'ok', data: { segments: [{ ...flight('in', 'BA286'), createdBy: 'me' }] } });
  const layovers = shared(newer([]));
  const addFlight = jest.fn().mockResolvedValue({ state: 'done', status: 201, data: { segment: { id: 'in' } } });
  await render(<TripLayoverConnectionsCard tripId="t1" currentUserId="me" layovers={layovers} addFlight={addFlight} />);
  expect(screen.getByTestId('trip-layovers-none')).toBeTruthy();
  expect(screen.queryByTestId('trip-layovers-no-legs')).toBeNull(); // nothing to put in a leg yet
  await fireEvent.press(screen.getByTestId('trip-flights-toggle'));
  await waitFor(() => screen.getByTestId('trip-flights-none'));
  await fireEvent.press(screen.getByTestId('trip-flight-add'));
  for (const [field, typed] of [['flight', 'BA286'], ['departureAirport', 'SFO'], ['arrivalAirport', 'LHR'], ['departureLocal', '2030-06-01 17:00'], ['arrivalLocal', '2030-06-02 11:05']]) {
    await fireEvent.changeText(screen.getByTestId(`trip-flight-${field}`), typed);
  }
  await fireEvent.press(screen.getByTestId('trip-flight-save'));
  await waitFor(() => screen.getByRole('button', { name: 'Remove BA286 from this trip' })); // the viewer added it
  expect(mockFlights).toHaveBeenCalledTimes(2);
});

it('the flight form can be closed without adding a flight, and keeps what was typed', async () => {
  const addFlight = jest.fn();
  await render(<TripLayoverConnectionsCard tripId="t1" load={jest.fn().mockResolvedValue(ok([]))} addFlight={addFlight} />);
  await fireEvent.press(await screen.findByTestId('trip-flight-add'));
  await fireEvent.changeText(screen.getByTestId('trip-flight-flight'), 'BA117');
  await fireEvent.press(screen.getByLabelText('Close the flight form'));
  expect(screen.queryByTestId('trip-flight-entry')).toBeNull();
  await fireEvent.press(screen.getByTestId('trip-flight-add'));
  expect(screen.getByTestId('trip-flight-flight').props.value).toBe('BA117');
  expect(addFlight).not.toHaveBeenCalled();
});
