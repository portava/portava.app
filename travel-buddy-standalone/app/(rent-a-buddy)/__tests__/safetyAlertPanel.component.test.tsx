/**
 * The alert to the safety team as every screen has it (SafetyAlertPanel): two quick presses, what is said of a booking the
 * server could not check, which later alert makes an earlier one good, and what goes to a server that does not know the
 * route yet. The service is the real one; only `fetch` is replaced.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('../../../src/services/adminApi.ts', () => ({ ...jest.requireActual('../../../src/services/adminApi.ts'), freshToken: async () => 'synthetic' }));

import { SafetyAlertPanel, alertAbout } from '../../../src/components/rentabuddy/SafetyAlertPanel';
import { getMyRequests } from '../../../src/services/rentABuddy';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope';
import { noteObservedLoginChange } from '../../../src/services/observedOwnerSnapshot';

type Button = { text: string; onPress?: () => void };
const reply = (status: number, body: unknown) => ({ ok: status < 400, status, headers: new Headers(), json: async () => body });
/** What Express answers for a route it does not have. */
const NO_ROUTE = { ok: false, status: 404, headers: new Headers(), json: async () => { throw new SyntaxError('html'); } };
const UNREAD = { ok: true, about: { bookingId: null, certain: false, unread: true, others: [] } };
const originalFetch = global.fetch;
let sent: string[], answer: () => unknown;
const alerts = () => (Alert.alert as jest.Mock).mock.calls as Array<[string, string, Button[]]>;
const choose = async (text: string, dialog = alerts().at(-1)!) => { await act(async () => { dialog[2].find((b) => b.text === text)!.onPress!(); await new Promise((r) => setTimeout(r, 0)); }); };
const unsafe = () => fireEvent.press(screen.getByTestId('safety-alert-button'));
const strip = () => screen.queryByRole('alert')?.props.children as string | undefined;

beforeEach(() => {
  sent = []; answer = () => reply(200, { ok: true });
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  global.fetch = (async (url: string, init?: RequestInit) => { sent.push(`${url.replace(/^.*\/rent-a-buddy/, '')}${init?.body ? `#${JSON.parse(String(init.body)).bookingId}` : ''}`); return answer(); }) as never;
  setDiscoveryViewerFromSession('me');
});
afterEach(async () => { await act(async () => { setDiscoveryViewerFromSession(null); }); global.fetch = originalFetch; jest.restoreAllMocks(); });

it('two quick presses open the question twice, and the second answer asks again instead of sending again', async () => {
  await render(<SafetyAlertPanel bookingId="bk-1" />);
  await unsafe(); await unsafe();
  const [first, second] = alerts();
  await choose('Notify safety team', first);
  expect(sent).toEqual(['/safety/alert#bk-1']);
  await choose('Notify safety team', second);
  expect(sent).toHaveLength(1);
  expect(alerts().at(-1)!.slice(0, 2)).toEqual(['Are you feeling unsafe?', expect.stringMatching(/already has your alert of .* Do you want to send another one\?$/)]);
  await choose('Notify safety team');
  expect(sent).toHaveLength(2);
});

it.each([['bk-1', 'not yet the booking you chose'], [null, 'no booking, because we could not check your bookings']])('a booking the server could not check (%s): only a chosen one is called chosen', async (bookingId, words) => {
  answer = () => reply(200, UNREAD);
  await render(<SafetyAlertPanel bookingId={bookingId} />);
  await unsafe(); await choose('Notify safety team');
  expect(alerts().at(-1)!.slice(0, 2)).toEqual(['Safety team notified', expect.stringContaining(words)]);
});

it('an alert that did not arrive stays on screen until one about the same booking did', async () => {
  answer = () => reply(403, { error: 'forbidden' });
  await render(<SafetyAlertPanel bookingId="bk-1" />);
  await unsafe(); await choose('Notify safety team');
  expect(strip()).toMatch(/^Our safety team did not get your alert\./);
  answer = () => reply(200, { ok: true });
  await act(async () => { await alertAbout('bk-2'); });
  expect(strip()).toMatch(/^Our safety team did not get your alert\./);
  await act(async () => { await alertAbout('bk-1'); });
  expect(strip()).toBeUndefined();
});

it('a login that ends after Discovery became anonymous takes its alerts along', async () => {
  const registry = globalThis as any, key = Symbol.for('portava.messagingOwnerRequest.observer'), before = registry[key];
  registry[key] = { active: true, observed: true, revision: 1, identity: { ownerId: 'me', sessionId: 's' } };
  try {
    answer = () => reply(403, { error: 'forbidden' });
    await render(<SafetyAlertPanel bookingId="bk-1" />);
    await unsafe(); await choose('Notify safety team');
    await act(async () => { setDiscoveryViewerFromSession(null); });
    expect(strip()).toMatch(/did not get your alert/); // the login goes on: only a token was not renewed
    await act(async () => { registry[key].identity = null; noteObservedLoginChange(); });
    expect(strip()).toBeUndefined();
  } finally { registry[key] = before; }
});

describe('a server that does not know the route yet', () => {
  const press = async () => { await render(<SafetyAlertPanel bookingId="bk-1" />); await unsafe(); await choose('Notify safety team'); };
  it('gets the alert on the older one, about the same booking', async () => {
    answer = () => (sent.length === 1 ? NO_ROUTE : reply(200, { ok: true }));
    await press();
    expect(sent).toEqual(['/safety/alert#bk-1', '/bookings/bk-1/safety/feel-unsafe#bk-1']);
    expect(alerts().at(-1)!.slice(0, 2)).toEqual(['Safety team notified', expect.stringContaining('It names this booking.')]);
  });
  it('a refusal of the route itself is not repeated there', async () => {
    answer = () => reply(404, { error: 'not_found' });
    await press();
    expect(sent).toEqual(['/safety/alert#bk-1']);
    expect(alerts().at(-1)![0]).toBe('Could not notify');
  });
  it('nothing more is sent when another account is signed in by then', async () => {
    answer = () => { setDiscoveryViewerFromSession('somebody-else'); return NO_ROUTE; };
    await press();
    expect(sent).toEqual(['/safety/alert#bk-1']);
  });
});

it("the Buddy's list is asked for with old sessions, which this app knows how to name", async () => {
  answer = () => reply(200, { requests: [] });
  await getMyRequests();
  expect(sent).toEqual(['/me/requests?old=1']);
});
