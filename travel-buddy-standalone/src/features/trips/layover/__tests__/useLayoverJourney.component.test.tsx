/**
 * The trip around one layover, before and between layovers: what is known of one is never said of another, and a page
 * that has no layover yet says nothing. What the page does with it is in layoverDashboard.flightWarning.
 */
import { act, renderHook, waitFor } from '@testing-library/react-native';

import { useLayoverJourney } from '../useLayoverJourney.ts';
import { comeBack } from './pageFocus.ts';

jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), useFocusEffect: (effect: () => void) => jest.requireActual('./pageFocus.ts').useFocusEffect(effect) }));

const LEAVES = '2027-06-02T16:20:00.000Z', SOONER = '2027-06-02T16:05:00.000Z';
const flight = { id: 'out', designator: 'BA560', departureAirport: 'LHR', status: 'scheduled', bestKnownDeparture: { at: LEAVES, basis: 'scheduled' } };
const read = { state: 'ok', data: { trip: { id: 't1', title: 'Rome' }, arrivalFlight: null, departureFlight: flight, agreement: { inSync: true, arrival: null, departure: null }, candidates: [], placement: { status: 'no_leg' } } };

type Props = { id: string | undefined };
const start = async (id: string | undefined, report = jest.fn()) => {
  const load = jest.fn().mockResolvedValue(read);
  const hook = await renderHook((p: Props) => useLayoverJourney(p.id, { live: false, load: load as never, report: report as never }), { initialProps: { id } });
  return { ...hook, load, report };
};
beforeEach(() => { comeBack(); });

it('without a layover nothing is asked, nothing is known, and nothing can be told', async () => {
  const { result, load, report } = await start(undefined);
  expect(load).not.toHaveBeenCalled();
  expect(result.current).toMatchObject({ sending: null, result: null, telling: false, tells: false, untold: null });
  await act(async () => { expect(await result.current.tell(SOONER, { iata: 'LHR', zone: 'Europe/London' })).toBeNull(); });
  expect(report).not.toHaveBeenCalled();
});

it('a time that one layover could not tell the trip is not said of the next one', async () => {
  const { result, rerender } = await start('s1', jest.fn().mockResolvedValue({ state: 'unavailable', detail: 'offline' }));
  await waitFor(() => expect(result.current.tells).toBe(true));
  await act(async () => { await result.current.tell(SOONER, { iata: 'LHR', zone: 'Europe/London' }); });
  expect(result.current.untold).toBe(SOONER);
  await rerender({ id: 's2' });
  expect(result.current.untold).toBeNull();
  await rerender({ id: undefined });
  expect(result.current.untold).toBeNull();
});
