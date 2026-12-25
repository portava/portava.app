/**
 * Whom the Buddy's Safety Tools name: the running session first, for the alert, a report, an early end and a cash flag.
 *
 * Until 2026-12-23 the server left running sessions out of the list these tools read. The alert was then not sent, or it
 * named a meeting of next week and another traveller, and the phone said "Safety team notified".
 *
 * The answers come from `buddyRequestsAnswer` and `safetyAlertAbout`, which a test of the server compares with the real
 * router. The service is the real one; only `fetch` is replaced.
 */
import React from 'react';
import { Alert, AppState, Linking } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

const mockPush = jest.fn(), mockBack = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: (...a: unknown[]) => mockPush(...a), back: () => mockBack(), replace: jest.fn(), canGoBack: () => true },
  useFocusEffect: (fn: () => void | (() => void)) => require('react').useEffect(() => fn(), [fn]),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/services/adminApi.ts', () => ({ ...jest.requireActual('../../../src/services/adminApi.ts'), freshToken: async () => 'synthetic' }));

import Safety from '../buddy-dashboard/safety';
import { whoAndWhen } from '../../../src/services/rentABuddySafetyBooking';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope';
import { buddyRequestsAnswer, safetyAlertAbout, type BuddyRequestRow } from '../../../src/__fixtures__/buddyRequestsAnswer';

type Button = { text: string; onPress?: () => void };
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const reply = (status: number, body: unknown) => ({ ok: status < 400, status, headers: new Headers(), json: async () => body });
const originalFetch = global.fetch;
let rows: BuddyRequestRow[], read: () => Promise<unknown>, posts: string[], bodies: Array<Record<string, unknown>>, answer: (url: string) => unknown, states: Array<(s: string) => void>;

const booking = (id: string, status: string, startsIn: number, travelerName: string | null, over: Partial<BuddyRequestRow> = {}): BuddyRequestRow => {
  const at = new Date(Date.now() + startsIn), two = (n: number) => String(n).padStart(2, '0');
  return {
    id, status, bookingDate: `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`, startTime: `${two(at.getHours())}:${two(at.getMinutes())}:00`,
    durationH: 3, startedAt: null, completedAt: null, updatedAt: new Date(Date.now()).toISOString(), travelerId: `t-${id}`, travelerName, ...over,
  };
};
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const running = () => booking('running', 'in_progress', -HOUR, 'Ana', { startedAt: ago(HOUR) });
const over = () => booking('over', 'completed', -3 * HOUR, 'Ana', { startedAt: ago(3 * HOUR), completedAt: ago(5 * MIN) });
const today = () => booking('today', 'scheduled', 20 * MIN, 'Cleo');
const later = () => booking('later', 'scheduled', 7 * DAY, 'Ben');

const alerts = () => (Alert.alert as jest.Mock).mock.calls as Array<[string, string, Button[] | undefined]>;
const last = () => alerts().at(-1)!;
const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const choose = async (text: string) => { const [, , buttons] = last(); await act(async () => { buttons!.find((b) => b.text === text)!.onPress!(); await jest.advanceTimersByTimeAsync(0); }); };
const open = async (list: BuddyRequestRow[] = rows) => { rows = list; await render(<Safety />); await pass(0); };
const press = async () => { await fireEvent.press(screen.getByLabelText('Emergency button')); };
const strip = () => screen.queryByTestId('emergency-strip');
const ALERT = '/safety/alert';
/** What the server answers to the alert that was sent last. */
const stored = () => ({ ok: true, about: safetyAlertAbout(rows, Date.now(), bodies.at(-1)!) });
const named = () => bodies.map((b) => b.bookingId);
const path = (url: string) => url.replace(/^.*\/rent-a-buddy/, '');

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-10-10T12:00:00') });
  setDiscoveryViewerFromSession('me');
  rows = []; posts = []; bodies = []; states = []; answer = (url) => reply(200, url === ALERT ? stored() : { ok: true });
  read = async () => reply(200, buddyRequestsAnswer(rows, Date.now()));
  mockPush.mockReset(); mockBack.mockReset();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, fn: (s: string) => void) => { states.push(fn); return { remove: () => { states = states.filter((f) => f !== fn); } }; }) as never);
  global.fetch = (async (url: string, init?: RequestInit) => { if ((init?.method ?? 'GET') === 'GET') return read(); posts.push(path(url)); bodies.push(JSON.parse(String(init!.body ?? '{}'))); return answer(path(url)); }) as never;
});
afterEach(() => { setDiscoveryViewerFromSession(null); global.fetch = originalFetch; jest.restoreAllMocks(); jest.useRealTimers(); });

describe('Emergency', () => {
  it.each([
    ['running', () => [later(), today(), over(), running()], /names your session with Ana on .*, which is running now\./],
    ['over', () => [later(), today(), over()], /names your session with Ana on .*, which ended at .*\./],
    ['today', () => [later(), today()], /names your booking with Cleo on .* at 12:20.PM, which nobody has started yet\./],
  ])('names the meeting of now among several bookings (%s)', async (id, list, said) => {
    await open(list());
    await press(); await choose('Notify safety team');
    expect([posts, named(), bodies[0]!.guessed]).toEqual([[ALERT], [id], true]);
    expect(last()[1]).toMatch(said);
    expect(last()[1]).toMatch(/We cannot say when they will read it\. If you are in danger, call local emergency services now\.$/);
    expect(last()[2]!.map((b) => b.text)).toContain('Call emergency services');
  });

  it('only a booking of a later day: the person and the date are named before and after, never "this booking"', async () => {
    await open([later()]);
    await press();
    const next = `Your next booking, ${whoAndWhen(rows[0]!)}, which has not begun.`;
    expect(last()[1]).toContain(`We found no session here. Our server looks once more, and the answer tells you which booking the alert names, if there is one. ${next}`);
    await choose('Notify safety team');
    expect(posts).toEqual([ALERT]); // that traveller has not met the person
    expect(last()[1]).toContain(`It names you, but no booking, because we found no session. ${next}`);
    expect(alerts().map((a) => a[1]).join()).not.toMatch(/this booking/i);
    // The person can still say that it is about that one.
    await choose('It is about another one');
    await fireEvent.press(screen.getByText(/^Your next booking, with Ben/));
    await act(async () => { fireEvent.press(screen.getByText('Send it')); await jest.advanceTimersByTimeAsync(0); });
    expect(posts).toEqual([ALERT, ALERT]);
    expect(bodies[1]).toMatchObject({ bookingId: 'later', guessed: false });
    expect(last()[1]).toMatch(/It names your next booking, with Ben on .*, which has not begun\. We cannot say/);
  });

  it('one running session is certain: nothing is asked, and the server knows that the app picked it', async () => {
    await open([running()]);
    await press();
    expect(last()[1]).not.toMatch(/not sure/);
    await choose('Notify safety team');
    expect(bodies).toEqual([{ bookingId: 'running', details: 'Emergency button pressed from Safety Tools.', guessed: true, tzOffsetMinutes: -new Date().getTimezoneOffset() + 0 }]); // on a machine in UTC the first part is -0, which is not 0
    expect(last()[1]).not.toMatch(/not sure/);
    expect(last()[2]!.map((b) => b.text)).toEqual(['OK', 'Call emergency services']);
  });

  const old = () => booking('old', 'in_progress', -10 * DAY, 'Dan', { startedAt: ago(10 * DAY) });
  it.each([
    ['a session that has just ended', () => [old(), over()], 'over', /names your session with Ana on .*, which ended at/],
    ['one that nobody started, in its booked time', () => [old(), booking('silent', 'scheduled', -HOUR, 'Eve')], 'silent', /names your booking with Eve on .*, which nobody has started yet/],
    ['one whose cash was flagged', () => [old(), booking('cash', 'disputed', -HOUR, 'Flo', { startedAt: ago(HOUR) })], 'cash', /names your session with Flo on .*, which has a dispute open and no end/],
    ['the one in its booked time, not the next traveller', () => [booking('silent', 'scheduled', -2.5 * HOUR, 'Eve'), booking('soon', 'scheduled', 40 * MIN, 'Gil')], 'silent', /names your booking with Eve/],
  ])('an old session that was never closed, or a booking to come, does not push aside %s', async (_, list, id, said) => {
    await open(list());
    await press(); await choose('Notify safety team');
    expect([posts, named()]).toEqual([[ALERT], [id]]);
    expect(last()[1]).toMatch(said);
  });

  it('only an old session: it is named as never closed and as not certain, before and after', async () => {
    await open([old()]);
    await press();
    expect(last()[1]).toContain(`An alert would name your session ${whoAndWhen(old())}, which was never closed. We are not sure that this is the right one.`);
    await choose('Notify safety team');
    expect(named()).toEqual(['old']);
    expect(last()[1]).toContain('which was never closed. We are not sure that this is the right one.');
  });

  it('two plausible meetings: the alert goes out at once, and the person can name the other one', async () => {
    await open([today(), over()]);
    await press(); await choose('Notify safety team');
    expect(named()).toEqual(['over']);
    expect(last()[1]).toMatch(/We are not sure that this is the right one\. It may also be about your booking with Cleo on .* at 12:20.PM, which nobody has started yet\. We cannot/);
    await choose('It is about another one');
    await fireEvent.press(screen.getByText(/^Your booking with Cleo/));
    await act(async () => { fireEvent.press(screen.getByText('Send it')); await jest.advanceTimersByTimeAsync(0); });
    expect([posts, named()]).toEqual([[ALERT, ALERT], ['over', 'today']]);
    expect(bodies.map((b) => b.guessed)).toEqual([true, false]);
    expect(last()[1]).toMatch(/It names your booking with Cleo/);
  });

  it.each([
    ['refused', () => reply(404, { error: 'not_found' }), /did not reach our safety team/],
    ['without an answer', () => reply(504, {}), /may have arrived/],
  ])('an alert %s stays with the call and is mentioned whichever booking is there, until it is dismissed', async (_, got, asked) => {
    answer = () => got();
    await open([running()]);
    await press(); await choose('Notify safety team');
    await screen.unmount(); await open([booking('second', 'in_progress', -MIN, 'Hal', { startedAt: ago(MIN) })]);
    await pass(90 * MIN);
    expect(strip()).toBeTruthy();
    expect(screen.getByTestId('emergency-call')).toBeTruthy();
    await press();
    expect(last()[1]).toMatch(asked);
    // It closes the message and takes no alert back, so it must not say "Dismiss".
    expect(screen.getByText('Close')).toBeTruthy(); expect(screen.queryByText('Dismiss')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Close this message'));
    expect(strip()).toBeNull();
    await press();
    expect(last()[1]).not.toMatch(asked);
  });

  it('no booking at all: it is said before the press, and the alert goes out all the same', async () => {
    await open([]);
    await press();
    expect(last()[1]).toContain('We found no session here. Our server looks once more, and the answer tells you which booking the alert names, if there is one.');
    expect(last()[1]).not.toMatch(/no booking/);
    await choose('Notify safety team');
    expect(posts).toEqual([ALERT]);
    expect(last().slice(0, 2)).toEqual(['Safety team notified', expect.stringMatching(/It names you, but no booking, because we found no session\./)]);
    // It is known when the person comes back, whatever booking there is by then.
    await screen.unmount(); await open([later()]);
    expect(strip()).toBeTruthy();
    await press();
    expect(last()[1]).toMatch(/already has your alert/);
  });

  it('the server found the session that the app did not: the text says so', async () => {
    await open([later()]);
    rows = [later(), running()]; // started since the list was read
    await press(); await choose('Notify safety team');
    expect(last()[1]).toMatch(/^Our safety team has your alert\. It names your session with Ana on .*, which is running now\. We cannot/);
    expect(last()[1]).not.toMatch(/Ben|not sure/);
    expect(last()[2]!.map((b) => b.text)).toEqual(['OK', 'Call emergency services']);
  });

  // An hour late, and one that was flagged or cancelled: the meeting that begins may be the one of now.
  it.each([
    ['past its booked end', () => booking('first', 'in_progress', -3.5 * HOUR, 'Ana', { startedAt: ago(3.5 * HOUR) }), true],
    ['with a dispute open', () => booking('first', 'disputed', -HOUR, 'Ana', { startedAt: ago(HOUR) }), true],
    ['cancelled in its booked time', () => booking('first', 'cancelled_by_traveler', -HOUR, 'Ana', { confirmedAt: ago(DAY), cancelledAt: ago(MIN) }), false],
  ])('a session %s does not hide the next traveller, and both can be chosen', async (_, first, isNamed) => {
    await open([first(), today()]);
    await press();
    expect(last()[1]).toContain('We are not sure that this is the right one.');
    await choose('Notify safety team');
    expect(named()).toEqual([isNamed ? 'first' : 'today']);
    expect(last()[1]).toMatch(isNamed ? /It names your session with Ana .* It may also be about your booking with Cleo/ : /It names your booking with Cleo .* It may also be about your booking with Ana .*, which was cancelled\./);
    await choose('It is about another one');
    await fireEvent.press(screen.getByText(isNamed ? /^Your booking with Cleo/ : /^Your booking with Ana/));
    await act(async () => { fireEvent.press(screen.getByText('Send it')); await jest.advanceTimersByTimeAsync(0); });
    expect(bodies[1]).toMatchObject({ bookingId: isNamed ? 'today' : 'first', guessed: false });
  });

  it('the other booking can be named also when the screen is gone before the answer comes, and as before while it is there', async () => {
    let yes!: (r: unknown) => void;
    await open([today(), over()]);
    answer = () => (posts.length === 1 ? new Promise((done) => { yes = done; }) : reply(200, stored()));
    await press(); await choose('Notify safety team');
    await screen.unmount();
    await act(async () => { yes(reply(200, stored())); await jest.advanceTimersByTimeAsync(0); });
    expect(last()[2]!.map((b) => b.text)).toEqual(['OK', 'It is about another one', 'Call emergency services']);
    await choose('It is about another one');
    expect(last().slice(0, 2)).toEqual(['Which booking is it about?', expect.stringMatching(/another one that names your booking with Cleo on .* at 12:20.PM/)]);
    await choose('Send it');
    expect(named()).toEqual(['over', 'today']);
    expect(bodies[1]!.guessed).toBe(false);
    // The session with Ana is one of that moment too, and is said beside the chosen one.
    expect(last()[1]).toMatch(/It names your booking with Cleo .*\. There is also your session with Ana on .*, which ended at .*\. We cannot/);
    expect(last()[1]).not.toMatch(/not sure/);
    expect(last()[2]!.map((b) => b.text)).toEqual(['OK', 'It is about another one', 'Call emergency services']);
  });

  it('a no-show report that nobody answered does not hide the meeting: it is named before the next traveller', async () => {
    await open([booking('missed', 'disputed', -2.2 * HOUR, 'Ana'), booking('soon', 'scheduled', 100 * MIN, 'Cleo')]);
    await press(); await choose('Notify safety team');
    expect(named()).toEqual(['missed']);
    expect(last()[1]).toMatch(/It names your booking with Ana on .* at 9:48.AM, for which a dispute is open\. We are not sure .* It may also be about your booking with Cleo/);
    // Such a booking cannot be cancelled any more, so nobody is sent to its page for that.
    await fireEvent.press(screen.getByLabelText('End booking early'));
    await fireEvent.press(screen.getAllByText('I feel unsafe').at(-1)!);
    await act(async () => { fireEvent.press(screen.getByText('End booking now')); await jest.advanceTimersByTimeAsync(0); });
    expect(last().slice(0, 2)).toEqual(['Not ended here', expect.stringMatching(/for which a dispute is open\. A dispute is open about this session, so it cannot be ended here\./)]);
    expect(posts).toEqual([ALERT]);
  });

  it('an overdue session is not certain once another one ended after it was to be over; End pressed a day late is not the end', async () => {
    await open([booking('first', 'in_progress', -6 * HOUR, 'Ana', { startedAt: ago(6 * HOUR) }), booking('second', 'completed', -2.5 * HOUR, 'Cleo', { startedAt: ago(2.5 * HOUR), completedAt: ago(35 * MIN) })]);
    await press(); await choose('Notify safety team');
    expect(named()).toEqual(['first']);
    expect(last()[1]).toMatch(/We are not sure that this is the right one\. It may also be about your session with Cleo on .*, which ended at/);
    await screen.unmount();
    await open([booking('yesterday', 'completed', -26 * HOUR, 'Dan', { startedAt: ago(26 * HOUR), completedAt: ago(MIN) }), today()]);
    await press(); await choose('Notify safety team');
    expect(named().at(-1)).toBe('today');
    expect(last()[1]).toMatch(/It names your booking with Cleo .* It may also be about your session with Dan on .*, which is over\./);
  });

  it('only a booking that was cancelled in its booked time: no booking is named, and it can be chosen', async () => {
    await open([booking('gone', 'cancelled_by_buddy', -HOUR, 'Ana', { confirmedAt: ago(DAY), cancelledAt: ago(MIN) })]);
    await press(); await choose('Notify safety team');
    expect(named()).toEqual([null]);
    expect(last()[1]).toMatch(/It names you, but no booking, because we found no session\. It may be about your booking with Ana .*, which was cancelled\./);
    await choose('It is about another one');
    expect(screen.getByText(/^Your booking with Ana/)).toBeTruthy();
  });

  it('on a slow network the choice is offered from the answer, although nothing was read when the alert went out', async () => {
    rows = [today(), over()]; read = () => new Promise(() => {});
    await open(rows);
    await press(); await choose('Notify safety team');
    await pass(1_500);
    expect(named()).toEqual([null]);
    expect(last()[1]).toMatch(/It names your session with Ana .* We are not sure that this is the right one\. It may also be about your booking with Cleo/);
    await choose('It is about another one');
    await fireEvent.press(screen.getByText(/^Your booking with Cleo/));
    await act(async () => { fireEvent.press(screen.getByText('Send it')); await jest.advanceTimersByTimeAsync(0); });
    expect(bodies[1]).toMatchObject({ bookingId: 'today', guessed: false });
  });

  it('what the phone believes does not count when the server is not certain', async () => {
    await open([running()]);
    answer = () => reply(200, { ok: true, about: safetyAlertAbout([over(), today()], Date.now(), { bookingId: null }) });
    await press(); await choose('Notify safety team');
    expect(last()[1]).toMatch(/It names your session with Ana .*, which ended at .*\. We are not sure/);
    expect(last()[2]!.map((b) => b.text)).toEqual(['OK', 'It is about another one', 'Call emergency services']);
  });

  it('a chosen booking that the server could not check is not called stored about it', async () => {
    await open([later()]);
    await press(); await choose('Notify safety team');
    answer = () => reply(200, { ok: true, about: { bookingId: null, certain: false, unread: true, others: [] } });
    await choose('It is about another one');
    await fireEvent.press(screen.getByText(/^Your next booking, with Ben/));
    await act(async () => { fireEvent.press(screen.getByText('Send it')); await jest.advanceTimersByTimeAsync(0); });
    expect(last()[1]).toContain('It names you, but not yet the booking you chose, because we could not check it just now. We look at it again.');
  });

  it('only a server without the route gets the alert on the older one, and no other refusal repeats it', async () => {
    answer = (url) => (url === ALERT ? { ok: false, status: 404, headers: new Headers(), json: async () => { throw new SyntaxError('html'); } } : reply(200, { ok: true }));
    await open([running()]);
    await press(); await choose('Notify safety team');
    expect(posts).toEqual([ALERT, '/bookings/running/safety/feel-unsafe']);
    expect(last().slice(0, 2)).toEqual(['Safety team notified', expect.stringMatching(/It names your session with Ana .*, which is running now\./)]);
    posts = []; answer = () => reply(403, { error: 'feature_disabled' });
    await press(); await choose('Notify safety team');
    expect(posts).toEqual([ALERT]);
  });

  it('an alert that may have arrived is not sent a second time by itself', async () => {
    answer = () => reply(500, { error: 'db_error' });
    await open([running()]);
    await press(); await choose('Notify safety team');
    expect(posts).toHaveLength(1);
    expect(last()[0]).toBe('Your alert may not have arrived');
  });

  it('refused everywhere, it is never called sent, and the call comes with it', async () => {
    answer = () => reply(404, { error: 'not_found' });
    await open([]);
    await press(); await choose('Notify safety team');
    expect(last().slice(0, 2)).toEqual(['Could not notify', 'Our safety team did not get your alert. If you are in danger, call local emergency services now.']);
  });

  it('the strip says that the booking is being checked, for a moment and a half at most', async () => {
    read = () => new Promise(() => {});
    await open();
    await press(); await choose('Notify safety team');
    expect(screen.getByText('Checking your booking, then sending your alert…')).toBeTruthy();
    await pass(1_499);
    expect(posts).toEqual([]);
    await pass(1);
    expect(posts).toEqual([ALERT]);
  });

  it.each([
    ['the person calls emergency services', async () => { await fireEvent.press(screen.getByTestId('emergency-call')); }],
    ['the app leaves the front', async () => { await act(async () => { [...states].forEach((f) => f('inactive')); }); }],
  ])('%s: the alert is sent at once, and only once', async (_, leave) => {
    read = () => new Promise(() => {});
    await open();
    await press(); await choose('Notify safety team');
    expect(posts).toEqual([]);
    await leave();
    await act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); }); // no time passes: the timers of a sleeping app do not run
    expect(posts).toEqual([ALERT]);
    await pass(5_000);
    expect(posts).toHaveLength(1);
  });
});

describe('a report, an early end and a flag', () => {
  const pick = async (label: string) => { await fireEvent.press(screen.getByLabelText(label)); };
  const submit = async (label: string, reason: string, confirm: string) => {
    await pick(label);
    await fireEvent.press(screen.getAllByText(reason).at(-1)!);
    await act(async () => { fireEvent.press(screen.getByText(confirm)); await jest.advanceTimersByTimeAsync(0); });
  };

  it.each([
    ['Flag unpaid cash balance', '/bookings/running/confirm-cash'],
    ['Flag unapproved extra guest', '/bookings/running/report'],
  ])('%s: names the person and the date, and goes to the running session', async (label, url) => {
    await open([later(), running()]);
    await pick(label);
    expect(last()[1]).toContain(`It is about your session ${whoAndWhen(running())}, which is running now.`);
    await choose('Flag it');
    expect(posts).toEqual([url]);
    expect(last()[1]).toContain('Ana');
  });

  it('a report names the person and the date, and stays about them when the list changes meanwhile', async () => {
    await open([later(), running()]);
    await pick('Report traveller');
    expect(screen.getByText(`It is about your session ${whoAndWhen(running())}, which is running now.`)).toBeTruthy();
    rows = [later()];
    await pass(70_000);
    await fireEvent.press(screen.getAllByText('Refused to pay agreed amount').at(-1)!);
    await act(async () => { fireEvent.press(screen.getByText('Submit report')); await jest.advanceTimersByTimeAsync(0); });
    expect(posts).toEqual(['/bookings/running/report']);
  });

  it.each(['Flag unpaid cash balance', 'Flag unapproved extra guest'])('%s: nothing is sent for a booking that has not begun until the person says yes', async (label) => {
    await open([later()]);
    await pick(label); await choose('Flag it');
    expect(posts).toEqual([]);
    expect(last().slice(0, 2)).toEqual(['Is this the right booking?', `Your next booking, ${whoAndWhen(rows[0]!)}, which has not begun.\n\nPortava has no start of this session.`]);
    await choose('Yes, send it');
    expect(posts).toHaveLength(1);
  });

  it('a report about a booking that has not begun is asked for too', async () => {
    await open([later()]);
    await submit('Report traveller', 'Refused to pay agreed amount', 'Submit report');
    expect(posts).toEqual([]);
    await choose('Yes, send it');
    expect(posts).toEqual(['/bookings/later/report']);
  });

  it('a session found only after the press is named before anything is sent', async () => {
    const real = read; let first = true;
    read = () => { if (first) { first = false; return Promise.resolve(reply(500, {})); } return real(); };
    await open([running()]);
    await pick('Flag unpaid cash balance');
    expect(last()[1]).toContain('We look up which booking it is about and ask you before anything is sent.');
    await choose('Flag it');
    expect(posts).toEqual([]);
    expect(last()[1]).toBe(`Your session ${whoAndWhen(running())}, which is running now.`);
    await choose('Yes, send it');
    expect(posts).toEqual(['/bookings/running/confirm-cash']);
  });

  it('ends the running session, never the next one; what has not begun is not ended', async () => {
    await open([later(), running()]);
    await submit('End booking early', 'I feel unsafe', 'End booking now');
    expect(posts).toEqual(['/bookings/running/safety/end-early']);
    expect(last()[1]).toMatch(/^Your session with Ana has been ended/);
    await screen.unmount(); posts = [];
    await open([later()]);
    await submit('End booking early', 'I feel unsafe', 'End booking now');
    expect(posts).toEqual([]);
    expect(last().slice(0, 2)).toEqual(['Nothing to end yet', expect.stringMatching(/^Your next booking, with Ben on .*, which has not begun\. You can cancel it on its page\./)]);
    await choose('Open the booking');
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/(rent-a-buddy)/booking/[id]', params: { id: 'later' } });
  });

  it.each([
    ['ended meanwhile', () => [over()], ['The session has ended already', /^It was over before/], ['OK', 'Call emergency services']],
    ['never started', () => [today()], ['Nothing to end yet', /^The session has not started\. It is still booked\. You can cancel it on its page\./], ['OK', 'Open the booking', 'Call emergency services']],
    ['gone from the list', () => [], ['Nothing to end', /^This booking is no longer open\./], ['OK', 'Call emergency services']],
    ['still running', () => null, ['The session is still open', /^It could not be ended just now/], ['OK', 'Call emergency services']],
    ['not readable', () => undefined, ['The session may still be open', /^We could not make sure that it ended\./], ['OK', 'Call emergency services']],
  ])('an end that is refused is read again, and what is true is said (%s)', async (_, then, [title, text], buttons) => {
    await open([running()]);
    answer = () => {
      const now = then();
      if (now === undefined) read = async () => reply(500, {});
      else if (now) rows = now.map((b) => ({ ...b, id: 'running' }));
      return reply(409, { error: 'invalid_transition' });
    };
    await submit('End booking early', 'I feel unsafe', 'End booking now');
    expect(last().slice(0, 2)).toEqual([title, expect.stringMatching(text as RegExp)]);
    expect(last()[1]).toMatch(/If you are in danger, call local emergency services now\.$/);
    expect(last()[2]!.map((b) => b.text)).toEqual(buttons);
  });

  it('a session that started after the sheet was opened is ended', async () => {
    await open([today()]);
    rows = [booking('today', 'in_progress', 20 * MIN, 'Cleo', { startedAt: ago(0) })];
    await submit('End booking early', 'I feel unsafe', 'End booking now');
    expect(posts).toEqual(['/bookings/today/safety/end-early']);
  });

  it('no booking: nothing is sent, and it says so', async () => {
    await open([]);
    await pick('Flag unpaid cash balance'); await choose('Flag it');
    expect(posts).toEqual([]);
    expect(last().slice(0, 2)).toEqual(['No active booking', expect.stringMatching(/^Nothing was sent\. We found no running session/)]);
  });

  it.each([
    ['Flag unpaid cash balance', '/bookings/over/confirm-cash'],
    ['Flag unapproved extra guest', '/bookings/over/report'],
  ])('%s: with two plausible meetings it asks, and the other one can be chosen', async (label, url) => {
    await open([today(), over()]);
    await pick(label); await choose('Flag it');
    expect(posts).toEqual([]);
    expect(last().slice(0, 2)).toEqual(['Is this the right booking?', expect.stringMatching(/^Your session with Ana on .*, which ended at/)]);
    const asked = last();
    await choose('No, send nothing').catch(() => {}); // it has nothing to do
    expect(posts).toEqual([]);
    await act(async () => { asked[2]!.find((b) => b.text === 'Choose another one')!.onPress!(); });
    await fireEvent.press(screen.getByText(/^Your booking with Cleo/));
    await act(async () => { fireEvent.press(screen.getByText('Yes, send it')); await jest.advanceTimersByTimeAsync(0); });
    expect(posts).toEqual([url.replace('over', 'today')]);
  });

  it('another booking can be chosen also when the screen is gone before the question comes', async () => {
    let yes!: (r: unknown) => void;
    const real = read;
    await open([over(), today(), later()]);
    await pick('Flag unapproved extra guest');
    read = () => new Promise((done) => { yes = done; });
    await choose('Flag it'); await screen.unmount();
    await act(async () => { yes(await real()); await jest.advanceTimersByTimeAsync(0); });
    expect(last()[0]).toBe('Is this the right booking?');
    await choose('Choose another one');
    expect(last()).toEqual(['Which booking is it about?', expect.stringMatching(/^Nothing has been sent yet\. Your booking with Cleo on /), [{ text: 'Cancel', style: 'cancel' }, expect.objectContaining({ text: 'Another one' }), expect.objectContaining({ text: 'Yes, send it' })]]);
    await choose('Another one');
    expect(last()).toEqual(['Which booking is it about?', expect.stringMatching(/^Nothing has been sent yet\. Your next booking, with Ben on /), [{ text: 'Cancel', style: 'cancel' }, expect.objectContaining({ text: 'Yes, send it' })]]);
    expect(posts).toEqual([]);
    await choose('Yes, send it');
    expect(posts).toEqual(['/bookings/later/report']);
  });

  it('another session can be ended also when the screen is gone, and that does not leave the screen that is there now', async () => {
    let yes!: (r: unknown) => void;
    const real = read;
    await open([today(), booking('old', 'in_progress', -10 * DAY, 'Dan', { startedAt: ago(10 * DAY) })]);
    await pick('End booking early');
    await fireEvent.press(screen.getAllByText('I feel unsafe').at(-1)!);
    read = () => new Promise((done) => { yes = done; });
    await act(async () => { fireEvent.press(screen.getByText('End booking now')); await jest.advanceTimersByTimeAsync(0); });
    await screen.unmount();
    await act(async () => { yes(await real()); await jest.advanceTimersByTimeAsync(0); });
    await choose('End another one');
    expect(last().slice(0, 2)).toEqual(['Which session do you want to end?', expect.stringMatching(/^Nothing has been ended yet\. Your session with Dan on .*, which was never closed\.$/)]);
    expect(posts).toEqual([]);
    await choose('End this session');
    expect(posts).toEqual(['/bookings/old/safety/end-early']);
    expect(last()[0]).toBe('Booking ended early');
    await choose('OK');
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('an early end of an old session is asked first, by person and date', async () => {
    await open([booking('old', 'in_progress', -10 * DAY, 'Dan', { startedAt: ago(10 * DAY) })]);
    await submit('End booking early', 'I feel unsafe', 'End booking now');
    expect(posts).toEqual([]);
    expect(last().slice(0, 2)).toEqual(['End this session?', expect.stringMatching(/^Your session with Dan on .*, which was never closed\./)]);
    await choose('Yes, end it');
    expect(posts).toEqual(['/bookings/old/safety/end-early']);
    await choose('OK');
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it.each<[string, () => Promise<void>, number]>([
    ['a report', () => submit('Report traveller', 'Refused to pay agreed amount', 'Submit report'), 200],
    ['a report that failed', () => submit('Report traveller', 'Refused to pay agreed amount', 'Submit report'), 500],
    ['an end', () => submit('End booking early', 'I feel unsafe', 'End booking now'), 200],
    ['an end that was refused', () => submit('End booking early', 'I feel unsafe', 'End booking now'), 409],
    ['a cash flag', async () => { await pick('Flag unpaid cash balance'); await choose('Flag it'); }, 200],
    ['a report of an extra guest', async () => { await pick('Flag unapproved extra guest'); await choose('Flag it'); }, 200],
  ])('%s that is answered after the login changed: another account reads nothing of it, a person who is signed out how to get help', async (_, act_, status) => {
    for (const next of ['somebody-else', null]) {
      setDiscoveryViewerFromSession('me');
      let done!: (r: unknown) => void;
      answer = () => new Promise((resolve) => { done = resolve; });
      await open([running()]);
      await act_();
      const told = alerts().length;
      await act(async () => { setDiscoveryViewerFromSession(next); });
      await act(async () => { done(reply(status, status === 200 ? { ok: true } : { error: status === 409 ? 'invalid_transition' : 'db_error' })); await jest.advanceTimersByTimeAsync(0); });
      await pass(0);
      expect(alerts().slice(told).map((a) => a[0])).toEqual(next ? [] : ['You are signed out']);
      await screen.unmount();
    }
  });

  it('the login changes while a refused end is read again: another account reads nothing of it', async () => {
    await open([running()]);
    let done!: (r: unknown) => void;
    answer = () => { read = () => new Promise((resolve) => { done = resolve; }); return reply(409, { error: 'invalid_transition' }); };
    await submit('End booking early', 'I feel unsafe', 'End booking now');
    const told = alerts().length;
    await act(async () => { setDiscoveryViewerFromSession('somebody-else'); });
    await act(async () => { done(reply(200, buddyRequestsAnswer([over()], Date.now()))); await jest.advanceTimersByTimeAsync(0); });
    await pass(0);
    expect(alerts().slice(told)).toEqual([]);
  });

  it('after a cash flag the session is still the one of now', async () => {
    await open([running()]);
    answer = () => { rows = [{ ...rows[0]!, status: 'disputed' }]; return reply(200, { ok: true, disputed: true }); };
    await pick('Flag unpaid cash balance'); await choose('Flag it');
    await pass(0);
    answer = () => reply(200, { ok: true });
    await press();
    expect(last()[1]).not.toMatch(/no session/i);
    await choose('Notify safety team');
    expect([posts, named().at(-1)]).toEqual([['/bookings/running/confirm-cash', ALERT], 'running']);
  });
});
