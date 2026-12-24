/**
 * Emergency Help in the two places that offer it: the question after a missed check-in, and the running timer
 * opened up from its small form. On an iPhone its numbers have to come up over what is open, and no touch may be
 * lost afterwards. The question itself has to come up whatever sheet is open.
 *
 * Both sheets and the help are the real ones. Played are the network and the phone itself (iphoneSheets.tsx).
 */
import React from 'react';
import { Linking, Modal, Platform, Text } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { NavigationContext } from '@react-navigation/native';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';
import { MOVE_MS, phone, wait } from './iphoneSheets.tsx';
import { ActiveSafeReturnCard } from '../safeReturn/ActiveSafeReturnCard.tsx';
import { MissedCheckinPrompt } from '../safeReturn/MissedCheckinPrompt.tsx';

// NOTE: intentional stub — sheets as an iPhone shows them.
jest.mock('react-native/Libraries/Modal/Modal', () => ({ __esModule: true, default: require('./iphoneSheets.tsx').IphoneModal }));
jest.mock('react-native-screens', () => ({ ...jest.requireActual('react-native-screens'), FullWindowOverlay: require('./iphoneSheets.tsx').IphoneLayer }));
jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useFocusEffect: (fn: () => void) => require('react').useEffect(fn, [fn]),
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
}));
const mockNumbers = [{ country: 'JP', essentials: {
  code: 'JP', plugTypes: [], voltage: null, frequency: null, driveSide: null, emergency: { police: '110', ambulance: '119', fire: '119' },
  confidence: 'curated', source: 'test', lastVerifiedAt: '2026-07-24', disclaimer: 'Confirm emergency numbers locally on arrival.',
} }];
jest.mock('../../services/countryEssentials.ts', () => ({
  ...jest.requireActual('../../services/countryEssentials.ts'), getTripEssentials: async () => mockNumbers,
}));
jest.mock('../../services/safeReturn.ts', () => ({
  ...jest.requireActual('../../services/safeReturn.ts'), getSenderShares: async () => ({ shares: [], next: null }),
}));

const session = (status: 'active' | 'missed') => ({
  id: 'timer', status, escalationLevel: status === 'missed' ? 3 : 0, timerStartAt: new Date(Date.now() - 60_000).toISOString(),
  timerEndAt: new Date(Date.now() + 1_800_000).toISOString(), trustedCircleEnabled: false, liveShareEnabled: false, notifyHostEnabled: false,
  notifyTripCrewEnabled: false, planItemId: null, tripId: 'trip-jp', triggerReason: null, emergencyNote: null, closedAt: null,
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), layover: null,
}) as never;
const POLICE = 'Call 110 — police';
/** Only what is drawn in a sheet that is really on the screen is found. */
const sees = (words: string) => screen.queryByText(words) !== null;
const asks = () => screen.queryByLabelText("I'm Safe") !== null;
const pressText = (words: string) => act(async () => { fireEvent.press(screen.getByText(words)); });
const pressLabel = (label: string | RegExp) => act(async () => { fireEvent.press(screen.getByLabelText(label)); });

beforeEach(() => {
  jest.useFakeTimers();
  phone.reset();
  setDiscoveryViewerFromSession('owner');
  seedObservedOwnerSession('owner', 'session');
  jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
});
afterEach(async () => {
  await cleanup();
  await jest.runOnlyPendingTimersAsync();
  jest.useRealTimers();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  jest.restoreAllMocks();
});

describe('after a missed check-in', () => {
  const dismiss = jest.fn();
  beforeEach(async () => {
    dismiss.mockReset();
    await render(<MissedCheckinPrompt visible session={session('missed')} onDismiss={dismiss} />);
    await wait(MOVE_MS + 50);
    await pressText('Emergency Help');
    await wait(MOVE_MS + 50);
  });

  it('brings up the numbers of the country, and they can be called', async () => {
    expect(sees(POLICE)).toBe(true);
    await pressText(POLICE);
    expect(jest.mocked(Linking.openURL).mock.calls).toEqual([['tel:110']]);
  });

  it('goes back to the question, and from there to the page', async () => {
    await pressLabel('Close Emergency Help');
    await wait(MOVE_MS + 50);
    expect([sees(POLICE), asks(), dismiss.mock.calls.length]).toEqual([false, true, 0]);
    await pressText('Dismiss for now');
    expect([dismiss.mock.calls.length, phone.frozen]).toEqual([1, false]);
  });

  it('taken away while the numbers are shown, it asks its question the next time, and the phone still takes touches', async () => {
    const again = (visible: boolean) => screen.rerender(<MissedCheckinPrompt visible={visible} session={session('missed')} onDismiss={dismiss} />);
    await again(false);
    await wait(2 * MOVE_MS);
    await again(true);
    await wait(2 * MOVE_MS);
    expect([sees(POLICE), asks(), phone.frozen]).toEqual([false, true, false]);
  });
});

it('the question after a missed check-in comes up at once over an open sheet, and leaves it open', async () => {
  const page = (visible: boolean) => <><Modal visible><Text>Comments</Text></Modal><MissedCheckinPrompt visible={visible} session={session('missed')} onDismiss={() => {}} /></>;
  await render(page(false));
  await wait(MOVE_MS + 50);
  await screen.rerender(page(true));
  expect([asks(), sees('Comments')]).toEqual([true, true]);
  await screen.rerender(page(false));
  await wait(2 * MOVE_MS);
  expect([asks(), phone.page.up?.state, phone.frozen]).toEqual([false, 'open', false]);
});

describe('when another page is opened over its own', () => {
  let inFront: boolean;
  const listeners = { focus: new Set<() => void>(), blur: new Set<() => void>() };
  const navigation = {
    isFocused: () => inFront,
    addListener: (event: keyof typeof listeners, tell: () => void) => { listeners[event].add(tell); return () => listeners[event].delete(tell); },
  };
  const cover = async (covered: boolean) => { inFront = !covered; await act(async () => { listeners[covered ? 'blur' : 'focus'].forEach(tell => tell()); }); await wait(2 * MOVE_MS); };
  const page = (visible: boolean) => <NavigationContext.Provider value={navigation as never}><MissedCheckinPrompt visible={visible} session={session('missed')} onDismiss={() => {}} /></NavigationContext.Provider>;

  it.each([
    // There its layer would lie above the whole app, and its page is not redrawn: the buttons would do nothing.
    ['ios', 'the question leaves, and is asked again when that page is in front again', [true, false, true]],
    ['android', 'the question stays, as a sheet does there', [true, true, true]],
    ['web', 'the question stays, as a sheet does there', [true, true, true]],
  ] as const)('on %s %s', async (os, _what, expected) => {
    jest.replaceProperty(Platform, 'OS', os);
    inFront = true;
    await render(page(true));
    await wait(2 * MOVE_MS);
    const seen = [asks()];
    await cover(true);
    seen.push(asks());
    await cover(false);
    seen.push(asks());
    expect(seen).toEqual(expected);
    await cleanup();
    expect([listeners.focus.size, listeners.blur.size]).toEqual([0, 0]);
  });

  it.each([['ios', false], ['android', true], ['web', true]] as const)('and the time runs out only then, on %s it is asked over that page: %s', async (os, asked) => {
    jest.replaceProperty(Platform, 'OS', os);
    inFront = false;
    await render(page(false));
    await screen.rerender(page(true));
    await wait(2 * MOVE_MS);
    expect(asks()).toBe(asked);
    await cover(false);
    expect(asks()).toBe(true);
  });
});

it("Android's back button closes the numbers first, and the question only after that", async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  const dismiss = jest.fn();
  await render(<MissedCheckinPrompt visible session={session('missed')} onDismiss={dismiss} />);
  await wait(MOVE_MS + 50);
  await pressText('Emergency Help');
  await wait(MOVE_MS + 50);
  expect(sees(POLICE)).toBe(true);
  await act(async () => { phone.back(); });
  expect([sees(POLICE), asks(), dismiss.mock.calls.length]).toEqual([false, true, 0]);
  await act(async () => { phone.back(); });
  expect(dismiss.mock.calls.length).toBe(1);
});

it('over the running timer it comes up and leaves again, and the timer stays open under it', async () => {
  await render(<ActiveSafeReturnCard compact session={session('active')} />);
  await wait(50);
  await pressLabel(/^Open Safe Return/);
  await wait(MOVE_MS + 50);
  await pressText('Emergency Help');
  await wait(MOVE_MS + 50);
  expect(sees(POLICE)).toBe(true);
  await pressLabel('Close Emergency Help');
  await wait(MOVE_MS + 50);
  expect([sees(POLICE), sees('Emergency Help'), phone.frozen]).toEqual([false, true, false]);
});
