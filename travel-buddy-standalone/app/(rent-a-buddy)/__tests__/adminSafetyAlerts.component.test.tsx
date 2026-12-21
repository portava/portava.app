/**
 * Rent-a-Buddy admin: the safety alerts screen and its card in the hub.
 *
 *   S1  an alert shows what was pressed, the words, both people, city and time;
 *   S2  a failed read is an error and never "No open alerts";
 *   S3  taking, closing with a note, and a colleague who was faster;
 *   S4  paging keeps what is there when the next page fails;
 *   S5  an alert held for more than an hour is marked, and every button says which alert it is about;
 *   S6  an answer for the tab just left does not fill the new one;
 *   S7  the open list is read again every minute while it is visible and the app
 *       is in front, as far down as it was read, and a failure keeps what is there;
 *   H1  the hub card counts, and a failed count never reads as none;
 *   F1  "escalate" does not promise that anybody is told;
 *   F2  an off-app case shows the Buddy, the bookings, the number and the words, and the administrator can suspend;
 *   F3  what could not be read is said to be unreadable, never "none";
 *   F4  an escalated flag has a tab and can still be decided;
 *   B1  the safety status of the administrator's own booking is not shown, and said so;
 *   R1  the private review note is shown to administrators.
 *
 * Run: pnpm --dir travel-buddy-standalone test:component
 */
import React from 'react';
import { Alert, AppState } from 'react-native';
import { act, render, fireEvent, waitFor, within } from '@testing-library/react-native';

const mockPush = jest.fn();
let mockFocused = true;
// NOTE: intentional stub — the screens only need a focus and a push.
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return {
    router: { push: (...a: unknown[]) => mockPush(...a), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
    useFocusEffect: (fn: () => void) => useEffect(() => (mockFocused ? fn() : undefined), [fn, mockFocused]),
  };
});
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentional stub — the role redirect is covered by useRequireAdmin's own tests.
const mockRequireAdmin = jest.fn(() => false);
jest.mock('../../../src/hooks/useRequireAdmin', () => ({ useRequireAdmin: () => mockRequireAdmin() }));
// NOTE: intentional stub — the flag's own reading is tested with the hook.
jest.mock('../../../src/hooks/useRentABuddyFlag', () => ({ useRentABuddyFlag: () => ({ enabled: true, loading: false }) }));

const mockGet = jest.fn();
const mockPatch = jest.fn();
const mockPost = jest.fn();
jest.mock('../../../src/services/adminApi.ts', () => ({
  ...jest.requireActual('../../../src/services/adminApi.ts'),
  adminGet: (path: string) => mockGet(path),
  adminPatch: (path: string, body: unknown) => mockPatch(path, body),
  adminPost: (path: string, body: unknown) => mockPost(path, body),
}));

import AdminSafetyAlerts from '../admin/safety-alerts';
import AdminHub from '../admin/index';
import AdminReviews from '../admin/reviews';
import AdminFlags from '../admin/flags';
import AdminBookings from '../admin/bookings';

const EVENTS = '/api/rent-a-buddy/admin/safety/events';
const alert = (id: string, over: Record<string, unknown> = {}) => ({
  id, booking_id: 'bk-12345678', event_type: 'feel_unsafe', event_status: 'open', metadata: {}, held_long: false,
  created_at: new Date(Date.now() - 5 * 60_000).toISOString(),
  reporter: { id: 'u-t', name: 'Tess', handle: 'tess', role: 'traveler' },
  other_person: { id: 'u-b', name: 'Bo', handle: 'bo', role: 'buddy' },
  booking: { id: 'bk-12345678', city: 'Testville', category: 'city', status: 'in_progress', zone: null, booking_date: '2026-12-20', start_time: '10:00:00', duration_h: 3 },
  history: [], ...over,
});
const page = (events: unknown[], next: string | null = null) => ({ ok: true, data: { events, total: events.length, next } });
const wait = { timeout: 5000 };

beforeEach(() => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  [mockGet, mockPatch, mockPost, mockPush].forEach((m) => m.mockReset());
  mockRequireAdmin.mockClear();
  mockFocused = true;
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

describe('safety alerts', () => {
  it('S1 shows what was pressed, the words, both people, city and time, and opens the profile to contact them', async () => {
    mockGet.mockResolvedValue(page([
      alert('e1', { event_type: 'end_early', metadata: { reason: 'Safety concern: he followed me' } }),
      alert('e2', { metadata: { details: 'Emergency button pressed from Safety Tools.' }, reporter: { id: 'u-b', name: 'Bo', handle: 'bo', role: 'buddy' }, other_person: null }),
      alert('e3', { event_type: 'emergency_phrase_triggered', metadata: { phrase: 'red balloon' } }),
    ]));
    const ui = await render(<AdminSafetyAlerts />);
    await ui.findByText('Ended the booking early for safety', {}, wait);
    expect(mockRequireAdmin).toHaveBeenCalled();
    expect(mockGet).toHaveBeenCalledWith(`${EVENTS}?status=open`);
    ui.getByText('“Safety concern: he followed me”');
    ui.getAllByText('Reported by: Tess (Traveller)');
    ui.getAllByText('Other person: Bo (Buddy)');
    ui.getAllByText(/Testville · 2026-12-20 · 10:00 local time · 3 h/);
    ui.getAllByText(/^5 min ago/);
    ui.getByText("The Buddy's emergency button");
    ui.getByText('Emergency phrase');
    expect(ui.queryByText(/red balloon/)).toBeNull();
    expect(ui.getAllByText('Urgent')).toHaveLength(2);
    await fireEvent.press(ui.getAllByLabelText('Contact Tess')[0]!);
    expect(mockPush).toHaveBeenCalledWith('/u/tess');
  });

  it.each([
    [{ ok: false, error: 'boom' }, "Couldn't load this list"],
    [{ ok: true, data: {} }, "Couldn't load this list"],
    [{ ok: false, error: 'forbidden' }, 'Admin only'],
  ])('S2 a failed read is an error, never the empty state (%j)', async (answer, title) => {
    mockGet.mockResolvedValue(answer);
    const ui = await render(<AdminSafetyAlerts />);
    expect(await ui.findByText(title, {}, wait)).toBeTruthy();
    expect(ui.queryByText('No open alerts')).toBeNull();
  });

  it('S2 an empty list says so', async () => {
    mockGet.mockResolvedValue(page([]));
    const ui = await render(<AdminSafetyAlerts />);
    expect(await ui.findByText('No open alerts', {}, wait)).toBeTruthy();
  });

  it('S3 takes an alert; a colleague who was faster is named by the server and the list is read again', async () => {
    mockGet.mockResolvedValue(page([alert('e1')]));
    mockPatch.mockResolvedValue({ ok: false, error: 'Another administrator changed this alert first.' });
    const ui = await render(<AdminSafetyAlerts />);
    await fireEvent.press(await ui.findByTestId('alert-take-e1', {}, wait));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledWith(`${EVENTS}/e1`, { action: 'take' }));
    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith("That didn't save", 'Another administrator changed this alert first.'));
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2));
  });

  it('S3 closes only with a note, and only the one who holds it', async () => {
    const held = (by_me: boolean) => [{ action: 'safety_alert_taken', by: 'Ada', by_me, note: null, at: '2026-12-18T10:00:00Z' }];
    mockGet.mockResolvedValue(page([
      alert('mine', { event_status: 'reviewing', history: held(true) }), alert('hers', { event_status: 'reviewing', history: held(false) }),
    ]));
    mockPatch.mockResolvedValue({ ok: true, data: { ok: true } });
    const ui = await render(<AdminSafetyAlerts />);
    await fireEvent.press(await ui.findByTestId('tab-reviewing', {}, wait));
    await fireEvent.press(await ui.findByTestId('alert-close-mine', {}, wait));
    expect(ui.queryByTestId('alert-close-hers')).toBeNull();
    ui.getByText(/^Taken by Ada/);
    await fireEvent.press(await ui.findByTestId('alert-save', {}, wait));
    expect(mockPatch).not.toHaveBeenCalled();
    await fireEvent.changeText(ui.getByTestId('alert-note'), ' Called her. She is safe. ');
    await waitFor(() => expect(ui.getByTestId('alert-save').props.accessibilityState.disabled).toBe(false));
    await fireEvent.press(ui.getByTestId('alert-save'));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledWith(`${EVENTS}/mine`, { action: 'resolve', note: 'Called her. She is safe.' }));
    await waitFor(() => expect(ui.queryByTestId('alert-save')).toBeNull());
  });

  it('S4 loads the next page, and a failure keeps the list and says that there is more', async () => {
    mockGet.mockResolvedValueOnce(page([alert('e1')], '0~x~y')).mockResolvedValueOnce({ ok: false, error: 'boom' }).mockResolvedValueOnce(page([alert('e2')]));
    const ui = await render(<AdminSafetyAlerts />);
    await fireEvent.press(await ui.findByTestId('alerts-more', {}, wait));
    await ui.findByText(/There are more than you see here/, {}, wait);
    ui.getByTestId('alert-e1');
    await fireEvent.press(ui.getByTestId('alerts-more'));
    await ui.findByTestId('alert-e2', {}, wait);
    ui.getByTestId('alert-e1');
    expect(ui.queryByTestId('alerts-more')).toBeNull();
    expect(mockGet).toHaveBeenLastCalledWith(`${EVENTS}?status=open&after=0~x~y`);
  });

  it('S5 marks an alert held for more than an hour, and names the kind and the person on every button', async () => {
    const taken = [{ action: 'safety_alert_taken', by: 'Ada', by_me: true, note: null, at: '2026-12-18T10:00:00Z' }];
    mockGet.mockResolvedValue(page([alert('e1', { event_status: 'reviewing', history: taken, held_long: true }), alert('e2', { event_status: 'reviewing', history: taken, event_type: 'end_early', reporter: null })]));
    const ui = await render(<AdminSafetyAlerts />);
    expect(within(await ui.findByTestId('alert-e1', {}, wait)).getByText('Held for more than an hour')).toBeTruthy();
    expect(within(ui.getByTestId('alert-e2')).queryByText('Held for more than an hour')).toBeNull();
    expect(ui.getByTestId('alert-close-e1').props.accessibilityLabel).toBe('Close with a note. "I feel unsafe", reported by Tess');
    expect(ui.getByTestId('alert-release-e2').props.accessibilityLabel).toBe('Put back in the open list. Ended the booking early for safety, reported by somebody without a name');
    const tabs = ui.getAllByRole('tab');
    expect(tabs.map((x) => [x.props.testID, x.props.accessibilityState.selected])).toEqual([['tab-open', true], ['tab-reviewing', false], ['tab-resolved', false]]);
    await fireEvent.press(ui.getByTestId('alert-close-e1'));
    await ui.findByText('"I feel unsafe", reported by Tess', {}, wait);
  });

  it('S6 an answer for the tab just left does not fill the new one', async () => {
    let late: (v: unknown) => void = () => {};
    mockGet.mockImplementation((path: string) => (path.includes('status=open')
      ? new Promise((ok) => { late = ok; }) : Promise.resolve(page([]))));
    const ui = await render(<AdminSafetyAlerts />);
    await fireEvent.press(ui.getByTestId('tab-resolved'));
    await ui.findByText('No closed alerts', {}, wait);
    await act(async () => { late(page([alert('e1')])); });
    expect(ui.queryByTestId('alert-e1')).toBeNull();
  });

  const minute = async () => { await act(async () => { await jest.advanceTimersByTimeAsync(60_000); }); };
  const settled = async () => { await act(async () => { await jest.advanceTimersByTimeAsync(0); }); };
  it('S7 reads the open list again every minute, as far down as it was read, and keeps it when that fails', async () => {
    jest.useFakeTimers();
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    const listen = jest.spyOn(AppState, 'addEventListener');
    const answer = (first: unknown[]) => mockGet.mockImplementation((path: string) => Promise.resolve(path.includes('after=') ? page([alert('e2')]) : page(first, 'cur')));
    answer([alert('e1')]);
    const ui = await render(<AdminSafetyAlerts />);
    await settled();
    await act(async () => { fireEvent.press(ui.getByTestId('alerts-more')); await jest.advanceTimersByTimeAsync(0); });
    ui.getByTestId('alert-e2');
    expect(mockGet).toHaveBeenCalledTimes(2);

    answer([alert('new')]);
    await minute();
    expect(mockGet).toHaveBeenCalledTimes(4);
    ui.getByTestId('alert-new'); ui.getByTestId('alert-e2');
    expect(ui.getByTestId('alerts-list').props.maintainVisibleContentPosition).toEqual({ minIndexForVisible: 0, autoscrollToTopThreshold: 40 });
    answer([alert('e1')]);
    await act(async () => { listen.mock.calls.filter(([name]) => name === 'change').at(-1)![1]('active'); await jest.advanceTimersByTimeAsync(0); });
    expect(mockGet).toHaveBeenCalledTimes(6); // back in front: at once
    ui.getByTestId('alert-e1'); ui.getByTestId('alert-e2');
    expect(ui.queryByText(/Loading safety alerts/)).toBeNull();

    mockGet.mockResolvedValue({ ok: false, error: 'boom' });
    await minute();
    ui.getByTestId('alert-e1'); ui.getByTestId('alert-e2');
    ui.getByText(/This list could not be read again\. It is from/);

    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
    const calls = mockGet.mock.calls.length;
    await minute();
    expect(mockGet).toHaveBeenCalledTimes(calls);
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });

    mockGet.mockResolvedValue({ ok: false, error: 'forbidden' });
    await minute();
    expect(ui.queryByTestId('alert-e1')).toBeNull();
    ui.getByText('Admin only');
    const last = mockGet.mock.calls.length;
    mockFocused = false;
    await ui.rerender(<AdminSafetyAlerts />);
    await minute();
    expect(mockGet).toHaveBeenCalledTimes(last);
  });

  it('S7 an old "No open alerts" does not survive a failed read', async () => {
    jest.useFakeTimers();
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    mockGet.mockResolvedValue(page([]));
    const ui = await render(<AdminSafetyAlerts />);
    await settled();
    ui.getByText('No open alerts');
    mockGet.mockResolvedValue({ ok: false, error: 'boom' });
    await minute();
    expect(ui.queryByText('No open alerts')).toBeNull();
    ui.getByText("Couldn't load this list");
  });
});

describe('the hub card', () => {
  it.each([
    [{ ok: true, data: { open: 3, urgent: 1, reviewing: 0, held_long: 0 } }, '3 open, 1 urgent'],
    [{ ok: true, data: { open: 0, urgent: 0, reviewing: 0, held_long: 0 } }, 'No open alerts'],
    [{ ok: true, data: { open: 2, urgent: 0, reviewing: 3, held_long: 0 } }, '2 open · 3 being handled'],
    [{ ok: true, data: { open: 0, urgent: 0, reviewing: 3, held_long: 1 } }, 'No open alerts · 3 being handled, 1 for more than an hour'],
    [{ ok: true, data: { open: 2, urgent: 0 } }, 'The open alerts could not be counted. Open the list.'],
    [{ ok: false, error: 'boom' }, 'The open alerts could not be counted. Open the list.'],
    [{ ok: true, data: {} }, 'The open alerts could not be counted. Open the list.'],
  ])('H1 %j', async (answer, sub) => {
    mockGet.mockResolvedValue(answer);
    const ui = await render(<AdminHub />);
    await ui.findByText(sub, {}, wait);
    expect(mockGet.mock.calls).toEqual([[`${EVENTS}/count`]]);
    expect(ui.getAllByRole('button').map((b) => b.props.accessibilityLabel).filter(Boolean)[0]).toBe(`Safety alerts. ${sub}`);
    await fireEvent.press(ui.getByText('Safety alerts'));
    expect(mockPush).toHaveBeenCalledWith('/(rent-a-buddy)/admin/safety-alerts');
  });
});

describe('review moderation', () => {
  it('R1 shows the private note, and on every review about the administrator the same sentence, which does not say whether there is one', async () => {
    const review = (id: string, over: object) => ({ id, booking_id: 'bk-12345678', role: 'traveler', rating: 2, body: 'Fine', moderation_status: 'pending_moderation', is_public: false, created_at: '2026-12-18T10:00:00Z', ...over });
    mockGet.mockResolvedValue({ ok: true, data: { total: 2, reviews: [
      review('r1', { private_notes: [{ note: 'He asked for my room number', created_at: '2026-12-18T10:00:00Z' }] }),
      review('r2', { private_notes: [], about_you: true }),
    ] } });
    const ui = await render(<AdminReviews />);
    await ui.findByText('Private note, only for administrators: “He asked for my room number”', {}, wait);
    expect(ui.getAllByText('This review is about you. If it has a private note, only other administrators see it.')).toHaveLength(1);
  });
});

describe('other administrator screens', () => {
  it('F1 says that escalating tells nobody', async () => {
    mockGet.mockResolvedValue({ ok: true, data: { total: 1, flags: [{ id: 'f1', category: 'harassment', severity: 'high', status: 'open', createdAt: '2026-12-18T10:00:00Z', sourceType: 'report' }] } });
    const ui = await render(<AdminFlags />);
    await fireEvent.press(await ui.findByText(/^Escalate/, {}, wait));
    await ui.findByText(/It does not send a message to anybody/, {}, wait);
    expect(ui.queryByText(/forwards/)).toBeNull();
  });

  const offApp = (over: object = {}) => ({ id: 'f2', category: 'off_app_solicitation', severity: 'high', status: 'open', createdAt: '2026-12-19T10:00:00Z', sourceType: 'message', bookingId: 'bk-aaaaaaaa', flaggedUserId: 'user-1',
    matchedTextExcerpt: 'first words', offApp: { buddy: { id: 'profile-1', name: 'Synthetic Buddy', city: 'Testville', status: 'active', adminStatus: 'active' }, count: 23,
      messages: [{ bookingId: 'bk-bbbbbbbb', excerpt: 'my whatsapp is 555', at: '2026-12-19T10:00:00Z' }, { bookingId: 'bk-aaaaaaaa', excerpt: 'pay me directly', at: '2026-12-18T10:00:00Z' }] }, ...over });
  const flags = (...list: object[]) => ({ ok: true, data: { total: list.length, flags: list } });

  it('F2 shows the Buddy, the bookings, the number and the words, and suspends with the step that exists', async () => {
    mockGet.mockResolvedValue(flags(offApp()));
    mockPost.mockResolvedValue({ ok: true, data: {} });
    const ui = await render(<AdminFlags />);
    await ui.findByText('Buddy: Synthetic Buddy, Testville · active', {}, wait);
    expect(ui.getByText('23 messages with such words, the newest 2 are shown')).toBeTruthy();
    expect(ui.getByText(/^“my whatsapp is 555” · .*2026.* · booking bk-bbbbb…$/)).toBeTruthy();
    expect(ui.getByText(/^“pay me directly” · .* · booking bk-aaaaa…$/)).toBeTruthy();
    await fireEvent.press(ui.getByText('Suspend Buddy'));
    await ui.findByText(/^The Buddy profile is suspended at once/, {}, wait);
    expect(mockPost).not.toHaveBeenCalled();
    await fireEvent.changeText(ui.getByPlaceholderText('Admin notes (optional)'), 'three bookings');
    mockGet.mockResolvedValue(flags(offApp({ offApp: { ...offApp().offApp, buddy: { ...offApp().offApp.buddy, status: 'suspended' } } })));
    await fireEvent.press(ui.getAllByText('Suspend Buddy').at(-1)!);
    await ui.findByText('Buddy: Synthetic Buddy, Testville · suspended', {}, wait);
    expect(mockPost.mock.calls).toEqual([['/api/rent-a-buddy/admin/buddies/profile-1/suspend', { reason: 'three bookings' }]]);
    expect(ui.queryByText('Suspend Buddy')).toBeNull();
    await fireEvent.press(ui.getByText('Dismiss'));
    await fireEvent.press((await ui.findAllByText('Dismiss', {}, wait)).at(-1)!);
    await waitFor(() => expect(mockPost.mock.calls[1]).toEqual(['/api/rent-a-buddy/admin/safety/flags/f2/dismiss', { notes: null }]), wait);
  });

  it('F3 a failed read is never "No open flags", and unreadable messages are never none', async () => {
    mockGet.mockResolvedValue({ ok: false, error: 'HTTP 500' });
    const ui = await render(<AdminFlags />);
    await ui.findByText('The flags could not be read. There may be some that wait for you.', {}, wait);
    expect(ui.queryByText('No open flags.')).toBeNull();
    mockGet.mockResolvedValue(flags(offApp({ offApp: { buddy: null, count: null, messages: null } })));
    await fireEvent.press(ui.getByText('Try again'));
    await ui.findByText('The messages could not be read. Pull down to try again.', {}, wait);
    expect(ui.getByText('The Buddy profile could not be read, or it is gone.')).toBeTruthy();
    expect(ui.queryByText(/could not be read\. There may be/)).toBeNull();
    expect(ui.queryByText('Suspend Buddy')).toBeNull();
    mockGet.mockResolvedValue(flags());
    await fireEvent.press(ui.getByText('dismissed'));
    await ui.findByText('No dismissed flags.', {}, wait);
  });

  it('F4 an escalated flag has its own tab and can still be decided', async () => {
    mockGet.mockImplementation(async (path: string) => flags(...(path.includes('status=escalated') ? [offApp({ status: 'escalated' })] : [])));
    const ui = await render(<AdminFlags />);
    await ui.findByText('No open flags.', {}, wait);
    await fireEvent.press(ui.getByText('escalated'));
    await ui.findByText('Buddy: Synthetic Buddy, Testville · active', {}, wait);
    for (const button of ['Suspend Buddy', 'Confirm', 'Dismiss']) expect(ui.getByText(button)).toBeTruthy();
    expect(ui.queryByText('Escalate')).toBeNull();
  });

  it('B1 says that the safety status of the own booking is not shown', async () => {
    const booking = (id: string, over: object) => ({ id, status: 'confirmed', city: 'Testville', category: 'city', bookingDate: '2026-12-20', totalUsd: 10, cashBalanceUsd: 0, createdAt: '2026-12-18T10:00:00Z', buddyId: 'b', travelerId: 't', ...over });
    mockGet.mockResolvedValue({ ok: true, data: { total: 1, bookings: [booking('own-12345', { safetyStatus: null, safetyStatusHidden: true })] } });
    const ui = await render(<AdminBookings />);
    await fireEvent.press(await ui.findByText('Testville · city', {}, wait));
    await ui.findByText(/^Not shown, whatever it is/, {}, wait);
  });
});
