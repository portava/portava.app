/**
 * What must be heard in an open app is heard: a call rings until it is answered, a call for help sounds.
 *
 * Everything from the ring to the request for the native module is real. What the phone then does with the request is
 * asked of `phoneAlertBehavior`, the function that the app gives the phone for that.
 */
import { AppState, Vibration } from 'react-native';

const mockAlerts = {
  getPermissionsAsync: jest.fn(async () => ({ granted: true })),
  requestPermissionsAsync: jest.fn(),
  scheduleNotificationAsync: jest.fn(async (_request: { content: Record<string, unknown>; trigger: unknown }) => 'id'),
};
// NOTE: intentional stub — the native module itself, recorded.
jest.mock('expo-notifications', () => mockAlerts);
// NOTE: intentional stub — Expo's own registry of native modules, which needs a native runtime.
jest.mock('expo-modules-core', () => ({ requireOptionalNativeModule: (name: string) => (name === 'ExpoNotificationPermissionsModule' ? {} : null) }));
const mockSettings = jest.fn();
// NOTE: intentionally exhaustive — the ring reads only the person's settings; the rest of the service needs a session.
jest.mock('../../services/notifications.ts', () => ({ getNotificationPreferences: () => mockSettings() }));

import { forgetShownAlerts, phoneAlertBehavior } from '../foregroundAlerts.ts';
import { soundNotice, startRinging } from '../ring.ts';

const vibrate = Vibration.vibrate as jest.Mock;
const settings = (quiet: boolean) => ({ ok: true, data: { categoryPreferences: [], preferences: { quietHoursEnabled: quiet, quietStart: '00:00', quietEnd: '23:59:59', timezone: 'UTC' } } });
const appIs = (state: string) => Object.defineProperty(AppState, 'currentState', { value: state, configurable: true });
const pass = (ms: number) => jest.advanceTimersByTimeAsync(ms);
const posted = () => mockAlerts.scheduleNotificationAsync.mock.calls.map(([request]) => request);
/** What the phone does with everything posted so far. */
const heard = () => posted().map(({ content }) => { const b = phoneAlertBehavior(content.data as Record<string, unknown>); return [b.shouldPlaySound && content.sound === true, b.shouldShowBanner]; });

const before = Object.getOwnPropertyDescriptor(AppState, 'currentState');
beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-12-24T12:00:00Z') });
  jest.clearAllMocks();
  forgetShownAlerts();
  appIs('active');
  mockAlerts.getPermissionsAsync.mockResolvedValue({ granted: true });
  mockSettings.mockResolvedValue(settings(false));
});
afterEach(() => { jest.useRealTimers(); if (before) Object.defineProperty(AppState, 'currentState', before); });

describe('a call', () => {
  it('rings at once and every three seconds, only as a sound, and is still when it is over', async () => { // a text would hold up the tone on an iPhone
    const stop = startRinging();
    await pass(0);
    expect(posted()).toEqual([{ content: { sound: true, data: { soundOnly: true } }, trigger: null }]);
    await pass(6_000);
    expect(heard()).toEqual([[true, false], [true, false], [true, false]]);
    expect(vibrate).toHaveBeenCalledTimes(3);
    stop();
    expect(Vibration.cancel).toHaveBeenCalledTimes(1);
    await pass(30_000);
    expect(posted()).toHaveLength(3);
    expect(vibrate).toHaveBeenCalledTimes(3);
  });

  it('makes no noise in quiet hours', async () => {
    mockSettings.mockResolvedValue(settings(true));
    const stop = startRinging();
    await pass(10_000);
    expect(posted()).toEqual([]);
    expect(vibrate).not.toHaveBeenCalled();
    stop();
  });

  it('rings when the settings cannot be read, and does not wait long for them', async () => {
    mockSettings.mockRejectedValue(new Error('offline'));
    let stop = startRinging();
    await pass(0);
    expect(posted()).toHaveLength(1);
    stop();
    mockSettings.mockReturnValue(new Promise(() => {}));
    stop = startRinging();
    await pass(1_499);
    expect(posted()).toHaveLength(1);
    await pass(1);
    expect(posted()).toHaveLength(2);
    stop();
  });

  it('answered before the first ring: it never rings', async () => {
    let read!: (value: unknown) => void;
    mockSettings.mockReturnValue(new Promise((done) => { read = done; }));
    startRinging()();
    read(settings(false));
    await pass(10_000);
    expect(posted()).toEqual([]);
    expect(vibrate).not.toHaveBeenCalled();
  });

  it('is left to the phone while the app is away, and goes on when the person comes back', async () => {
    appIs('background');
    const stop = startRinging();
    await pass(6_000);
    expect(posted()).toEqual([]);
    expect(vibrate).not.toHaveBeenCalled();
    appIs('active');
    await pass(3_000);
    expect(posted()).toHaveLength(1);
    stop();
  });

  it('shakes the phone where the app may show no alerts, and does not ask for them now', async () => {
    mockAlerts.getPermissionsAsync.mockResolvedValue({ granted: false });
    const stop = startRinging();
    await pass(3_000);
    expect(vibrate).toHaveBeenCalledTimes(2);
    expect(posted()).toEqual([]);
    expect(mockAlerts.requestPermissionsAsync).not.toHaveBeenCalled();
    stop();
  });
});

describe('a notice', () => {
  const sos = { title: 'Ana needs help', body: 'Open to see where', priority: 'urgent', actionUrl: '/messages/th1', metadata: {} };
  const plea = { title: 'Ana', body: 'sent you a message', priority: 'important', actionUrl: '/messages/th1', metadata: { cause: 'SAFETY' } };

  it('that is urgent sounds and stands above whatever is open; a tap leads to it', async () => {
    soundNotice(sos);
    await pass(0);
    expect(posted()).toEqual([{ content: { title: sos.title, body: sos.body, sound: true, data: { actionUrl: '/messages/th1' } }, trigger: null }]);
    expect(heard()).toEqual([[true, true]]);
    expect(vibrate).not.toHaveBeenCalled(); // the phone's own alert does that
  });

  it('shows a help message above an open sheet even at ordinary message priority', async () => {
    soundNotice(plea);
    await pass(0);
    expect(posted()).toEqual([{ content: { title: plea.title, body: plea.body, sound: true, data: { actionUrl: plea.actionUrl } }, trigger: null }]);
    expect(heard()).toEqual([[true, true]]);
  });

  it('of any other kind makes no noise', async () => {
    soundNotice({ ...sos, priority: 'important' });
    soundNotice({ ...plea, metadata: {} });
    await pass(0);
    expect(posted()).toEqual([]);
    expect(vibrate).not.toHaveBeenCalled();
  });

  it('shakes the phone where the app may show no alerts', async () => {
    mockAlerts.getPermissionsAsync.mockResolvedValue({ granted: false });
    soundNotice(sos);
    await pass(0);
    expect(vibrate).toHaveBeenCalledTimes(1);
  });

  it('is left to the push while the app is away', async () => {
    appIs('background');
    soundNotice(sos);
    await pass(0);
    expect(posted()).toEqual([]);
    expect(vibrate).not.toHaveBeenCalled();
  });
});
