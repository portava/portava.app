/**
 * The trip's flights: who may change or remove one, what is asked first, what is sent, and what is said afterwards.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { TripFlightsList } from '../TripFlightsList.tsx';

const flight = (id: string, designator: string | null, over: Record<string, unknown> = {}) => ({
  id, designator, createdBy: 'me', departureAirport: 'SFO', arrivalAirport: 'LHR', scheduledDepartureAt: '2027-06-02T00:00:00Z', scheduledArrivalAt: '2027-06-02T10:05:00Z',
  departureTerminal: null, arrivalTerminal: null, departureGate: null, arrivalGate: null, status: 'unknown',
  bestKnownDeparture: { at: '2027-06-02T00:00:00Z', basis: 'scheduled' }, bestKnownArrival: { at: '2027-06-02T10:05:00Z', basis: 'scheduled' }, ...over,
});
const ok = (...segments: unknown[]) => ({ state: 'ok' as const, data: { segments } as any });
const done = (data: unknown = {}) => ({ state: 'done', status: 200, data });
const ZONES: Record<string, string> = { SFO: 'America/Los_Angeles', LHR: 'Europe/London' };
const zoneOf = jest.fn(async (a: string): Promise<string | null> => ZONES[a] ?? null);

type Props = React.ComponentProps<typeof TripFlightsList>;
async function opened(over: Partial<Props>) {
  const view = await render(<TripFlightsList tripId="t1" currentUserId="me" zoneOf={zoneOf} {...over} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Flights on this trip' }));
  return view;
}

let ask: jest.SpyInstance;
beforeEach(() => { zoneOf.mockClear(); ask = jest.spyOn(Alert, 'alert').mockImplementation(() => {}); });
afterEach(() => { ask.mockRestore(); });
const button = (n: string) => ask.mock.calls[ask.mock.calls.length - 1][2].find((b: { text: string }) => b.text === n);

/** The times of a flight as they are read out: "Planned", then each end with its time. */
const times = (testID: string): string[] => {
  const all = (n: any): string => (typeof n === 'string' ? n : n.children.map(all).join(''));
  const texts = (n: any): string[] => (typeof n === 'string' ? [] : n.type === 'Text' ? [all(n).replace(/\s+/g, ' ')] : n.children.flatMap(texts));
  return texts(screen.getByTestId(testID));
};

it('reads nothing until it is opened, then shows each flight in the time of its own airports', async () => {
  const load = jest.fn().mockResolvedValue(ok(flight('a', 'BA286', { bestKnownArrival: { at: '2027-06-02T10:45:00Z', basis: 'estimated' } }), flight('b', null, { arrivalAirport: null, scheduledDepartureAt: null, scheduledArrivalAt: null, status: 'cancelled' })));
  await render(<TripFlightsList tripId="t1" currentUserId="me" zoneOf={zoneOf} load={load} />);
  expect(load).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Flights on this trip' }));
  await waitFor(() => screen.getByTestId('trip-flight-planned-a'));
  expect(times('trip-flight-planned-a')).toEqual(['Planned', 'Leaves', 'Tue 1 Jun 2027, 5:00 PM (SFO time)', 'Lands', 'Wed 2 Jun 2027, 11:05 AM (LHR time)']);
  expect(times('trip-flight-latest-a')).toEqual(['Latest', 'Lands', 'Wed 2 Jun 2027, 11:45 AM (LHR time)']);
  // A flight without a number, to an airport that is not known, that is cancelled: all three are said.
  expect(screen.getByLabelText('From SFO to an airport that is not known')).toBeTruthy();
  for (const said of ['Flight', '?', 'Cancelled']) expect(screen.getByText(said)).toBeTruthy();
  expect(zoneOf.mock.calls.map((c) => c[0]).sort()).toEqual(['LHR', 'SFO']); // each airport once
  await fireEvent.press(screen.getByRole('button', { name: 'Hide flights' }));
  expect(screen.queryByTestId('trip-flight-a')).toBeNull();
});

it('an airport without a known zone is shown in UTC and never typed in for somebody', async () => {
  zoneOf.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(null);
  await opened({ load: jest.fn().mockResolvedValue(ok(flight('a', 'BA286'))) });
  await waitFor(() => screen.getByTestId('trip-flight-planned-a'));
  expect(times('trip-flight-planned-a')).toEqual(['Planned', 'Leaves', 'Wed 2 Jun 2027, 12:00 AM UTC', 'Lands', 'Wed 2 Jun 2027, 10:05 AM UTC']);
  await fireEvent.press(screen.getByTestId('trip-flight-edit-a'));
  expect(screen.getByTestId('trip-flight-a-departureLocal').props.value).toBe('');
});

it('only the person who entered a flight, and the trip\'s owner or co-host, may change it', async () => {
  const load = jest.fn().mockResolvedValue(ok(flight('mine', 'BA286'), flight('theirs', 'AZ123', { createdBy: 'other' }), flight('nobody', 'LH1', { createdBy: null })));
  const offered = () => ['mine', 'theirs', 'nobody'].filter((id) => screen.queryByTestId(`trip-flight-edit-${id}`) && screen.queryByTestId(`trip-flight-remove-${id}`));
  const view = await opened({ load });
  await waitFor(() => screen.getByTestId('trip-flight-theirs'));
  expect(offered()).toEqual(['mine']);
  await view.rerender(<TripFlightsList tripId="t1" currentUserId="me" isHost zoneOf={zoneOf} load={load} />);
  expect(offered()).toEqual(['mine', 'theirs', 'nobody']);
  await view.rerender(<TripFlightsList tripId="t1" currentUserId={null} zoneOf={zoneOf} load={load} />);
  expect(offered()).toEqual([]);
});

it('changing a time sends only that time, says what became of one\'s own layover, and reads both again', async () => {
  const load = jest.fn().mockResolvedValue(ok(flight('a', 'BA286')));
  const change = jest.fn().mockResolvedValue(done({ layovers: { updated: 1, notUpdated: 0 } })), onChanged = jest.fn();
  await opened({ load, change, onChanged });
  await waitFor(() => screen.getByTestId('trip-flight-planned-a'));
  await fireEvent.press(screen.getByRole('button', { name: 'Change the times of BA286' }));
  const [leaves, lands] = [screen.getByLabelText('BA286: Leaves (local time at SFO)'), screen.getByLabelText('BA286: Lands (local time at LHR)')];
  expect([leaves.props.value, lands.props.value]).toEqual(['2027-06-01 17:00', '2027-06-02 11:05']);

  await fireEvent.press(screen.getByTestId('trip-flight-times-save-a'));
  expect(screen.getByText('Nothing is changed yet.')).toBeTruthy();
  await fireEvent.changeText(lands, 'noon');
  await fireEvent.press(screen.getByTestId('trip-flight-times-save-a'));
  expect(screen.getByText(/Enter a time as YYYY-MM-DD HH:MM/)).toBeTruthy();
  expect(change).not.toHaveBeenCalled();

  await fireEvent.changeText(lands, '2027-06-02 11:45');
  await fireEvent.press(screen.getByTestId('trip-flight-times-save-a'));
  await waitFor(() => screen.getByText('Times saved. Your layover now has the new times.'));
  expect(change.mock.calls.map((c) => c.slice(0, 3))).toEqual([['t1', 'a', { arrivalLocal: '2027-06-02T11:45' }]]);
  expect(screen.queryByTestId('trip-flight-times-a')).toBeNull();
  expect(load).toHaveBeenCalledTimes(2);
  expect(onChanged).toHaveBeenCalledTimes(1);
  expect(zoneOf).toHaveBeenCalledTimes(2); // each airport once, also after reading again
});

it('a form that was opened before the airports\' zones were known fills in its times, but not over what was typed', async () => {
  const zones: Record<string, (z: string) => void> = {};
  const slow = jest.fn((a: string) => new Promise<string>((r) => { zones[a] = r; }));
  await opened({ load: jest.fn().mockResolvedValue(ok(flight('a', 'BA286'))), zoneOf: slow });
  await waitFor(() => screen.getByTestId('trip-flight-edit-a'));
  expect(screen.queryByTestId('trip-flight-planned-a')).toBeNull(); // no time in a zone that is still being looked up
  await fireEvent.press(screen.getByTestId('trip-flight-edit-a'));
  await fireEvent.changeText(screen.getByTestId('trip-flight-a-arrivalLocal'), '2027-06-02 12:00');
  await act(async () => { zones.SFO(ZONES.SFO); zones.LHR(ZONES.LHR); });
  expect(screen.getByTestId('trip-flight-a-departureLocal').props.value).toBe('2027-06-01 17:00');
  expect(screen.getByTestId('trip-flight-a-arrivalLocal').props.value).toBe('2027-06-02 12:00');
});

it('a time that its airport does not have, or has twice, is said and not sent', async () => {
  const change = jest.fn().mockResolvedValue(done());
  await opened({ load: jest.fn().mockResolvedValue(ok(flight('a', 'BA286'))), change });
  await waitFor(() => screen.getByTestId('trip-flight-planned-a'));
  await fireEvent.press(screen.getByTestId('trip-flight-edit-a'));
  const save = async (end: string, typed: string) => {
    await fireEvent.changeText(screen.getByTestId(`trip-flight-a-${end}`), typed);
    await fireEvent.press(screen.getByTestId('trip-flight-times-save-a'));
    return screen.queryByTestId('trip-flight-times-problem-a')?.props.children;
  };
  expect(await save('departureLocal', '2027-11-07 01:30')).toMatch(/^2027-11-07 01:30 comes twice at SFO/);
  expect(await save('departureLocal', '2027-06-31 17:00')).toBe('2027-06-31 is not a real date. Check the day and the month.');
  expect(await save('departureLocal', '2027-03-14 02:30')).toMatch(/^2027-03-14 02:30 does not exist at SFO/);
  expect(change).not.toHaveBeenCalled();
  expect(await save('departureLocal', '2027-03-28 01:30')).toBeUndefined(); // that hour is missing in London, and not here
  expect(change.mock.calls[0][2]).toEqual({ departureLocal: '2027-03-28T01:30' });
});

it('two quick taps on Save send one change; the same change tried again is the same request, another one is not', async () => {
  let answer!: (v: unknown) => void;
  const change = jest.fn().mockReturnValueOnce(new Promise((r) => { answer = r; })).mockResolvedValue({ state: 'unavailable', detail: 'offline' });
  await opened({ load: jest.fn().mockResolvedValue(ok(flight('a', 'BA286'))), change });
  await waitFor(() => screen.getByTestId('trip-flight-planned-a'));
  await fireEvent.press(screen.getByTestId('trip-flight-edit-a'));
  await fireEvent.changeText(screen.getByTestId('trip-flight-a-arrivalLocal'), '2027-06-02 11:45');
  const save = screen.getByTestId('trip-flight-times-save-a');
  await act(async () => { save.props.onClick(); save.props.onClick(); });
  expect(change).toHaveBeenCalledTimes(1);
  await act(async () => { answer({ state: 'unavailable', detail: 'offline' }); });
  expect(screen.getByText(/We could not confirm this change/)).toBeTruthy();
  expect(screen.getByTestId('trip-flight-a-arrivalLocal').props.value).toBe('2027-06-02 11:45');
  await fireEvent.press(screen.getByTestId('trip-flight-times-save-a'));
  await fireEvent.changeText(screen.getByTestId('trip-flight-a-arrivalLocal'), '2027-06-02 12:00');
  await fireEvent.press(screen.getByTestId('trip-flight-times-save-a'));
  const [first, again, other] = change.mock.calls.map((c) => c[3]);
  expect(again).toBe(first);
  expect(other).not.toBe(first);
});

it('a refused change is said in the server\'s words, the form stays, and nothing is read again', async () => {
  const load = jest.fn().mockResolvedValue(ok(flight('a', 'BA286'))), onChanged = jest.fn();
  const change = jest.fn().mockResolvedValue({ state: 'refused', status: 400, reason: 'invalid_payload', detail: 'The flight must land after it leaves' });
  await opened({ load, change, onChanged });
  await waitFor(() => screen.getByTestId('trip-flight-planned-a'));
  await fireEvent.press(screen.getByTestId('trip-flight-edit-a'));
  await fireEvent.changeText(screen.getByTestId('trip-flight-a-arrivalLocal'), '2027-06-01 11:45');
  await fireEvent.press(screen.getByTestId('trip-flight-times-save-a'));
  await waitFor(() => screen.getByText('The flight must land after it leaves'));
  expect(screen.getByTestId('trip-flight-times-a')).toBeTruthy();
  expect([load.mock.calls.length, onChanged.mock.calls.length]).toEqual([1, 0]);
});

it('removing asks first, in the same words whoever has a layover on it, and "Keep flight" removes nothing', async () => {
  const remove = jest.fn();
  await opened({ load: jest.fn().mockResolvedValue(ok(flight('a', 'BA286'))), remove });
  await waitFor(() => screen.getByTestId('trip-flight-a'));
  const press = screen.getByRole('button', { name: 'Remove BA286 from this trip' });
  await act(async () => { press.props.onClick(); press.props.onClick(); });
  expect(ask).toHaveBeenCalledTimes(1);
  expect(ask.mock.calls[0].slice(0, 2)).toEqual(['Remove BA286?', 'It goes for everybody on this trip. If someone has a layover on this flight, it keeps its times but is no longer tied to the flight.']);
  await act(async () => { button('Keep flight').onPress(); });
  expect(remove).not.toHaveBeenCalled();
  await fireEvent.press(press);
  expect(ask).toHaveBeenCalledTimes(2);
});

it('a confirmed removal is sent once, the flight goes from the list, and both reads are made again', async () => {
  const load = jest.fn().mockResolvedValueOnce(ok(flight('a', 'BA286'), flight('b', 'BA1442'))).mockResolvedValue(ok(flight('b', 'BA1442')));
  const remove = jest.fn().mockResolvedValue(done({ removed: true, layoversUnlinked: 1 })), onChanged = jest.fn();
  await opened({ load, remove, onChanged });
  await waitFor(() => screen.getByTestId('trip-flight-a'));
  await fireEvent.press(screen.getByTestId('trip-flight-remove-a'));
  const yes = button('Remove flight');
  await act(async () => { yes.onPress(); yes.onPress(); });
  expect(remove.mock.calls).toEqual([['t1', 'a', expect.any(String)]]);
  expect(screen.getByText('BA286 was removed. Your layover keeps its times but is no longer tied to the flight.')).toBeTruthy();
  // Right under the button that opens the list, and not after the last flight.
  const order = screen.getAllByText(/^(Hide flights|BA286 was removed|BA1442)/).map((x) => [x.props.children].flat().join('').split(/[ ·]/)[0]);
  expect(order).toEqual(['Hide', 'BA286', 'BA1442']);
  expect(screen.queryByTestId('trip-flight-a')).toBeNull();
  expect(screen.getByTestId('trip-flight-b')).toBeTruthy();
  expect([load.mock.calls.length, onChanged.mock.calls.length]).toEqual([2, 1]);
});

it('a removed flight does not come back when the list cannot be read again, and the list says that it is not fresh', async () => {
  const load = jest.fn().mockResolvedValueOnce(ok(flight('a', 'BA286'), flight('b', 'BA1442'))).mockResolvedValue({ state: 'unavailable', detail: 'HTTP 503' });
  await opened({ load, remove: jest.fn().mockResolvedValue(done()) });
  await waitFor(() => screen.getByTestId('trip-flight-a'));
  await fireEvent.press(screen.getByTestId('trip-flight-remove-a'));
  await act(async () => { button('Remove flight').onPress(); });
  expect(screen.queryByTestId('trip-flight-a')).toBeNull();
  expect(screen.getByTestId('trip-flight-b')).toBeTruthy();
  expect(screen.getByTestId('trip-flights-stale')).toBeTruthy();
});

it('a flight that somebody else removed first goes from the list, and that is said', async () => {
  const load = jest.fn().mockResolvedValueOnce(ok(flight('a', 'BA286'), flight('b', 'BA1442'))).mockResolvedValue(ok(flight('b', 'BA1442')));
  const remove = jest.fn().mockResolvedValue({ state: 'refused', status: 404, reason: 'not_found', detail: 'No such flight on this trip' }), onChanged = jest.fn();
  await opened({ load, remove, onChanged });
  await waitFor(() => screen.getByTestId('trip-flight-a'));
  await fireEvent.press(screen.getByTestId('trip-flight-remove-a'));
  await act(async () => { button('Remove flight').onPress(); });
  expect(screen.getByText(/No such flight on this trip/)).toBeTruthy();
  expect(screen.queryByTestId('trip-flight-a')).toBeNull();
  expect([load.mock.calls.length, onChanged.mock.calls.length]).toEqual([2, 1]);
});

it('a removal without an answer is not claimed, and trying it again is the same request', async () => {
  const remove = jest.fn().mockResolvedValue({ state: 'unavailable', detail: 'offline' });
  await opened({ load: jest.fn().mockResolvedValue(ok(flight('a', 'BA286'))), remove });
  await waitFor(() => screen.getByTestId('trip-flight-a'));
  for (let i = 0; i < 2; i++) {
    await fireEvent.press(screen.getByTestId('trip-flight-remove-a'));
    await act(async () => { button('Remove flight').onPress(); });
    expect(screen.getByText(/We could not confirm this change/)).toBeTruthy();
    expect(screen.getByTestId('trip-flight-a')).toBeTruthy();
  }
  expect(remove.mock.calls[1][2]).toBe(remove.mock.calls[0][2]);
});

it('when the answer to a removal is lost and the flight is gone all the same, that is said above the list, by name', async () => {
  const load = jest.fn().mockResolvedValueOnce(ok(flight('a', 'BA286'), flight('b', 'BA1442'))).mockResolvedValue(ok(flight('b', 'BA1442')));
  await opened({ load, remove: jest.fn().mockResolvedValue({ state: 'unavailable', detail: 'offline' }) });
  await waitFor(() => screen.getByTestId('trip-flight-a'));
  await fireEvent.press(screen.getByTestId('trip-flight-remove-a'));
  await act(async () => { button('Remove flight').onPress(); });
  expect(screen.queryByTestId('trip-flight-a')).toBeNull();
  const order = screen.getAllByText(/^(Hide flights|BA286|BA1442)/).map((x) => [x.props.children].flat().join(''));
  expect(order).toEqual(['Hide flights', 'BA286: We could not confirm this change. Check it before you try again.', 'BA1442']);
});

it('no flights, not available and not readable are three different things', async () => {
  const load = jest.fn().mockResolvedValueOnce({ state: 'unavailable', detail: 'HTTP 503' }).mockResolvedValueOnce(ok());
  const view = await opened({ load });
  await waitFor(() => screen.getByTestId('trip-flights-unavailable'));
  expect(screen.queryByText('No flights yet.')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: "Read this trip's flights again" }));
  await waitFor(() => screen.getByText('No flights yet.'));
  await view.rerender(<TripFlightsList tripId="t1" zoneOf={zoneOf} load={jest.fn().mockResolvedValue({ state: 'off' })} />);
  await waitFor(() => screen.getByTestId('trip-flights-off'));
});

it('a late answer for the trip before is not drawn', async () => {
  let late!: (v: unknown) => void;
  const load = jest.fn((trip: string) => (trip === 't1' ? new Promise((r) => { late = r; }) : Promise.resolve(ok(flight('b', 'BA1442'))))) as any;
  const view = await opened({ load });
  await view.rerender(<TripFlightsList tripId="t2" currentUserId="me" zoneOf={zoneOf} load={load} />);
  await act(async () => { late(ok(flight('a', 'BA286'))); });
  expect(screen.queryByTestId('trip-flight-a')).toBeNull();
  expect(screen.getByTestId('trip-flight-b')).toBeTruthy();
});
