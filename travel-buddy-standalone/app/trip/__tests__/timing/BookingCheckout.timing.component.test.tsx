/**
 * Booking checkout, split into form edits, submission, reply wait and what
 * follows the reply, plus how many booking requests each way out sends.
 * Time is recorded, never asserted. No request leaves the process.
 */
import { Alert } from 'react-native';
import { act, cleanup, fireEvent, screen } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { beginSample, compiledFunctions, endSample, eventStep, guardNetwork, mountStep, sampleIndexes, sinceStart } from './timingProbe.tsx';
import {
  checkoutAppointmentOptions, createBooking, goBack, loadCheckout, OFFER, replaceRoute, setRouteParams,
} from './checkoutFixture.tsx';

const Checkout = loadCheckout();
const PLACE = 'e.g. Louvre main entrance, near the pyramid';
let network: ReturnType<typeof guardNetwork>;

beforeEach(async () => {
  network = guardNetwork();
  for (const mock of [createBooking, checkoutAppointmentOptions, replaceRoute, goBack]) mock.mockReset();
  setRouteParams({ buddyId: 'buddy-77' });
  await AsyncStorage.clear();
  await AsyncStorage.setItem('rab_safety_tutorial_shown', '1');
});
afterEach(async () => {
  await cleanup();
  network.restore();
  jest.restoreAllMocks();
  expect(network.attempts).toEqual([]);
});

/** Each request waits until the test releases it, so the reply wait is never part of another phase. */
function heldReply(reply: object = { ok: true, data: { booking: { id: 'booking-1' } } }) {
  const issued: number[] = [];
  let release!: () => void;
  createBooking.mockImplementation(() => {
    issued.push(sinceStart());
    return new Promise(resolve => { release = () => resolve(reply); });
  });
  return { issued, release: () => release() };
}

const EDITS: [name: string, dispatch: () => unknown][] = [
  ['edit:open-date', () => fireEvent.press(screen.getByText('Select date'))],
  ['edit:pick-date', () => fireEvent.press(screen.getByTestId('pick-date'))],
  ['edit:place', () => fireEvent.changeText(screen.getByPlaceholderText(PLACE), OFFER.meetingPlace)],
  ['edit:policy', () => fireEvent.press(screen.getByText(/I confirm this booking is for cultural/))],
];
const confirm = () => fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
/** Press without waiting for the handler, which does not finish until the reply. */
const pressOnly = async (press: () => Promise<unknown>) => {
  let pending!: Promise<unknown>;
  await act(async () => { pending = press(); });
  return { settle: (release: () => void) => act(async () => { release(); await pending; }) };
};

async function openForm() {
  await mountStep('open', <Checkout />);
  for (const [name, dispatch] of EDITS) await eventStep(name, dispatch);
}

it.each(sampleIndexes())('sends one booking per confirmation (sample %i)', async sample => {
  const { issued, release } = heldReply();
  beginSample();
  await mountStep('open', <Checkout />);
  const readyMs = sinceStart();
  for (const [name, dispatch] of EDITS) await eventStep(name, dispatch);

  const confirmMs = sinceStart();
  let pressed!: Promise<unknown>;
  await eventStep('submit', () => { pressed = confirm(); });
  const pendingMs = sinceStart();
  const { length: whilePending } = issued;
  const sending = screen.queryByText('Sending request…') !== null;
  const early = replaceRoute.mock.calls.length;

  const repliedMs = sinceStart();
  await eventStep('reply', () => { release(); return pressed; });
  endSample({ journey: 'booking', sample, readyMs, confirmMs, issuedMs: issued[0], pendingMs, repliedMs,
    submissions: createBooking.mock.calls.length, networkAttempts: network.attempts.length });

  expect(whilePending).toBe(1);
  expect(sending).toBe(true);
  expect(early).toBe(0);
  expect(createBooking).toHaveBeenCalledTimes(1);
  expect(replaceRoute).toHaveBeenCalledTimes(1);
});

describe('booking requests sent', () => {
  it('sends one for two taps before the reply', async () => {
    const { release } = heldReply();
    await openForm();
    const first = await pressOnly(confirm);
    await confirm();
    await first.settle(release);
    expect(createBooking).toHaveBeenCalledTimes(1);
  });

  it('sends none when the traveller leaves a completed form', async () => {
    heldReply();
    await openForm();
    await cleanup();
    expect(createBooking).not.toHaveBeenCalled();
  });

  it('sends none when a required field is missing', async () => {
    heldReply();
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await mountStep('open', <Checkout />);
    await EDITS[3]![1]();
    await confirm();
    expect(alert).toHaveBeenCalledWith('Missing date', expect.any(String));
    expect(createBooking).not.toHaveBeenCalled();
  });

  describe('with an exact appointment', () => {
    beforeEach(() => {
      setRouteParams({ buddyId: 'buddy-77', exactTime: '10:00', timezone: 'UTC' });
      checkoutAppointmentOptions.mockResolvedValue({ ok: true, data: { options: [OFFER] } });
    });

    it('sends none while the offer is on show, and none when it is cancelled', async () => {
      heldReply();
      await openForm();
      await confirm();
      expect(screen.getByText('Request this offer')).toBeTruthy();
      expect(createBooking).not.toHaveBeenCalled();
      await fireEvent.press(screen.getByText('Edit appointment'));
      expect(screen.queryByText('Request this offer')).toBeNull();
      expect(checkoutAppointmentOptions).toHaveBeenCalledTimes(1);
      expect(createBooking).not.toHaveBeenCalled();
      expect(replaceRoute).not.toHaveBeenCalled();
    });

    it('sends one after a cancelled offer is reopened and confirmed with two taps', async () => {
      const { release } = heldReply();
      await openForm();
      await confirm();
      await fireEvent.press(screen.getByText('Edit appointment'));
      await confirm();
      const offer = screen.getByText('Request this offer');
      const first = await pressOnly(() => Promise.all([fireEvent.press(offer), fireEvent.press(offer)]));
      expect(createBooking).toHaveBeenCalledTimes(1);
      await first.settle(release);
      expect(createBooking).toHaveBeenCalledTimes(1);
      expect(replaceRoute).toHaveBeenCalledTimes(1);
    });
  });
});

// Ordinary Jest uses Expo's test preset without the React Compiler.
const mode = process.env.TRIP_TIMING_COMPILER ?? 'off';
it('runs in the expected compiler mode', async () => {
  expect(['off', 'on', 'skip']).toContain(mode);
  const compiled = await compiledFunctions(() => mountStep('open', <Checkout />));
  expect(compiled.has('RentABuddyCheckout')).toBe(mode !== 'off');
});
