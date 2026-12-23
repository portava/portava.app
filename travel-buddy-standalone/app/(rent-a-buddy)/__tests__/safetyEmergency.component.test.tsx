/**
 * The emergency alert of the Buddy's Safety Tools when Portava is slow: the person sees at once that it is on its way, can
 * call emergency services at that moment, never waits longer than a moment for the booking, and never sends it twice
 * without being told, not even after leaving the screen. The service is the real one; only `fetch` is replaced.
 */
import React from 'react';
import { Alert, AppState, Linking } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

let mockFocused = true;
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useFocusEffect: (fn: () => void | (() => void)) => require('react').useEffect(() => (mockFocused ? fn() : undefined), [fn, mockFocused]),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/services/adminApi.ts', () => ({ ...jest.requireActual('../../../src/services/adminApi.ts'), freshToken: () => mockToken() }));
let mockToken: () => Promise<string | null>;

import Safety from '../buddy-dashboard/safety';
import { whoAndWhen } from '../../../src/services/rentABuddySafetyBooking';
import { alertTime } from '../../../src/components/rentabuddy/emergencyAlerts';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope';

type Button = { text: string; onPress?: () => void };
const BOOKING = { id: 'bk-1', status: 'in_progress', bookingDate: '2026-10-10', startTime: '10:00:00', durationH: 8, startedAt: '2026-10-10T10:00:00.000Z', completedAt: null, updatedAt: '2026-10-10T10:00:00.000Z', travelerId: 't-1', travelerName: 'Tess' };
const never = () => new Promise<never>(() => {});
const reply = (status: number, body: unknown) => ({ ok: status < 400, status, headers: new Headers(), json: async () => body });
let read: (n: number) => Promise<unknown>, change: () => Promise<unknown>, posts: string[], reads: number;
const originalFetch = global.fetch;
const alerts = () => (Alert.alert as jest.Mock).mock.calls as Array<[string, string, Button[] | undefined]>;
const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const choose = async (text: string, dialog = alerts().at(-1)!) => { await act(async () => { dialog[2]!.find((b) => b.text === text)!.onPress!(); await jest.advanceTimersByTimeAsync(0); }); };
const emergency = () => fireEvent.press(screen.getByLabelText('Emergency button'));

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-10-10T10:30:00.000Z') }); // the session is running, and still when the tests let hours pass
  posts = []; reads = 0; mockFocused = true; mockToken = async () => 'synthetic';
  read = never; change = async () => reply(200, { ok: true });
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
  global.fetch = ((url: string, init?: RequestInit) => { if ((init?.method ?? 'GET') === 'GET') { reads += 1; return read(reads); } posts.push(`${url}#${JSON.parse(String(init!.body)).bookingId}`); return change(); }) as never;
});
afterEach(() => { global.fetch = originalFetch; jest.restoreAllMocks(); jest.useRealTimers(); });

it('shows at once that the alert is on its way, with the call to emergency services, and sends it without a booking after a moment', async () => {
  let late!: (r: unknown) => void;
  read = () => new Promise((yes) => { late = yes; });
  await render(<Safety />); await pass(0);
  await emergency();
  await choose('Notify safety team');
  expect(screen.getByText('Checking your booking, then sending your alert…')).toBeTruthy();
  expect(screen.getByTestId('emergency-call')).toBeEnabled();
  expect(screen.getByLabelText('Emergency button')).toBeEnabled();
  await pass(1_400);
  expect(posts).toEqual([]);
  await pass(100);
  expect(posts).toEqual([expect.stringMatching(/rent-a-buddy\/safety\/alert#null$/)]);
  expect(alerts()).toHaveLength(2);
  expect(alerts()[1]![1]).toBe('Our safety team has your alert. It names you, but no booking, because we could not check your bookings just now. We cannot say when they will read it. If you are in danger, call local emergency services now.');
  await choose('Call emergency services');
  expect(Linking.openURL).toHaveBeenCalledWith('tel:112');
  // It is sent once: an answer that comes now sends nothing more.
  await act(async () => { late(reply(200, { requests: [BOOKING] })); });
  await pass(20_000);
  expect(posts).toHaveLength(1);
});

it('a list of bookings that the server could not read is not "no session", and the alert goes out', async () => {
  read = async () => reply(500, { error: 'db_error' });
  await render(<Safety />); await pass(0);
  await emergency();
  await choose('Notify safety team');
  await pass(100);
  expect(alerts().at(-1)!.slice(0, 2)).toEqual(['Safety team notified', expect.stringMatching(/no booking, because we could not check.*emergency services/)]);
  expect(posts).toEqual([expect.stringMatching(/rent-a-buddy\/safety\/alert#null$/)]);
});

it('does not wait for a first read that hangs', async () => {
  read = (n) => (n === 1 ? never() : Promise.resolve(reply(200, { requests: [BOOKING] })));
  await render(<Safety />); await pass(0);
  await emergency();
  await choose('Notify safety team');
  await pass(100);
  expect(posts).toEqual([expect.stringMatching(/rent-a-buddy\/safety\/alert#bk-1$/)]);
  expect(alerts().at(-1)![0]).toBe('Safety team notified');
  expect(screen.queryByTestId('emergency-strip')).toBeNull();
});

it('a read that fails at once does not take away what the read before it still brings', async () => {
  let late!: (r: unknown) => void;
  read = (n) => (n === 1 ? new Promise((yes) => { late = yes; }) : Promise.resolve(reply(500, { error: 'db_error' })));
  await render(<Safety />); await pass(0);
  await emergency(); await choose('Notify safety team');
  await pass(700);
  expect(posts).toEqual([]);
  await act(async () => { late(reply(200, { requests: [BOOKING] })); await jest.advanceTimersByTimeAsync(0); });
  expect(posts).toEqual([expect.stringMatching(/safety\/alert#bk-1$/)]);
});

it('a second press never sends a second alert without saying so', async () => {
  read = async () => reply(200, { requests: [BOOKING] });
  await render(<Safety />); await pass(0);
  await emergency(); await emergency();
  const [first, second] = alerts();
  change = never;
  await choose('Notify safety team', first);
  await choose('Notify safety team', second);
  await emergency();
  await pass(5_000);
  expect(posts).toHaveLength(1);
  await pass(10_000);
  expect(alerts().at(-1)![0]).toBe('No reply yet');
  change = async () => reply(200, { ok: true });
  await emergency();
  expect(alerts().at(-1)![1]).toMatch(/Your last alert may have arrived/);
  await choose('Notify safety team');
  await pass(100);
  await emergency();
  expect(alerts().at(-1)![1]).toMatch(/already has your alert/);
  expect(posts).toHaveLength(2);
  // An old dialog that is still open asks again instead of sending.
  await choose('Notify safety team', second);
  expect(alerts().at(-1)![1]).toMatch(/already has your alert/);
  expect(posts).toHaveLength(2);
});

it.each([['Flag unpaid cash balance', 'Flagging the unpaid balance…'], ['Flag unapproved extra guest', 'Reporting the extra guest…']])('%s shows that it is working, and the other actions wait', async (label, text) => {
  await render(<Safety />); await pass(0);
  await fireEvent.press(screen.getByLabelText(label));
  const dialog = alerts().at(-1)!;
  await choose('Flag it');
  expect(screen.getByText(text)).toBeTruthy();
  for (const name of ['End booking early', 'Report traveller', 'Flag unpaid cash balance', 'Flag unapproved extra guest']) expect(screen.getByLabelText(name)).toBeDisabled();
  expect(screen.getByLabelText('Emergency button')).toBeEnabled();
  await choose('Flag it', dialog);
  await pass(15_000);
  expect(alerts()).toHaveLength(2);
  expect(alerts()[1]![0]).toBe('Could not load your booking');
  expect(screen.queryByTestId('safety-working')).toBeNull();
  expect(screen.getByLabelText(label)).toBeEnabled();
});

it.each([['Report traveller', 'Submit report', 'Sending your report…'], ['End booking early', 'End booking now', 'Ending the booking…']])('%s shows that it is working', async (label, confirm, text) => {
  await render(<Safety />); await pass(0);
  await fireEvent.press(screen.getByLabelText(label));
  await fireEvent.press(screen.getAllByText(/unsafe|safety|behaviou?r/i).at(-1)!);
  await act(async () => { fireEvent.press(screen.getByText(confirm)); await jest.advanceTimersByTimeAsync(0); });
  expect(screen.getByText(text)).toBeTruthy();
  expect(screen.getByLabelText(label)).toBeDisabled();
});

describe('after leaving Safety Tools and coming back', () => {
  /** The strip, or null. */
  const strip = () => (screen.queryByTestId('emergency-strip') ? screen.getByRole('alert').props.children as string : null);
  const comeBack = async () => { await screen.unmount(); await render(<Safety />); await pass(0); };
  const start = async () => { await render(<Safety />); await pass(0); await emergency(); await choose('Notify safety team'); };
  let bookings: unknown[], at: number;
  beforeEach(() => { bookings = [BOOKING]; at = Date.now(); read = async () => reply(200, { requests: bookings }); setDiscoveryViewerFromSession('me'); });
  afterEach(() => setDiscoveryViewerFromSession(null));

  it('an alert that is still on its way is shown, and another one goes out only after the person was told', async () => {
    change = never;
    await start();
    await pass(3_000);
    await comeBack();
    expect(strip()).toBe('Sending an alert to our safety team…');
    await fireEvent.press(screen.getByTestId('emergency-call'));
    expect(Linking.openURL).toHaveBeenCalledWith('tel:112');
    await emergency();
    expect(alerts().at(-1)![1]).toContain(`Your alert of ${alertTime(at)} is on its way`);
    expect(posts).toHaveLength(1);
    await choose('Notify safety team');
    expect(posts).toHaveLength(2);
    // The first one ends without an answer while the second is open; then the second one too.
    await pass(7_000);
    expect(strip()).toBe('Sending an alert to our safety team…');
    await pass(3_000);
    expect(strip()).toMatch(/^Portava did not answer/);
  });

  it.each([
    ['sent', () => reply(200, { ok: true }), /^Our safety team got your alert of /, /already has your alert of .* another one\?$/],
    ['without an answer', () => reply(504, {}), /^Your alert of .*: Portava did not answer/, /Your last alert may have arrived\. You sent it at /],
    ['refused', () => reply(403, { error: 'forbidden' }), /^Your alert of .*: /, /Do you also want to notify our safety team\?$/],
  ])('an alert %s is shown with its time, and the question says so', async (_, answer, shown, asked) => {
    change = async () => answer();
    await start();
    await pass(60_000);
    await comeBack();
    expect(strip()).toMatch(shown);
    expect(strip()).toContain(alertTime(at));
    await emergency();
    expect(alerts().at(-1)![1]).toMatch(asked);
    await choose('Notify safety team');
    await pass(0);
    // One for each press: there is one route, and nothing goes out a second time by itself.
    expect(posts).toHaveLength(2);
  });

  it('an answer that comes while the screen is closed is known when it opens again', async () => {
    let yes!: (r: unknown) => void;
    change = () => new Promise((done) => { yes = done; });
    await start();
    await screen.unmount();
    await act(async () => { yes(reply(200, { ok: true })); });
    await render(<Safety />); await pass(0);
    expect(strip()).toMatch(/^Our safety team got your alert of /);
  });

  it('an alert about one booking is not said to be about the next one', async () => {
    await start();
    bookings = [{ ...BOOKING, id: 'bk-2' }];
    await comeBack();
    expect(strip()).toBeNull();
    await emergency();
    expect(alerts().at(-1)![1]).toMatch(/Do you also want to notify our safety team\?$/);
  });

  it('while the booking is not known, an alert is not said to be about it', async () => {
    await start();
    expect(alerts().at(-1)![0]).toBe('Safety team notified');
    let list!: (r: unknown) => void;
    read = () => new Promise((yes) => { list = yes; });
    await pass(3 * 3_600_000);
    await comeBack();
    expect(strip()).toBe(`You sent an alert at ${alertTime(at)}, and our safety team got it. It may have been about an earlier booking.`);
    await emergency();
    expect(alerts().at(-1)![1]).not.toMatch(/already has/);
    expect(alerts().at(-1)![1]).toContain(`You sent an alert at ${alertTime(at)}. It may have been about an earlier booking. Do you want to send one now?`);
    // It is the same booking after all.
    await act(async () => { list(reply(200, { requests: [BOOKING] })); });
    expect(strip()).toBe(`Our safety team got your alert of ${alertTime(at)}.`);
    await emergency();
    expect(alerts().at(-1)![1]).toMatch(/already has your alert/);
  });

  it.each([['there is no live booking now', async () => reply(200, { requests: [] })], ['the bookings cannot be read', async () => reply(500, { error: 'db_error' })]])('%s: an alert is not said to be about this one', async (_, answer) => {
    await start();
    read = answer;
    await comeBack();
    expect(strip()).toMatch(/It may have been about an earlier booking\.$/);
    await emergency();
    expect(alerts().at(-1)![1]).not.toMatch(/already has/);
    expect(alerts().at(-1)![1]).toMatch(/It may have been about an earlier booking\. Do you want to send one now\?$/);
  });

  it('an alert without an answer, while the booking is not known, may have been about an earlier one', async () => {
    change = async () => reply(504, {});
    await start();
    read = never;
    await comeBack();
    expect(strip()).toMatch(/^Your alert of .*Portava did not answer.*It may have been about an earlier booking\.$/);
    await emergency();
    expect(alerts().at(-1)![1]).toMatch(/Your last alert may have arrived\. .*It may have been about an earlier booking\./);
  });

  it.each([500, 503])('an error of the server (%i) may have come after the alert was stored, so it is not called "not sent"', async (status) => {
    change = async () => reply(status, { error: 'db_error' });
    await start();
    expect(alerts().at(-1)!.slice(0, 2)).toEqual(['Your alert may not have arrived', expect.stringMatching(/may or may not have arrived.*emergency services/)]);
    expect(alerts().at(-1)![2]!.map((b) => b.text)).toContain('Call emergency services');
    expect(strip()).toMatch(/may or may not have arrived/);
    await emergency();
    expect(alerts().at(-1)![1]).toMatch(/Your last alert may have arrived\. .*Portava did not confirm it\./);
  });

  it.each([
    ['arrived', () => reply(200, { ok: true })], ['got no answer', () => reply(504, {})], ['met an error', () => reply(500, { error: 'db_error' })], ['was refused', () => reply(403, { error: 'forbidden' })],
  ])('an alert that %s after the account changed: the next account is told nothing', async (_, answer) => {
    let yes!: (r: unknown) => void;
    change = () => new Promise((done) => { yes = done; });
    await start();
    expect(posts).toHaveLength(1);
    const told = alerts().length;
    await act(async () => { setDiscoveryViewerFromSession('somebody-else'); });
    await act(async () => { yes(answer()); });
    await pass(100);
    expect(alerts()).toHaveLength(told);
    expect(strip()).toBeNull();
  });

  it.each([
    ['the server refused it', 401, { error: 'unauthenticated' }], ['it arrived', 200, { ok: true }], ['the server met an error', 500, { error: 'db_error' }], ['there was no answer', 504, {}],
  ])('the login of the person ended while the alert was sent, %s: the phone is not silent and offers the call', async (_, status, body) => {
    await render(<Safety />); await pass(0);
    // The refresh of the token is refused: the login is gone, and the request goes out without a token.
    mockToken = async () => { await new Promise((ok) => setTimeout(ok, 300)); setDiscoveryViewerFromSession(null); return null; };
    change = async () => reply(status, body);
    await emergency(); await choose('Notify safety team');
    await pass(20_000);
    expect(posts).toHaveLength(1);
    expect(alerts()).toHaveLength(2);
    expect(alerts()[1]!.slice(0, 2)).toEqual(['You are signed out', 'If you are in danger, call local emergency services now.']);
    await choose('Call emergency services');
    expect(Linking.openURL).toHaveBeenCalledWith('tel:112');
    expect(screen.getByLabelText('Emergency button')).toBeEnabled();
  });

  it('a login that is renewed while the alert is sent changes nothing', async () => {
    await render(<Safety />); await pass(0);
    mockToken = async () => { await new Promise((ok) => setTimeout(ok, 300)); setDiscoveryViewerFromSession('me'); return 'renewed'; };
    await emergency(); await choose('Notify safety team');
    await pass(400);
    expect(alerts().at(-1)![0]).toBe('Safety team notified');
  });

  it('signed out before the alert went out: it says that nothing was sent', async () => {
    read = never;
    await render(<Safety />); await pass(0);
    await emergency(); await choose('Notify safety team');
    await act(async () => { setDiscoveryViewerFromSession(null); });
    await pass(1_500);
    expect(posts).toEqual([]);
    expect(alerts().at(-1)![1]).toBe('Nothing was sent, because you are signed out. If you are in danger, call local emergency services now.');
    expect(alerts().at(-1)![2]!.map((b) => b.text)).toContain('Call emergency services');
  });

  it('signed out while the screen was closed: the answer still says how to get help', async () => {
    let yes!: (r: unknown) => void;
    change = () => new Promise((done) => { yes = done; });
    await start();
    await screen.unmount();
    await act(async () => { setDiscoveryViewerFromSession(null); yes(reply(200, { ok: true })); });
    expect(alerts().at(-1)![0]).toBe('You are signed out');
  });

  it('another account learns nothing of it, and an alert that was not sent yet is not sent as that account', async () => {
    let late!: (r: unknown) => void;
    await start();
    expect(posts).toHaveLength(1);
    read = () => new Promise((yes) => { late = yes; });
    await comeBack();
    await emergency(); await choose('Notify safety team');
    await act(async () => { setDiscoveryViewerFromSession('somebody-else'); });
    expect(strip()).toBeNull();
    await act(async () => { late(reply(200, { requests: [BOOKING] })); });
    expect(posts).toHaveLength(1);
    expect(alerts().at(-1)![1]).toMatch(/^Nothing was sent, because the account on this phone changed/);
    await comeBack();
    expect(strip()).toBeNull();
    await emergency();
    expect(alerts().at(-1)![1]).toMatch(/Do you also want to notify our safety team\?$/);
    await act(async () => { setDiscoveryViewerFromSession('me'); });
    await comeBack();
    expect(strip()).toBeNull();
  });

  describe('the screen stays open until the next booking', () => {
    const NEXT = { ...BOOKING, id: 'bk-2' };
    /** The phone sleeps: hours pass, and no timer of the app runs. */
    const sleep = async () => { await act(async () => { jest.setSystemTime(Date.now() + 3 * 3_600_000); }); };
    let front: Array<(state: string) => void>;
    beforeEach(() => {
      front = [];
      jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, fn: (s: string) => void) => { front.push(fn); return { remove: () => { front = front.filter((f) => f !== fn); } }; }) as never);
    });

    it('the next booking is known without closing the screen', async () => {
      await start();
      bookings = [NEXT];
      await pass(3 * 3_600_000);
      await emergency();
      expect(alerts().at(-1)![1]).toMatch(/Do you also want to notify our safety team\?$/);
      await choose('Notify safety team');
      expect(posts.at(-1)).toMatch(/rent-a-buddy\/safety\/alert#bk-2$/);
    });

    it('pressed before the new read answers: nobody is told that this booking has an alert, and the press does not wait', async () => {
      await start();
      await comeBack();
      expect(strip()).toBe(`Our safety team got your alert of ${alertTime(at)}.`);
      let list!: (r: unknown) => void;
      read = () => new Promise((yes) => { list = yes; });
      await sleep();
      await act(async () => { front.forEach((f) => f('active')); });
      expect(strip()).toMatch(/It may have been about an earlier booking\.$/);
      const asked = alerts().length;
      await emergency(); // no time passes, and the read is still open
      expect(alerts()).toHaveLength(asked + 1);
      expect(alerts().at(-1)![1]).toMatch(/It may have been about an earlier booking\. Do you want to send one now\?$/);
      // The alert goes to the booking of now, not at once to the one read hours ago.
      await choose('Notify safety team');
      expect(posts).toHaveLength(1);
      await act(async () => { list(reply(200, { requests: [NEXT] })); });
      await pass(0);
      expect(posts).toHaveLength(2);
      expect(posts[1]).toMatch(/#bk-2$/);
      expect(alerts().at(-1)!.slice(0, 2)).toEqual(['Safety team notified', `Our safety team has your alert. It names your session ${whoAndWhen(BOOKING)}, which is running now. We cannot say when they will read it. If you are in danger, call local emergency services now.`]);
    });

    it('when the bookings cannot be read any more, the alert goes out about the one known, and says so', async () => {
      await start();
      read = never;
      await sleep();
      await emergency(); await choose('Notify safety team');
      await pass(1_400);
      expect(posts).toHaveLength(1);
      expect(screen.getByTestId('emergency-call')).toBeTruthy();
      await pass(100);
      expect(posts[1]).toMatch(/#bk-1$/);
      expect(alerts().at(-1)![1]).toMatch(/has your alert\. .*may name an earlier one/);
    });

    it('nothing else is sent about a booking that was read long ago', async () => {
      await render(<Safety />); await pass(0);
      read = never;
      await sleep();
      await fireEvent.press(screen.getByLabelText('Flag unpaid cash balance'));
      await choose('Flag it');
      await pass(15_000);
      expect(posts).toEqual([]);
      expect(alerts().at(-1)![0]).toBe('Could not load your booking');
    });

    it('an answer that was asked for before the phone slept is not the booking of now', async () => {
      await start();
      let list!: (r: unknown) => void;
      await screen.unmount();
      read = (n) => new Promise((yes) => { if (n === reads) list ??= yes; });
      await render(<Safety />); await pass(0);
      await sleep();
      await act(async () => { list(reply(200, { requests: [BOOKING] })); });
      expect(strip()).toMatch(/It may have been about an earlier booking\.$/);
    });

    it('is read again when the screen or the app comes to the front, and not while another screen covers it', async () => {
      await render(<Safety />); await pass(0);
      expect(reads).toBe(1);
      await act(async () => { front.forEach((f) => f('background')); });
      expect(reads).toBe(1);
      await act(async () => { front.forEach((f) => f('active')); });
      expect(reads).toBe(2);
      mockFocused = false;
      await screen.rerender(<Safety />); await pass(10 * 60_000);
      expect([reads, front]).toEqual([2, []]);
      mockFocused = true;
      await screen.rerender(<Safety />); await pass(0);
      expect(reads).toBe(3);
    });
  });
});

it.each([[{ ok: true, disputed: true }, 'Flagged'], [{ ok: true, disputed: false }, 'Saved, but no dispute opened']])('an unpaid balance is called disputed only when it is (%j)', async (answer, title) => {
  read = async () => reply(200, { requests: [BOOKING] }); change = async () => reply(200, answer);
  await render(<Safety />); await pass(0);
  await fireEvent.press(screen.getByLabelText('Flag unpaid cash balance'));
  await choose('Flag it'); await pass(0);
  expect(alerts().at(-1)![0]).toBe(title);
});
