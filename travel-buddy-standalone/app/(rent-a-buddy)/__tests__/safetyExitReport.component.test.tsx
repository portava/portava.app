/**
 * The safety exit when the session ends but the person's report is not stored.
 *
 * The server answers 500 `report_not_stored`, or 409 with `reportStored: false` when the session was over before.
 * The app tries once more by itself. If that fails too, the person reads that the session IS over and the report is
 * missing, and can send it again; never "Could not end". With the report stored, a 409 is a success.
 *
 * The service is the real one; only `fetch` is replaced.
 *
 * Run: pnpm --dir travel-buddy-standalone test:component
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, render, fireEvent, screen } from '@testing-library/react-native';

const mockReplace = jest.fn();
// NOTE: intentional stub — only replace/push/back and the booking id param are read.
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: (...a: unknown[]) => mockReplace(...a), canGoBack: () => true },
  useLocalSearchParams: () => ({ bookingId: 'bk-1' }),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/hooks/useBottomInset', () => ({
  ...jest.requireActual('../../../src/hooks/useBottomInset'),
  useStickyBarInset: () => ({ inset: 100, onBarLayout: () => {} }),
}));
jest.mock('../../../src/services/safeReturn', () => ({
  ...jest.requireActual('../../../src/services/safeReturn'),
  getActiveSession: jest.fn().mockResolvedValue({ session: null }),
}));
jest.mock('../../../src/services/adminApi.ts', () => ({
  ...jest.requireActual('../../../src/services/adminApi.ts'),
  freshToken: async () => 'synthetic',
}));

const mockCurrent = jest.fn(() => true);
jest.mock('../../../src/services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../../src/services/messagingOwnerRequest.ts'),
  captureMessagingOwnerRequest: () => ({isCurrent: mockCurrent}),
}));
import { feelUnsafe, triggerEmergencyPhrase, endBookingEarly } from '../../../src/services/rentABuddy';
import RentABuddyActive from '../active';
import BuddySafetyTools from '../buddy-dashboard/safety';

const BOOKING = {
  id: 'bk-1', buddyId: 'bp', travelerId: 't', packageId: null, tripId: null, bookingDate: '2026-10-10', startTime: '10:00', durationH: 2,
  groupSize: 1, city: 'Testville', category: 'city', notes: null, totalUsd: 60, status: 'in_progress', cancelledAt: null, confirmedAt: null,
  completedAt: null, createdAt: '', updatedAt: '', routePlan: [], telegraphThreadId: null,
};
type Answer = [number, object];
const LOST: Answer = [500, { error: 'report_not_stored', status: 'completed' }];
const STORED: Answer = [200, { ok: true, status: 'completed' }];
let exits: Answer[];
let reasons: string[];
const originalFetch = global.fetch;
const alerts = () => (Alert.alert as jest.Mock).mock.calls as Array<[string, string, Array<{ text: string; onPress?: () => void }>]>;

beforeEach(() => {
  jest.useFakeTimers();
  mockReplace.mockReset();
  mockCurrent.mockReturnValue(true);
  exits = []; reasons = [];
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  global.fetch = (async (url: string, init?: RequestInit) => {
    let [status, body]: Answer = [200, { booking: BOOKING, requests: [BOOKING], prompt: 'Are you okay?', options: [{ id: 'end_booking', label: 'End the session' }] }];
    if (url.endsWith('/safety/end-early')) { reasons.push(JSON.parse(String(init!.body)).reason); [status, body] = exits.shift()!; }
    return { ok: status < 300, status, json: async () => body };
  }) as any;
});
afterEach(() => { global.fetch = originalFetch; jest.useRealTimers(); jest.restoreAllMocks(); });
const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

it.each<[string, Answer[], object]>([
  ['stored at once', [STORED], { ok: true }],
  ['stored by the second try', [LOST, STORED], { ok: true }],
  ['stored, the session was over before', [[409, { error: 'invalid_transition', reportStored: true }]], { ok: true }],
  ['stored by the second try, the session was over before', [[409, { error: 'invalid_transition', reportStored: false }], [409, { error: 'invalid_transition', reportStored: true }]], { ok: true }],
  ['not stored twice', [LOST, LOST], { ok: false, error: 'report_not_stored' }],
  ['not stored twice, the session was over before', [[409, { error: 'invalid_transition', reportStored: false }], [409, { error: 'invalid_transition', reportStored: false }]], { ok: false, error: 'report_not_stored' }],
  ['any other refusal is not repeated', [[409, { error: 'invalid_transition' }]], { ok: false, error: 'invalid_transition' }],
])('the report is %s', async (_name, answers, expected) => {
  exits = [...answers];
  const result = endBookingEarly('bk-1', 'he followed me');
  await pass(1500);
  expect(await result).toMatchObject(expected);
  expect(reasons).toEqual(answers.map(() => 'he followed me'));
});

it('the traveller reads that the session is over and can send the report again', async () => {
  exits = [LOST, LOST, STORED];
  await render(<RentABuddyActive />);
  await pass(0);
  await act(async () => { fireEvent.press(screen.getByTestId('active-emergency-phrase')); await jest.advanceTimersByTimeAsync(0); });
  await act(async () => { fireEvent.press(screen.getByTestId('phrase-option-end_booking')); await jest.advanceTimersByTimeAsync(1500); });
  const [title, text, buttons] = alerts().at(-1)!;
  expect(title).toBe('Session ended, report not sent');
  expect(text).toMatch(/has not reached our safety team/);
  expect(mockReplace).not.toHaveBeenCalled();
  await act(async () => { buttons.find((b) => b.text === 'Send it again')!.onPress!(); await jest.advanceTimersByTimeAsync(0); });
  expect(alerts().at(-1)![0]).toBe('Session ended');
  expect(reasons).toEqual(Array(3).fill('emergency_phrase'));
  expect(mockReplace).toHaveBeenCalledTimes(1);
});

it('the Buddy reads the same, and the second try carries the same words', async () => {
  exits = [LOST, LOST, STORED];
  await render(<BuddySafetyTools />);
  await pass(0);
  await fireEvent.press(screen.getByLabelText('End booking early'));
  await fireEvent.press(screen.getByText('I feel unsafe'));
  await fireEvent.changeText(screen.getAllByPlaceholderText(/Add any additional details/).at(-1)!, 'he followed me');
  await act(async () => { fireEvent.press(screen.getByText('End booking now')); await jest.advanceTimersByTimeAsync(1500); });
  const [title, , buttons] = alerts().at(-1)!;
  expect(title).toBe('Booking ended, report not sent');
  await act(async () => { buttons.find((b) => b.text === 'Send it again')!.onPress!(); await jest.advanceTimersByTimeAsync(0); });
  expect(alerts().at(-1)![0]).toBe('Booking ended early');
  expect(new Set(reasons).size).toBe(1);
  expect(reasons[2]).toMatch(/he followed me$/);
});

const unchecked: Answer = [503, { error:'degraded_unavailable', reason:'sign_in_unchecked', retryable:true }];

it.each([
  ['alert', () => feelUnsafe('bk-1')],
  ['phrase', () => triggerEmergencyPhrase('bk-1')],
  ['exit', () => endBookingEarly('bk-1', 'unsafe_behavior')],
] as const)('retries the %s once with the same request only after a pre-action sign-in failure', async (_, send) => {
  const sendMock = jest.fn().mockResolvedValue({ok:false, status:503, json:async () => unchecked[1]});
  global.fetch = sendMock;
  const pending = send();
  await pass(2000);
  expect(await pending).toMatchObject({ok:false});
  expect(sendMock).toHaveBeenCalledTimes(2);
  expect(sendMock.mock.calls[0]).toEqual(sendMock.mock.calls[1]);
});

it('recovers when the second sign-in succeeds', async () => {
  exits = [unchecked, STORED];
  const pending = endBookingEarly('bk-1', 'unsafe_behavior');
  await pass(500);
  expect(await pending).toMatchObject({ok:true});
  expect(reasons).toHaveLength(2);
});

it('does not repeat an ambiguous 503', async () => {
  exits = [[503, {error:'degraded_unavailable', retryable:true}], STORED];
  const pending = endBookingEarly('bk-1', 'unsafe_behavior');
  await pass(2000);
  expect(await pending).toMatchObject({ok:false});
  expect(reasons).toHaveLength(1);
});

it('cancels the retry after sign-out', async () => {
  exits = [unchecked, STORED];
  const pending = endBookingEarly('bk-1', 'unsafe_behavior');
  await pass(100);
  mockCurrent.mockReturnValue(false);
  await pass(500);
  expect(await pending).toMatchObject({ok:false});
  expect(reasons).toHaveLength(1);
});

it('keeps a confirmed exit when the report retry has no clear answer', async () => {
  exits = [LOST, [503, {error:'degraded_unavailable'}]];
  const result = endBookingEarly('bk-1', 'unsafe_behavior');
  await pass(1500);
  expect(await result).toEqual({ok:false, error:'exit_report_unconfirmed'});
  expect(reasons).toHaveLength(2);
});

it('does not send a report from a replacement account', async () => {
  exits = [LOST, STORED];
  const result = endBookingEarly('bk-1', 'unsafe_behavior');
  await pass(100);
  mockCurrent.mockReturnValue(false);
  await pass(1500);
  expect(await result).toMatchObject({ok:false, error:'report_not_stored'});
  expect(reasons).toHaveLength(1);
});
