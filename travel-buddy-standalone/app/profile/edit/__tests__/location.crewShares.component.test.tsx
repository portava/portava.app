/**
 * Turning location sharing on again brings a running trip crew share back into view, and the person is told so where
 * they turn it on, with Stop beside it. The real screen, over the answers of the server.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { Alert } from 'react-native';
import LocationAvailabilityScreen from '../location.tsx';
import { INVISIBLE_MODE_NOTICE, INVISIBLE_MODE_SAVING, PAUSE_SHARING_SUBTITLE, PAUSE_UNKNOWN } from '../../../../src/features/telegraph/presence/invisibleMode.ts';

const mockFocus: Array<() => void> = [];
const mockNavigation = { addListener: jest.fn((event: string, tell: () => void) => { if (event === 'focus') mockFocus.push(tell); return jest.fn(); }) };
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn() }, useNavigation: () => mockNavigation,
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../../src/lib/supabase.ts', () => ({ ...jest.requireActual('../../../../src/lib/supabase.ts'), isSupabaseConfigured: true }));
jest.mock('../../../../src/services/apiToken.ts', () => ({ ...jest.requireActual('../../../../src/services/apiToken.ts'), freshToken: async () => 'synthetic' }));
jest.mock('../../../../src/services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../../../src/services/messagingOwnerRequest.ts'),
  captureMessagingOwnerRequest: () => ({ ownerId: 'alice', isCurrent: () => true, invalidate: jest.fn() }),
}));
jest.mock('../../../../src/services/circle', () => ({
  ...jest.requireActual('../../../../src/services/circle'), getCircleSettings: jest.fn(async () => ({ ok: false })),
}));
jest.mock('../../../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../../../src/context/SessionContext'), useSession: () => ({ isAuthed: true, configured: true, userId: 'alice' }),
}));
// NOTE: intentionally exhaustive. Native inset hooks are not there in jest; these are all that SettingsUI uses.
jest.mock('../../../../src/hooks/useBottomInset', () => ({ PlainBottomFiller: () => null, useBottomInset: () => 0, useLayoverAwareBottomInset: () => 0 }));
// NOTE: intentional stub. A section of its own that reads the API.
jest.mock('../../../../src/components/map/MapPrivacySection.tsx', () => ({ MapPrivacySection: () => null }));
jest.mock('../../../../src/components/ui/KeyboardSafeView', () => {
  const R = require('react'), { View } = require('react-native');
  const Plain = ({ children }: { children: React.ReactNode }) => R.createElement(View, null, children);
  return { ...jest.requireActual('../../../../src/components/ui/KeyboardSafeView'), KeyboardSafeView: Plain, KeyboardSafeScrollView: Plain };
});

const prior = global.fetch;
let stored: Record<string, unknown> | null /* null: cannot be read */, patchReply: () => unknown, stopReply: () => unknown;
const calls: string[] = [];
const answer = (data: unknown, status = 200) => ({ ok: status < 300, status, json: async () => data });
const inAnHour = () => new Date(Date.now() + 3_600_000);
const share = (over: object = {}) => ({ tripId: 'trip-1', tripTitle: 'Cebu', expiresAt: inAnHour().toISOString(), secondsRemaining: 3600, ...over });
beforeEach(() => {
  calls.length = 0; stored = { locationMode: 'nearby', sharingPaused: true };
  patchReply = () => answer({ ok: true, crewSharesInView: [share()] }); stopReply = () => answer({ ok: true });
  global.fetch = jest.fn(async (url: any, init?: any) => {
    const path = String(url).split('/api/')[1]!;
    if (path === 'me/location-preferences' && !init?.method) return stored ? answer(stored) : answer({}, 503);
    calls.push(`${init?.method} ${path} ${init?.body ?? ''}`.trim());
    if (path === 'me/location-preferences') return patchReply();
    if (path === 'trips/trip-1/crew/live-share/stop') return stopReply();
    return answer({}, 404);
  }) as any;
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(async () => { jest.useRealTimers(); await cleanup(); global.fetch = prior; jest.restoreAllMocks(); });

const open = async () => { await render(<LocationAvailabilityScreen />); await screen.findByText('Pause sharing'); };
const setPause = async (value: boolean) => { await act(async () => { fireEvent(screen.getByTestId('location-pause-sharing-switch'), 'valueChange', value); }); };
const setMode = async (from: string, to: RegExp) => { await fireEvent.press(screen.getByRole('button', { name: from })); await act(async () => { fireEvent.press(screen.getByRole('radio', { name: to })); }); };
const AGAIN = /can see your location share again until/, UNKNOWN = /One that you started earlier may be visible again\. To stop it, open the trip/;

it('the pause goes off: the share is named with its end, and Stop ends it there', async () => {
  await open();
  expect(screen.queryByText(AGAIN)).toBeNull();
  await setPause(false);
  const end = inAnHour(), hour = end.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  expect(screen.getByText(AGAIN).props.children).toContain('The people you chose on your trip “Cebu” can see');
  expect(screen.getByText(AGAIN).props.children).toContain(hour);
  await act(async () => { fireEvent.press(screen.getByText('Stop sharing')); });
  expect(calls).toEqual(['PATCH me/location-preferences {"sharingPaused":false}', 'POST trips/trip-1/crew/live-share/stop']);
  expect(screen.getByText('Your location share on your trip “Cebu” was stopped.')).toBeTruthy();
  expect(screen.queryByText('Stop sharing')).toBeNull();
});

it('the mode goes from Off to another: the same', async () => {
  stored = { locationMode: 'off', sharingPaused: false };
  await open();
  await setMode('Off', /^Nearby/);
  expect(screen.getByText(AGAIN)).toBeTruthy();
  expect(screen.getByText('Stop sharing')).toBeTruthy();
});

it('a Stop without a yes is not a Stop: it says so, and can be pressed again', async () => {
  await open(); await setPause(false);
  for (const reply of [() => { throw new TypeError('Network request failed'); }, () => answer({ message: 'x' }, 503), () => answer({})]) {
    stopReply = reply;
    await act(async () => { fireEvent.press(screen.getByText('Stop sharing')); });
    expect(screen.getByText('Could not confirm that sharing stopped. It may still be on. Try again.')).toBeTruthy();
    expect(screen.getByText(AGAIN)).toBeTruthy();
  }
  stopReply = () => answer({ ok: true });
  await act(async () => { fireEvent.press(screen.getByText('Stop sharing')); });
  expect(screen.getByText(/was stopped/)).toBeTruthy();
});

it('when nobody can say it, an earlier share may be visible again, and it says where to stop it', async () => {
  for (const reply of [() => answer({ ok: true, crewSharesInView: null }), () => answer({ ok: true }) /* an older server */, () => answer('x') ]) {
    patchReply = reply;
    await open(); await setPause(false);
    expect(screen.getByText(UNKNOWN)).toBeTruthy();
    expect(screen.queryByText(AGAIN)).toBeNull();
    await cleanup();
  }
});

it('an answer that got lost may have turned sharing on: the switch goes back, and it says so', async () => {
  for (const reply of [() => { throw new TypeError('Network request failed'); }, () => answer({}, 503)]) {
    patchReply = reply;
    await open(); await setPause(false);
    expect(screen.getByTestId('location-pause-sharing-switch').props.value).toBe(true);
    expect(Alert.alert).toHaveBeenCalled();
    expect(screen.getByText(UNKNOWN)).toBeTruthy();
    await cleanup();
  }
});

it('an answer got lost after the pause was turned off: the screen shows that it is off, not the old position', async () => {
  patchReply = () => { stored = { locationMode: 'nearby', sharingPaused: false }; throw new TypeError('Network request failed'); };
  await open(); await setPause(false);
  expect(screen.getByTestId('location-pause-sharing-switch').props.value).toBe(false);
  expect(screen.queryByText(INVISIBLE_MODE_NOTICE)).toBeNull();
  expect(screen.getByText(UNKNOWN)).toBeTruthy();
  expect(Alert.alert).not.toHaveBeenCalled();
});

it('when the settings cannot be read again either, it claims neither state, and Try again shows what is stored', async () => {
  for (const [before, value] of [[true, false], [false, true]] as const) {
    stored = { locationMode: 'nearby', sharingPaused: before };
    patchReply = () => { stored = null; throw new TypeError('Network request failed'); };
    await open(); await setPause(value);
    expect(screen.getByText(PAUSE_UNKNOWN)).toBeTruthy();
    expect(screen.queryByTestId('location-pause-sharing-switch')).toBeNull();
    expect(screen.queryByText(INVISIBLE_MODE_NOTICE)).toBeNull();
    stored = { locationMode: 'nearby', sharingPaused: value };
    await act(async () => { fireEvent.press(screen.getAllByText('Try again')[0]!); });
    expect(screen.getByTestId('location-pause-sharing-switch').props.value).toBe(value);
    expect(screen.queryByText(PAUSE_UNKNOWN)).toBeNull();
    await cleanup();
  }
});

it('hiding says "You\'re invisible" only when the server confirmed it, and a request without an answer comes to an end', async () => {
  for (const hide of [() => setPause(true), () => setMode('Nearby', /^Off/)]) {
    stored = { locationMode: 'nearby', sharingPaused: false };
    patchReply = () => new Promise(() => {});
    await open();
    jest.useFakeTimers();
    await hide();
    expect(screen.getByText(INVISIBLE_MODE_SAVING)).toBeTruthy();
    expect(screen.queryByText(INVISIBLE_MODE_NOTICE)).toBeNull();
    await act(async () => { await jest.advanceTimersByTimeAsync(30_000); });
    expect(screen.queryByText(INVISIBLE_MODE_SAVING)).toBeNull();
    expect(screen.queryByText(INVISIBLE_MODE_NOTICE)).toBeNull();
    expect(screen.getByTestId('location-pause-sharing-switch').props.value).toBe(false);
    expect(Alert.alert).toHaveBeenLastCalledWith('Change not confirmed', expect.any(String));
    jest.useRealTimers();
    patchReply = () => { stored = { locationMode: 'off', sharingPaused: true }; return answer({ ok: true }); };
    await hide();
    expect(screen.getByText(INVISIBLE_MODE_NOTICE)).toBeTruthy();
    await cleanup();
  }
});

it('a refusal, and a lost answer for a switch that decides nothing about being seen, go back to the old position', async () => {
  stored = { locationMode: 'nearby', sharingPaused: false, safeReturnEnabled: true };
  patchReply = () => answer({ message: 'no' }, 400);
  await open(); await setPause(true);
  expect(screen.getByTestId('location-pause-sharing-switch').props.value).toBe(false);
  patchReply = () => { stored = null; throw new TypeError('Network request failed'); };
  await act(async () => { fireEvent(screen.getByRole('switch', { name: 'Safe Return' }), 'valueChange', false); });
  expect(screen.getByRole('switch', { name: 'Safe Return' }).props.value).toBe(true);
  expect(screen.queryByText(PAUSE_UNKNOWN)).toBeNull();
  expect((Alert.alert as jest.Mock).mock.calls.map(call => call[0])).toEqual(['Save failed', 'Save failed']);
});

it('says nothing when nothing is in view again: no share runs, the change was refused, or sharing stays hidden', async () => {
  patchReply = () => answer({ ok: true, crewSharesInView: [] });
  await open(); await setPause(false);
  expect(screen.queryByText(AGAIN)).toBeNull(); expect(screen.queryByText(UNKNOWN)).toBeNull();
  await cleanup();
  patchReply = () => answer({ message: 'no' }, 400);
  await open(); await setPause(false);
  expect(screen.queryByText(UNKNOWN)).toBeNull();
  await cleanup();
  stored = { locationMode: 'off', sharingPaused: true }; patchReply = () => answer({ ok: true });
  await open(); await setPause(false);
  expect(screen.queryByText(UNKNOWN)).toBeNull();
});

it('pausing again takes the notice away', async () => {
  await open(); await setPause(false);
  expect(screen.getByText(AGAIN)).toBeTruthy();
  patchReply = () => answer({ ok: true });
  await setPause(true);
  expect(screen.queryByText(AGAIN)).toBeNull();
});

it('names a trip without a title, and every share there is', async () => {
  patchReply = () => answer({ ok: true, crewSharesInView: [share({ tripTitle: null }), share({ tripId: 'trip-2', tripTitle: 'Bohol' })] });
  await open(); await setPause(false);
  expect(screen.getAllByText(AGAIN).map(text => text.props.children)).toEqual([expect.stringContaining('on one of your trips'), expect.stringContaining('“Bohol”')]);
});

it('the line under the switch names what a pause does not stop', async () => {
  await open();
  const line = screen.getByText(PAUSE_SHARING_SUBTITLE).props.children as string;
  for (const left of ['Safe Return and its alerts', 'Find Your Circle', 'locations you send in a chat or share for a Rent a Buddy meeting', 'check-ins, arrivals and nearby checks that you make yourself']) expect(line).toContain(left);
  expect(line).not.toMatch(/all location sharing/);
});

it('a change made on Compass Preferences is there when the screen comes back', async () => {
  stored = { locationMode: 'nearby', sharingPaused: false };
  mockFocus.length = 0;
  await open();
  const pause = () => screen.getByTestId('location-pause-sharing-switch').props.value;
  expect(pause()).toBe(false);
  await act(async () => { mockFocus.at(-1)!(); }); // the first focus is the opening itself
  stored = { locationMode: 'nearby', sharingPaused: true }; // "Private" there
  await act(async () => { mockFocus.at(-1)!(); });
  expect(pause()).toBe(true);
  expect(calls).toEqual([]);
});
