/**
 * Circle screen — "I need help" keeps working when something around it changes.
 *
 * The real CheckInActions and the real login observer run here. The host alert
 * is a refused or held service call. The Safe Return sheet is a marker, except in
 * the last part, where the real one runs against a timer service in memory.
 *
 *  - Pausing circle sharing or switching it off stops the check-in buttons, never the
 *    call for help: the alert goes to the host only and carries no location.
 *  - "Open Safe Return" in a result opens it wherever the person is by then:
 *    on the screen in any of its states, or on the Safe Return screen once this
 *    one has been left or covered.
 *  - A failed token refresh makes Discovery anonymous for a while. The same
 *    person is still signed in and can still call for help.
 *  - A failure stays on the screen as text until it is dismissed or a later call
 *    succeeds, because on Android a new dialog replaces the one before. A dialog
 *    tells it as well only while something covers the screen.
 *  - "Open Safe Return" is never a dead button: a check in progress, a timer that
 *    is already open and a timer that was just started are each told.
 */
import React from 'react';
import { AccessibilityInfo, Alert, AppState, Platform } from 'react-native';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import CirclePresence from '../circle-presence.tsx';
import { openDiscoveryLease, setDiscoveryViewerFromSession } from '../../src/services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, emitObservedAuthEvent, seedObservedOwnerSession } from '../../src/services/__tests__/observedOwnerSessionFixture.ts';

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
const mockParams: Record<string, string> = { contextType: 'trip', contextId: 'trip-1', contextLabel: 'Bali' };
// NOTE: intentional stub — not under test here.
jest.mock('expo-location', () => ({ getForegroundPermissionsAsync: jest.fn(async () => ({ status: 'granted' })) }));
// NOTE: intentional stub — not under test here.
jest.mock('../../src/context/SessionContext', () => ({ useSession: () => ({ userId: 'me' }) }));
// NOTE: intentional stub — not under test here.
jest.mock('../../src/hooks/useBottomInset', () => ({ usePlainBottomInset: () => 0 }));
// NOTE: intentional stub — not under test here.
jest.mock('../../src/components/ui/AppHeader', () => ({ AppHeader: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../src/components/circle/CircleMemberRow', () => ({
  CircleMemberRow: ({ member }: { member: { statusLabel: string } }) => <mockNative.Text>{member.statusLabel}</mockNative.Text>,
}));
// NOTE: a marker for the card: it tells which meeting point this screen hands to it.
jest.mock('../../src/components/circle/MeetingPointCard', () => ({
  MeetingPointCard: ({ meetingPoint }: { meetingPoint: { venueLabel: string } | null }) => <mockNative.Text>{`Point: ${meetingPoint?.venueLabel ?? 'none'}`}</mockNative.Text>,
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../src/components/circle/CircleMapSection', () => ({ CircleMapSection: () => null }));
const mockNative = require('react-native');
let mockRealSheet = false;
// NOTE: a marker for the open sheet, or the real one where its answers matter to this screen.
jest.mock('../../src/components/safeReturn/SafeReturnSetupSheet', () => ({
  SafeReturnSetupSheet: (props: { visible: boolean }) => {
    const { SafeReturnSetupSheet: RealSheet } = jest.requireActual('../../src/components/safeReturn/SafeReturnSetupSheet');
    if (mockRealSheet) return <RealSheet {...props} />;
    return props.visible ? <mockNative.Text>Safe Return setup</mockNative.Text> : null;
  },
}));
const mockTimer = {
  getActiveSession: jest.fn(), getTrustedContacts: jest.fn(), createSession: jest.fn(), startSession: jest.fn(), readTimerRecovery: jest.fn(),
};
jest.mock('../../src/services/safeReturn', () => ({
  ...jest.requireActual('../../src/services/safeReturn'),
  getActiveSession: (...a: unknown[]) => mockTimer.getActiveSession(...a),
  getTrustedContacts: (...a: unknown[]) => mockTimer.getTrustedContacts(...a),
  createSession: (...a: unknown[]) => mockTimer.createSession(...a),
  startSession: (...a: unknown[]) => mockTimer.startSession(...a),
  readTimerRecovery: (...a: unknown[]) => mockTimer.readTimerRecovery(...a),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, left: 0, bottom: 0, right: 0 }),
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
const FAILURE = 'circle-help-failure';
const EMERGENCY = 'If you’re in immediate danger, contact local emergency services.';
/** Presses a button of the failure that stays on the screen. */
const pressInFailure = (label: string) => fireEvent.press(within(screen.getByTestId(FAILURE)).getByLabelText(label));
const SAFE_RETURN = { pathname: '/safety-history', params: { setup: '1' } };

beforeEach(() => {
  jest.clearAllMocks();
  mockRealSheet = false;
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
async function alertOnItsWay(answer: unknown = { ok: false, error: 'no_answer' }) {
  let finish!: () => void;
  mockCircle.postNeedHelp.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve(answer);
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

it('the call for help is there while circle sharing is off, and the check-in buttons are not', async () => {
  mockCircle.getCircleSettings.mockResolvedValue({ ok: true, data: { globalEnabled: false, isPaused: false } });
  await render(<CirclePresence />);
  expect(await screen.findByText('Find Your Circle is off.')).toBeTruthy();
  expect(screen.queryByText('I arrived')).toBeNull();
  expect(screen.queryByText('Check in')).toBeNull();
  await fireEvent.press(screen.getByTestId('circle-need-help'));
  expect(shown()[2].map(b => b.text)).toEqual(['Cancel', 'Alert the host', 'Open Safe Return']);
  expect(shown()[1]).toContain('your location is not shared');
  mockCircle.postNeedHelp.mockResolvedValueOnce({ ok: false, error: 'not_sent' });
  await act(async () => { button('Alert the host').onPress!(); });
  expect(screen.getByTestId(FAILURE)).toBeTruthy();
  mockCircle.postNeedHelp.mockResolvedValueOnce({ ok: true, data: { acknowledged: true } });
  await pressInFailure('Try Again');
  expect(mockCircle.postNeedHelp).toHaveBeenCalledTimes(2);
  expect(screen.queryByTestId(FAILURE)).toBeNull();
  expect(mockCircle.postCheckIn).not.toHaveBeenCalled();
});

it.each([true, false])('while sharing is off the call for help knows the event and whether the person is its host (host: %s)', async (host) => {
  mockCircle.getCircleSettings.mockResolvedValue({ ok: true, data: { globalEnabled: false, isPaused: false } });
  Object.assign(mockParams, { contextType: 'event', contextId: 'event-1', isHost: String(host) });
  try {
    await render(<CirclePresence />);
    await fireEvent.press(await screen.findByTestId('circle-need-help'));
    expect(shown()[2].map(b => b.text)).toEqual(host ? ['Cancel', 'Open Safe Return'] : ['Cancel', 'Alert the host', 'Open Safe Return']);
    if (host) return;
    expect(shown()[1]).toContain('the host of this event');
    mockCircle.postNeedHelp.mockResolvedValueOnce({ ok: true, data: { acknowledged: true } });
    await act(async () => { button('Alert the host').onPress!(); });
    expect(mockCircle.postNeedHelp.mock.calls[0]!.slice(0, 2)).toEqual(['event', 'event-1']);
  } finally {
    await cleanup();
    Object.assign(mockParams, { contextType: 'trip', contextId: 'trip-1' });
    delete mockParams.isHost;
  }
});

it('opens Safe Return on this screen while the person is on it', async () => {
  const { finish } = await alertOnItsWay();
  await finish();
  await pressInFailure('Open Safe Return');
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
  if (state === 'sharing_off') expect(screen.getByTestId('circle-need-help')).toBeDisabled(); // the button stays, and the alert is still on its way
  else expect(screen.queryByTestId('circle-need-help')).toBeNull();
  await finish();
  expect(screen.getByRole('alert')).toHaveTextContent(/Alert status unknown/);
  await pressInFailure('Open Safe Return');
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

describe('a failed call for help stays on the screen', () => {
  it('as text with the advice and the emergency sentence, without a dialog, until it is dismissed', async () => {
    const { finish } = await alertOnItsWay();
    alert.mockClear();
    await finish();
    expect(alert).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/Alert status unknown.*Contact them directly or open Safe Return\./);
    expect(screen.getByRole('alert')).toHaveTextContent(new RegExp(EMERGENCY));
    expect(within(screen.getByTestId(FAILURE)).queryByLabelText('Try Again')).toBeNull();
    // Another dialog, and the screen turning into another state, leave it there.
    mockCircle.postCheckIn.mockResolvedValue({ ok: false });
    await fireEvent.press(screen.getByText('I arrived'));
    expect(shown()[0]).toBe('Could not check in');
    mockCircle.getCircleMembers.mockResolvedValue({ ok: false, status: 503, error: 'feature_disabled' });
    await act(async () => { leaveFocus(); returnFocus(); });
    expect(screen.queryByTestId('circle-need-help')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent(/Alert status unknown/);
    await pressInFailure('Dismiss');
    expect(screen.queryByTestId(FAILURE)).toBeNull();
  });

  it('stays through another failure and goes once a later call succeeds', async () => {
    const { finish } = await alertOnItsWay({ ok: false, error: 'not_sent' });
    await finish();
    mockCircle.postNeedHelp.mockResolvedValueOnce({ ok: false, error: 'host_unreachable' });
    await pressInFailure('Try Again');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent(/can’t receive alerts right now/);
    mockCircle.postNeedHelp.mockResolvedValueOnce({ ok: true, data: { acknowledged: true } });
    await fireEvent.press(screen.getByTestId('circle-need-help'));
    await act(async () => { button('Alert the host').onPress!(); });
    expect(mockCircle.postNeedHelp).toHaveBeenCalledTimes(3);
    expect(screen.queryByTestId(FAILURE)).toBeNull();
    expect(shown()[0]).toBe('Alerting your host');
  });

  it('sends one alert at a time, also after the screen was in another state', async () => {
    const { finish } = await alertOnItsWay({ ok: false, error: 'not_sent' });
    await finish();
    mockCircle.getCircleSettings.mockResolvedValueOnce({ ok: true, data: { globalEnabled: false, isPaused: false } });
    await act(async () => { leaveFocus(); returnFocus(); });
    await act(async () => { leaveFocus(); returnFocus(); });
    let answer!: (result: unknown) => void;
    mockCircle.postNeedHelp.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
    await pressInFailure('Try Again');
    expect(within(screen.getByTestId(FAILURE)).getByLabelText('Alerting the host')).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent(/Alert not sent/);
    expect(screen.getByTestId('circle-need-help')).toBeDisabled();
    expect(mockCircle.postNeedHelp).toHaveBeenCalledTimes(2);
    await act(async () => { answer({ ok: true, data: { acknowledged: true } }); });
    expect(screen.queryByTestId(FAILURE)).toBeNull();
  });

  it('is told by a dialog as well while another screen covers this one, and is still there on return', async () => {
    const { finish } = await alertOnItsWay();
    await act(async () => { leaveFocus(); });
    await finish();
    expect(shown()[0]).toBe('Alert status unknown');
    expect(shown()[1]).toContain(EMERGENCY);
    await act(async () => { returnFocus(); });
    expect(screen.getByRole('alert')).toHaveTextContent(/Alert status unknown/);
  });

  it.each(['sign-out', 'account switch'])('is removed on %s', async how => {
    const { finish } = await alertOnItsWay();
    await finish();
    expect(screen.getByTestId(FAILURE)).toBeTruthy();
    await act(async () => {
      if (how === 'sign-out') { setDiscoveryViewerFromSession(null); emitObservedAuthEvent('SIGNED_OUT', null); }
      else { setDiscoveryViewerFromSession('other'); seedObservedOwnerSession('other', 'two'); }
    });
    expect(screen.queryByTestId(FAILURE)).toBeNull();
    // Not kept back for the next login either.
    await act(async () => { setDiscoveryViewerFromSession('me'); seedObservedOwnerSession('me', 'three'); });
    expect(screen.queryByTestId(FAILURE)).toBeNull();
  });

  it('is told by a dialog as well while the app is in the background', async () => {
    const realState = Object.getOwnPropertyDescriptor(AppState, 'currentState');
    const { finish } = await alertOnItsWay();
    alert.mockClear();
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
    try { await finish(); } finally {
      if (realState) Object.defineProperty(AppState, 'currentState', realState);
      else delete (AppState as { currentState?: unknown }).currentState;
    }
    expect(alert).toHaveBeenCalledTimes(1);
    expect(shown()[0]).toBe('Alert status unknown');
    expect(screen.getByRole('alert')).toHaveTextContent(/Alert status unknown/);
  });

  it('is told by a dialog only when the person signed out while the alert was on its way', async () => {
    const { finish } = await alertOnItsWay();
    await act(async () => { setDiscoveryViewerFromSession(null); emitObservedAuthEvent('SIGNED_OUT', null); });
    alert.mockClear();
    await finish();
    expect(alert).toHaveBeenCalledTimes(1);
    expect(shown()[0]).toBe('Alert status unknown');
    expect(shown()[1]).toContain(EMERGENCY);
    expect(screen.queryByTestId(FAILURE)).toBeNull();
  });

  it('is not shown to an account that signed in while the alert was on its way', async () => {
    const { finish } = await alertOnItsWay();
    await act(async () => { setDiscoveryViewerFromSession('other'); seedObservedOwnerSession('other', 'two'); });
    alert.mockClear();
    await finish();
    expect(screen.queryByTestId(FAILURE)).toBeNull();
    expect(alert).not.toHaveBeenCalled();
  });

  it('stays for the same person while a failed token refresh has made Discovery anonymous', async () => {
    const { finish } = await alertOnItsWay();
    await finish();
    await act(async () => { openDiscoveryLease(null); });
    expect(screen.getByRole('alert')).toHaveTextContent(/Alert status unknown/);
  });

  it('names no member, chat or server text', async () => {
    mockCircle.getCircleMembers.mockResolvedValue({ ok: true, data: { members: [{ userId: 'nina-id', displayName: 'Nina', publicLat: null, publicLng: null }] } });
    const { finish } = await alertOnItsWay({ ok: false, error: 'Private server detail', status: 500, message: 'Private server message' });
    await finish();
    const text = [screen.getByRole('alert').props.children].flat(9).map(part => part?.props?.children ?? part).join(' ');
    expect(text).toMatch(/Alert status unknown/);
    expect(text).not.toMatch(/Nina|nina-id|Bali|trip-1|Private/);
  });

  it('is heard by a screen reader: once on iOS, by a live region elsewhere', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    const { finish } = await alertOnItsWay();
    await finish();
    expect(screen.getByRole('alert').props.accessibilityLiveRegion).toBe('assertive');
    expect(announce).toHaveBeenCalledTimes(Platform.OS === 'ios' ? 1 : 0);
    if (Platform.OS === 'ios') expect(announce.mock.calls[0]![0]).toMatch(new RegExp(`Alert status unknown[\\s\\S]*${EMERGENCY}`));
    announce.mockRestore();
  });
});

describe('with the real Safe Return sheet, after the host alert failed', () => {
  const HISTORY = [['/safety-history']];
  let answerCheck!: (result: unknown) => Promise<void>;
  beforeEach(() => {
    mockRealSheet = true;
    mockTimer.getActiveSession.mockImplementation(() => new Promise(resolve => {
      answerCheck = result => act(async () => { resolve(result); });
    }));
    mockTimer.getTrustedContacts.mockResolvedValue([]);
    mockTimer.createSession.mockResolvedValue({ ok: true, session: { id: 'timer-1', status: 'pending' } });
    mockTimer.startSession.mockResolvedValue({ ok: true, session: { id: 'timer-1', status: 'active' } });
  });

  /** Presses "Open Safe Return" in the failure and leaves the timer check on its way. */
  async function openAfterFailure() {
    const { finish } = await alertOnItsWay();
    await finish();
    expect(screen.getByRole('alert')).toHaveTextContent(/Alert status unknown/);
    await pressInFailure('Open Safe Return');
    expect(screen.getByText('Checking Safe Return…')).toBeTruthy();
    alert.mockClear();
  }

  // Android shows one dialog at a time: a new one replaces the one before, without calling any of its buttons.
  it.each(['active', 'missed'])('a timer (%s) found while the alert was on its way does not hide that the alert failed', async status => {
    const { finish } = await alertOnItsWay();
    await fireEvent.press(screen.getByTestId('circle-need-help-safe-return'));
    expect(screen.getByText('Checking Safe Return…')).toBeTruthy();
    await finish();
    await answerCheck({ session: { id: 'timer-1', status } });
    // The one dialog that Android leaves open.
    expect(shown()[0]).toBe('You already have a Safe Return timer');
    expect(screen.getByRole('alert')).toHaveTextContent(/Alert status unknown.*Contact them directly/);
    expect(screen.getByRole('alert')).toHaveTextContent(new RegExp(EMERGENCY));
  });

  it.each(['still open', 'closed'])('a failure that arrives after the timer was found is told by a dialog only over the open one (%s)', async dialog => {
    const { finish } = await alertOnItsWay();
    await fireEvent.press(screen.getByTestId('circle-need-help-safe-return'));
    await answerCheck({ session: { id: 'timer-1', status: 'active' } });
    expect(shown()[0]).toBe('You already have a Safe Return timer');
    if (dialog === 'closed') await act(async () => { button('Close').onPress!(); });
    alert.mockClear();
    await finish();
    // Behind an open dialog the text is easily missed, and "View timer" leads away from it.
    expect(alert.mock.calls.map(([title]) => title)).toEqual(dialog === 'closed' ? [] : ['Alert status unknown']);
    expect(screen.getByRole('alert')).toHaveTextContent(/Alert status unknown/);
  });

  it('a failure that arrives under the open form is told by a dialog, and is still there when the form closes', async () => {
    const { finish } = await alertOnItsWay();
    await fireEvent.press(screen.getByTestId('circle-need-help-safe-return'));
    await answerCheck({ session: null });
    expect(await screen.findByText('Start Safe Return')).toBeTruthy();
    alert.mockClear();
    await finish();
    expect(alert).toHaveBeenCalledTimes(1);
    expect(shown()[0]).toBe('Alert status unknown');
    await fireEvent.press(screen.getByText('Start Safe Return'));
    await waitFor(() => expect(shown()[0]).toBe('You have a Safe Return timer'));
    expect(screen.queryByText('Start Safe Return')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent(/Alert status unknown/);
  });

  it('the dialog over the open form does not start it again', async () => {
    const { finish } = await alertOnItsWay();
    await fireEvent.press(screen.getByTestId('circle-need-help-safe-return'));
    await answerCheck({ session: null });
    expect(await screen.findByText('Start Safe Return')).toBeTruthy();
    await finish();
    mockTimer.getActiveSession.mockClear();
    await act(async () => { button('Open Safe Return').onPress!(); });
    expect(screen.getByText('Start Safe Return')).toBeTruthy();
    expect(mockTimer.getActiveSession).not.toHaveBeenCalled();
  });

  it.each([['active', 'here'], ['active', 'covered'], ['missed', 'here'], ['missed', 'covered']])(
    'tells that a timer (%s) is already open, with a way to it (%s)', async (status, where) => {
      await openAfterFailure();
      if (where === 'covered') await act(async () => { leaveFocus(); });
      await answerCheck({ session: { id: 'timer-1', status } });
      expect(screen.queryByText('Checking Safe Return…')).toBeNull();
      expect(alert).toHaveBeenCalledTimes(1);
      expect(shown()[0]).toBe('You already have a Safe Return timer');
      expect(shown()[1]).toMatch(/running, or its check-in was missed/);
      expect(mockPush).not.toHaveBeenCalled();
      await act(async () => { button('View timer').onPress!(); });
      expect(mockPush.mock.calls).toEqual(HISTORY);
      // Not a dead end: the button works again.
      mockPush.mockClear();
      if (where === 'covered') await act(async () => { returnFocus(); });
      await fireEvent.press(await screen.findByTestId('circle-need-help'));
      await act(async () => { button('Open Safe Return').onPress!(); });
      expect(screen.getByText('Checking Safe Return…')).toBeTruthy();
    });

  it.each(['here', 'covered'])('confirms a timer that was just started (%s)', async where => {
    await openAfterFailure();
    await answerCheck({ session: null });
    expect(screen.queryByText('Checking Safe Return…')).toBeNull();
    if (where === 'covered') await act(async () => { leaveFocus(); });
    await fireEvent.press(await screen.findByText('Start Safe Return'));
    await waitFor(() => expect(alert).toHaveBeenCalled());
    expect(alert).toHaveBeenCalledTimes(1);
    expect(shown()[0]).toBe('You have a Safe Return timer');
    expect(screen.queryByText('Start Safe Return')).toBeNull();
    await act(async () => { button('View timer').onPress!(); });
    expect(mockPush.mock.calls).toEqual(HISTORY);
  });

  it('does not call an older timer newly started when a repeated check finds it', async () => {
    await openAfterFailure();
    await answerCheck({ session: null, unavailable: true });
    mockTimer.readTimerRecovery.mockResolvedValue({ kind: 'running', session: { id: 'timer-old', status: 'missed' } });
    await fireEvent.press(await screen.findByLabelText('Check again'));
    await waitFor(() => expect(alert).toHaveBeenCalled());
    expect(shown()[0]).toBe('You have a Safe Return timer');
    expect(shown()[1]).toMatch(/now or earlier/);
    expect(mockTimer.startSession).not.toHaveBeenCalled();
    await act(async () => { button('View timer').onPress!(); });
    expect(mockPush.mock.calls).toEqual(HISTORY);
  });

  it('leaves the warning about unsaved contacts as the last word', async () => {
    mockTimer.createSession.mockResolvedValue({ ok: true, session: { id: 'timer-1', status: 'pending' }, warnings: ['trusted_contacts_not_saved'] });
    await openAfterFailure();
    await answerCheck({ session: null });
    await fireEvent.press(await screen.findByText('Start Safe Return'));
    await waitFor(() => expect(alert).toHaveBeenCalledTimes(2));
    // Android shows one dialog at a time, and a new one replaces the one before.
    expect(alert.mock.calls.map(([title]) => title)).toEqual(['You have a Safe Return timer', 'Your contacts were NOT saved']);
  });

  it('says nothing to another account that signed in meanwhile', async () => {
    await openAfterFailure();
    await answerCheck({ session: null });
    await fireEvent.press(await screen.findByText('Start Safe Return'));
    await act(async () => { setDiscoveryViewerFromSession('other'); seedObservedOwnerSession('other', 'two'); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 500)); });
    expect(alert).not.toHaveBeenCalled();
  });
});

describe('the meeting point of this circle', () => {
  const point = (venueLabel: string | null) => ({ ok: true, data: { meetingPoint: venueLabel && { id: 'p', venueLabel, lat: null, lng: null } } });
  const comeBack = async () => { await act(async () => { leaveFocus(); }); await act(async () => { returnFocus(); }); };
  beforeEach(() => { mockParams.isHost = 'true'; });
  afterEach(() => { delete mockParams.isHost; mockParams.contextId = 'trip-1'; });

  it('stays on the screen when it cannot be read again, and goes when the server says that there is none', async () => {
    mockCircle.getMeetingPoint.mockResolvedValue(point('Gate 1'));
    await render(<CirclePresence />);
    expect(await screen.findByText('Point: Gate 1')).toBeTruthy();
    // An empty card would send the next save as a new point, over the one that is there.
    mockCircle.getMeetingPoint.mockResolvedValue({ ok: false, status: 500, error: 'db_error' });
    await comeBack();
    expect(mockCircle.getMeetingPoint).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Point: Gate 1')).toBeTruthy();
    mockCircle.getMeetingPoint.mockResolvedValue(point(null));
    await comeBack();
    expect(screen.getByText('Point: none')).toBeTruthy();
  });

  it.each([['not allowed any more', { ok: false, status: 403, error: 'forbidden' }, 'trip-1'], ['of another trip', { ok: false, status: 500, error: 'db_error' }, 'trip-2']])('does not stay when it is %s', async (_why, answer, contextId) => {
    mockCircle.getMeetingPoint.mockResolvedValue(point('Gate 1'));
    const view = await render(<CirclePresence />);
    expect(await screen.findByText('Point: Gate 1')).toBeTruthy();
    mockCircle.getMeetingPoint.mockResolvedValue(answer);
    mockParams.contextId = contextId;
    if (contextId === 'trip-1') await comeBack(); else await view.rerender(<CirclePresence />);
    expect(mockCircle.getMeetingPoint).toHaveBeenLastCalledWith('trip', contextId);
    expect(await screen.findByText('Point: none')).toBeTruthy();
  });
});

it('expires a visible circle status and asks for a new check-in without sending one', async () => {
  jest.useFakeTimers();
  try {
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    mockCircle.getMyPresence.mockResolvedValue({ ok: true, data: { statusLabel: 'My status', expiresAt } });
    mockCircle.getCircleMembers.mockResolvedValue({ ok: true, data: { members: [
      { userId: 'peer', statusLabel: 'Peer status', expiresAt },
    ] } });
    await render(<CirclePresence />);
    expect(screen.getByText('My status')).toBeTruthy();
    expect(screen.getByText('Peer status')).toBeTruthy();
    await act(async () => { jest.advanceTimersByTime(60_000); });
    expect(screen.queryByText(/My status|Peer status/)).toBeNull();
    expect(screen.getByText('Share your status? Choose a check-in below.')).toBeTruthy();
    expect(mockCircle.postCheckIn).not.toHaveBeenCalled();
  } finally { jest.useRealTimers(); }
});
