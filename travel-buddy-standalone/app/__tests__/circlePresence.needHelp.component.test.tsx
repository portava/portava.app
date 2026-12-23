/**
 * Circle screen — "I need help" keeps working when something around it changes.
 *
 * The real CheckInActions and the real login observer run here. The host alert
 * is a refused or held service call; the Safe Return sheet is a marker.
 *
 *  - Pausing circle sharing stops the check-in buttons, never the call for help:
 *    the alert goes to the host only and carries no location.
 *  - "Open Safe Return" in a result opens it wherever the person is by then:
 *    on the screen in any of its states, or on the Safe Return screen once this
 *    one has been left or covered.
 *  - A failed token refresh makes Discovery anonymous for a while. The same
 *    person is still signed in and can still call for help.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import CirclePresence from '../circle-presence.tsx';
import { openDiscoveryLease, setDiscoveryViewerFromSession } from '../../src/services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession } from '../../src/services/__tests__/observedOwnerSessionFixture.ts';

// NOTE: intentionally exhaustive — controlled SDK events for the real login observer.
jest.mock('../../src/lib/supabase.ts', () => require('../../src/services/__tests__/observedAuthStub.ts'));
const mockPush = jest.fn();
const mockFocused = new Set<{ blur: () => void; focus: () => void }>();
const leaveFocus = () => mockFocused.forEach(screenEffect => screenEffect.blur());
const returnFocus = () => mockFocused.forEach(screenEffect => screenEffect.focus());
// NOTE: intentional stub — the navigator is not mounted; the test asserts where the person is sent.
jest.mock('expo-router', () => ({
  router: { push: (...args: unknown[]) => mockPush(...args), back: jest.fn() },
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (effect: () => (() => void) | void) => require('react').useEffect(() => {
    let stop = effect();
    const entry = {
      blur: () => { if (typeof stop === 'function') stop(); stop = undefined; },
      focus: () => { stop = effect(); },
    };
    mockFocused.add(entry);
    return () => { mockFocused.delete(entry); entry.blur(); };
  }, [effect]),
}));
const mockParams = { contextType: 'trip', contextId: 'trip-1', contextLabel: 'Bali' };
// NOTE: intentional stub — not under test here.
jest.mock('expo-location', () => ({ getForegroundPermissionsAsync: jest.fn(async () => ({ status: 'granted' })) }));
// NOTE: intentional stub — not under test here.
jest.mock('../../src/context/SessionContext', () => ({ useSession: () => ({ userId: 'me' }) }));
// NOTE: intentional stub — not under test here.
jest.mock('../../src/hooks/useBottomInset', () => ({ usePlainBottomInset: () => 0 }));
// NOTE: intentional stub — not under test here.
jest.mock('../../src/components/ui/AppHeader', () => ({ AppHeader: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../src/components/circle/CircleMemberRow', () => ({ CircleMemberRow: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../src/components/circle/MeetingPointCard', () => ({ MeetingPointCard: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../src/components/circle/CircleMapSection', () => ({ CircleMapSection: () => null }));
const mockNative = require('react-native');
// NOTE: intentional stub — a marker for the open sheet; the real one is covered by its own tests.
jest.mock('../../src/components/safeReturn/SafeReturnSetupSheet', () => ({
  SafeReturnSetupSheet: ({ visible }: { visible: boolean }) => (visible ? <mockNative.Text>Safe Return setup</mockNative.Text> : null),
}));
const mockCircle = {
  getCircleSettings: jest.fn(), getCircleContextSettings: jest.fn(), getCircleMembers: jest.fn(),
  getMyPresence: jest.fn(), getMeetingPoint: jest.fn(), postNeedHelp: jest.fn(), postCheckIn: jest.fn(),
};
jest.mock('../../src/services/circle', () => ({
  ...jest.requireActual('../../src/services/circle'),
  getCircleSettings: (...a: unknown[]) => mockCircle.getCircleSettings(...a),
  getCircleContextSettings: (...a: unknown[]) => mockCircle.getCircleContextSettings(...a),
  getCircleMembers: (...a: unknown[]) => mockCircle.getCircleMembers(...a),
  getMyPresence: (...a: unknown[]) => mockCircle.getMyPresence(...a),
  getMeetingPoint: (...a: unknown[]) => mockCircle.getMeetingPoint(...a),
  postNeedHelp: (...a: unknown[]) => mockCircle.postNeedHelp(...a),
  postCheckIn: (...a: unknown[]) => mockCircle.postCheckIn(...a),
}));

type Button = { text: string; onPress?: () => void };
let alert: jest.SpyInstance;
const shown = () => alert.mock.calls.at(-1) as [string, string, Button[]];
const button = (text: string) => shown()[2].find(b => b.text === text)!;
const SAFE_RETURN = { pathname: '/safety-history', params: { setup: '1' } };

beforeEach(() => {
  jest.clearAllMocks();
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  setDiscoveryViewerFromSession('me');
  seedObservedOwnerSession('me', 'one');
  mockCircle.getCircleSettings.mockResolvedValue({ ok: true, data: { globalEnabled: true, isPaused: false } });
  mockCircle.getCircleContextSettings.mockResolvedValue({ ok: true, data: { paused: false } });
  mockCircle.getCircleMembers.mockResolvedValue({ ok: true, data: { members: [] } });
  mockCircle.getMyPresence.mockResolvedValue({ ok: false });
  mockCircle.getMeetingPoint.mockResolvedValue({ ok: false });
});
afterEach(async () => {
  await cleanup();
  alert.mockRestore();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
});

/** Confirms the host alert and leaves it on its way; `finish` delivers a lost answer. */
async function alertOnItsWay() {
  let finish!: () => void;
  mockCircle.postNeedHelp.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ ok: false, error: 'no_answer' });
  }));
  const view = await render(<CirclePresence />);
  await fireEvent.press(await screen.findByTestId('circle-need-help'));
  await act(async () => { button('Alert the host').onPress!(); });
  return { view, finish: () => act(async () => { finish(); }) };
}

it.each(['context', 'global'])('a %s pause of sharing leaves the call for help working', async kind => {
  if (kind === 'global') mockCircle.getCircleSettings.mockResolvedValue({ ok: true, data: { globalEnabled: true, isPaused: true } });
  else mockCircle.getCircleContextSettings.mockResolvedValue({ ok: true, data: { paused: true } });
  mockCircle.postNeedHelp.mockResolvedValue({ ok: true, data: { acknowledged: true } });
  await render(<CirclePresence />);
  expect(await screen.findByText(/^Sharing paused/)).toBeTruthy();
  await fireEvent.press(screen.getByText('I arrived'));
  expect(mockCircle.postCheckIn).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId('circle-need-help'));
  expect(shown()[2].map(b => b.text)).toEqual(['Cancel', 'Alert the host', 'Open Safe Return']);
  await act(async () => { button('Alert the host').onPress!(); });
  expect(mockCircle.postNeedHelp).toHaveBeenCalledTimes(1);
});

it('opens Safe Return on this screen while the person is on it', async () => {
  const { finish } = await alertOnItsWay();
  await finish();
  await act(async () => { button('Open Safe Return').onPress!(); });
  expect(screen.getByText('Safe Return setup')).toBeTruthy();
  expect(mockPush).not.toHaveBeenCalled();
});

it.each(['left', 'covered'])('opens the Safe Return screen once this one was %s', async how => {
  const { view, finish } = await alertOnItsWay();
  if (how === 'left') await view.unmount();
  else await act(async () => { leaveFocus(); });
  await finish();
  expect(shown()[0]).toBe('Alert status unknown');
  await act(async () => { button('Open Safe Return').onPress!(); });
  expect(mockPush.mock.calls).toEqual([[SAFE_RETURN]]);
  if (how === 'covered') expect(screen.queryByText('Safe Return setup')).toBeNull();
});

it.each(['not_member', 'sharing_off', 'feature_disabled'])('opens Safe Return after the screen turned to %s', async state => {
  const { finish } = await alertOnItsWay();
  if (state === 'sharing_off') mockCircle.getCircleSettings.mockResolvedValue({ ok: true, data: { globalEnabled: false, isPaused: false } });
  else mockCircle.getCircleMembers.mockResolvedValue({ ok: false, status: state === 'not_member' ? 403 : 503, error: state });
  await act(async () => { leaveFocus(); returnFocus(); });
  expect(screen.queryByTestId('circle-need-help')).toBeNull();
  await finish();
  await act(async () => { button('Open Safe Return').onPress!(); });
  expect(screen.getByText('Safe Return setup')).toBeTruthy();
});

it('offers the host alert while a failed token refresh has made Discovery anonymous', async () => {
  mockCircle.postNeedHelp.mockResolvedValue({ ok: true, data: { acknowledged: true } });
  await render(<CirclePresence />);
  await screen.findByTestId('circle-need-help');
  await act(async () => { openDiscoveryLease(null); });
  await fireEvent.press(screen.getByTestId('circle-need-help'));
  await act(async () => { button('Alert the host').onPress!(); });
  expect(mockCircle.postNeedHelp).toHaveBeenCalledTimes(1);
  expect(shown()[0]).toBe('Alerting your host');
});
