/**
 * HostDashboardPanel — a host's change is shown as done only when the answer
 * proves it: ok is true, it names this event, and it carries the result that
 * was asked for. Anything else is said as unconfirmed, and the event is read
 * again.
 *
 * An older server answers { ok: true } alone. That is no proof by itself: the
 * services read what the change left behind and the panel decides from it.
 *
 * Driven through the REAL events service; only `fetch` and the session it reads
 * its bearer token from are faked.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';

// NOTE: intentionally exhaustive — requireActual would construct the real
// Supabase client, whose auto-refresh timer outlives the test environment.
jest.mock('../../lib/supabase', () => ({
  isSupabaseConfigured: true,
  authedClient: () => null,
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: { access_token: 'tok', expires_at: Math.floor(Date.now() / 1000) + 3600 } } }),
      refreshSession: async () => ({ data: { session: { access_token: 'tok' } } }),
    },
  },
}));
// NOTE: intentional stub — not under test here.
jest.mock('../events/GenerateHeaderSheet.tsx', () => ({ GenerateHeaderSheet: () => null }));

import type { HostDashboardPanel as Panel } from '../HostDashboardPanel.tsx';
import { UNCONFIRMED_CHANGE } from '../../lib/errorCopy.ts';

type Reply = { status: number; body: unknown } | Error;
const ok = (body: unknown): Reply => ({ status: 200, body });
const LOST = new TypeError('Network request failed');

let HostDashboardPanel: typeof Panel;
let replies: Record<string, Reply | Reply[]>;
let sent: string[];
let alert: jest.SpyInstance;
const onRefresh = jest.fn();

const baseEvent: any = {
  id: 'ev-1', state: 'started', rsvpClosed: false, coverUrl: null, isHost: true, myRole: 'host', hostId: 'host',
  goingAttendees: [{ id: 'guest', handle: 'ari', displayName: 'Ari', avatarUrl: null }],
};

beforeAll(() => {
  // The services read their base address at import time.
  process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test';
  ({ HostDashboardPanel } = require('../HostDashboardPanel.tsx'));
});
beforeEach(() => {
  sent = [];
  replies = { 'GET /api/events/ev-1/requests': ok({ requests: [] }) };
  onRefresh.mockReset();
  (globalThis as any).fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(url).replace(/^https?:\/\/[^/]+/, '').split('?')[0]}`;
    sent.push(key);
    const planned = replies[key];
    const reply = (Array.isArray(planned) ? planned.shift() : planned) ?? { status: 404, body: { message: 'Nothing here.' } };
    if (reply instanceof Error) throw reply;
    return { ok: reply.status < 300, status: reply.status, json: async () => reply.body };
  });
  // Every question is answered with its own "yes".
  alert = jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => {
    buttons?.find((b) => b.style !== 'cancel')?.onPress?.();
  });
});
afterEach(async () => { await act(async () => {}); alert.mockRestore(); });

const settle = () => act(async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); });
const said = () => alert.mock.calls.filter(([, , buttons]) => !buttons).map(([title, message]) => [title, message]);

async function open(tab: string, event: object = {}) {
  const view = await render(<HostDashboardPanel event={{ ...baseEvent, ...event }} onRefresh={onRefresh} onDismiss={jest.fn()} />);
  await settle();
  await act(async () => { fireEvent.press(view.getByText(tab)); });
  await settle();
  return view;
}

const CHANGES = [
  { name: 'postpone', label: 'Postpone (back to draft)', event: {}, call: 'POST /api/events/ev-1/postpone', result: { state: 'draft' }, other: { state: 'started' } },
  { name: 'archive', label: 'Archive event', event: {}, call: 'POST /api/events/ev-1/archive', result: { state: 'archived' }, other: { state: 'started' } },
  { name: 'complete', label: 'Mark as completed', event: {}, call: 'POST /api/events/ev-1/complete', result: { state: 'completed' }, other: { state: 'started' } },
  { name: 'close RSVPs', label: 'Close RSVPs', event: {}, call: 'POST /api/events/ev-1/close-rsvps', result: { rsvpClosed: true }, other: { rsvpClosed: false } },
  { name: 'reopen RSVPs', label: 'Reopen RSVPs', event: { rsvpClosed: true }, call: 'POST /api/events/ev-1/reopen-rsvps', result: { rsvpClosed: false }, other: { rsvpClosed: true } },
];

describe.each(CHANGES)('$name', ({ name, label, event, call, result, other }) => {
  async function press() {
    const view = await open('Controls', event);
    await act(async () => { fireEvent.press(view.getByText(label)); });
    await settle();
    await view.unmount();
  }
  const isDone = () => {
    expect(said()).toEqual(name === 'postpone' ? [['Postponed', 'Event moved to draft. Update the date and republish.']] : []);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  };
  const isUnconfirmed = () => {
    expect(said()).toEqual([['There was a problem', UNCONFIRMED_CHANGE]]);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  };

  test('done: the reply says ok, names the event and carries the result', async () => {
    replies[call] = ok({ ok: true, eventId: 'ev-1', ...result });
    await press();
    isDone();
    expect(sent).not.toContain('GET /api/events/ev-1');
  });

  test.each([
    ['says ok:false', { ok: false, eventId: 'ev-1', ...result }],
    ['does not say ok', { eventId: 'ev-1', ...result }],
    ['names another event', { ok: true, eventId: 'ev-2', ...result }],
    ['carries another result', { ok: true, eventId: 'ev-1', ...other }],
  ])('unconfirmed: a reply that %s', async (_what, body) => {
    replies[call] = ok(body);
    await press();
    isUnconfirmed();
  });

  test('an older server: done when the event, read again, shows the result', async () => {
    replies[call] = ok({ ok: true });
    replies['GET /api/events/ev-1'] = ok({ ...baseEvent, ...event, ...result });
    await press();
    isDone();
  });

  test.each([
    ['is unchanged', ok({ ...baseEvent, ...event })],
    ['is another one', ok({ ...baseEvent, ...event, ...result, id: 'ev-2' })],
    ['cannot be read', { status: 503, body: { message: 'Try later.' } } as Reply],
  ])('an older server: unconfirmed when the event read again %s', async (_what, read) => {
    replies[call] = ok({ ok: true });
    replies['GET /api/events/ev-1'] = read;
    await press();
    isUnconfirmed();
  });

  test('a lost reply is unconfirmed and the event is read again; a refusal is the server’s own sentence', async () => {
    replies[call] = LOST;
    await press();
    isUnconfirmed();
    alert.mockClear();
    onRefresh.mockReset();
    replies[call] = { status: 403, body: { message: 'Only the host can do this.' } };
    await press();
    expect(said()).toEqual([['There was a problem', 'Only the host can do this.']]);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  test('a success that cannot be read is unconfirmed too', async () => {
    replies[call] = ok(null);
    await press();
    isUnconfirmed();
  });
});

describe('publish', () => {
  async function publish(body: unknown) {
    replies['PATCH /api/events/ev-1'] = ok(body);
    const view = await open('Controls', { state: 'draft' });
    await act(async () => { fireEvent.press(view.getByText('Publish (Open)')); });
    await settle();
    expect(onRefresh).toHaveBeenCalledTimes(1);
  }
  test('done: the event comes back open', async () => {
    await publish({ ...baseEvent, state: 'open' });
    expect(said()).toEqual([]);
  });
  test.each([
    ['another event', { ...baseEvent, id: 'ev-2', state: 'open' }],
    ['a draft still', { ...baseEvent, state: 'draft' }],
    ['ok:false', { ...baseEvent, state: 'open', ok: false }],
    ['no event', { ok: true }],
  ])('unconfirmed: %s comes back', async (_what, body) => {
    await publish(body);
    expect(said()).toEqual([['There was a problem', UNCONFIRMED_CHANGE]]);
  });
});

describe('pinned update', () => {
  const row = { id: 'up-1', body: 'Gate moved', pinned: true, created_at: '2026-10-01T18:00:00Z' };
  const POSTED = [['Posted!', 'Your pinned update has been sent to attendees.']];
  async function post(body: Reply): Promise<string> {
    replies['POST /api/events/ev-1/updates'] = body;
    const view = await open('Controls');
    const input = () => view.getByPlaceholderText(/^Announce a change/);
    await act(async () => { fireEvent.changeText(input(), ' Gate moved '); });
    await act(async () => { fireEvent.press(view.getByText('Post & notify attendees')); });
    await settle();
    const left = input().props.value;
    await view.unmount();
    return left;
  }

  test('posted: the reply carries this event and the text that was sent', async () => {
    expect(await post(ok({ ...row, ok: true, eventId: 'ev-1' }))).toBe('');
    expect(said()).toEqual(POSTED);
  });
  test.each([
    ['ok:false', { ...row, ok: false, eventId: 'ev-1' }],
    ['another event', { ...row, ok: true, eventId: 'ev-2' }],
    ['another text', { ...row, ok: true, eventId: 'ev-1', body: 'Bring water' }],
    ['an update that is not pinned', { ...row, ok: true, eventId: 'ev-1', pinned: false }],
  ])('unconfirmed, and the text is kept: %s', async (_what, body) => {
    expect(await post(ok(body))).toBe(' Gate moved ');
    expect(said()).toEqual([['There was a problem', UNCONFIRMED_CHANGE]]);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
  test('an older server: posted when the event’s updates show it, unconfirmed when they do not', async () => {
    replies['GET /api/events/ev-1/comments'] = [ok({ updates: [{ ...row, author_id: 'host', author: null }] }), ok({ updates: [] })];
    await post(ok(row));
    expect(said()).toEqual(POSTED);
    alert.mockClear();
    await post(ok(row));
    expect(said()).toEqual([['There was a problem', UNCONFIRMED_CHANGE]]);
  });
});

describe('invite', () => {
  const reply = { inviteId: 'inv-1', status: 'pending' };
  /** True when the row says "Sent". */
  async function invite(body: Reply): Promise<boolean> {
    replies['GET /api/users/search'] = ok({ users: [{ id: 'lou', displayName: 'Lou', username: 'lou', avatarUrl: null }] });
    replies['POST /api/events/ev-1/invite'] = body;
    const view = await open('Invite');
    await act(async () => { fireEvent.changeText(view.getByPlaceholderText(/^Search by name/), 'lou'); });
    await settle();
    await act(async () => { fireEvent.press(view.getByRole('button', { name: 'Invite' })); });
    await settle();
    const done = view.queryByText('Sent') !== null;
    await view.unmount();
    return done;
  }
  test('sent: the reply names this event and this person', async () => {
    expect(await invite(ok({ ...reply, ok: true, eventId: 'ev-1', userId: 'lou' }))).toBe(true);
    expect(said()).toEqual([]);
  });
  test.each([
    ['ok:false', { ...reply, ok: false, eventId: 'ev-1', userId: 'lou' }],
    ['another event', { ...reply, ok: true, eventId: 'ev-2', userId: 'lou' }],
    ['another person', { ...reply, ok: true, eventId: 'ev-1', userId: 'kim' }],
  ])('unconfirmed: %s', async (_what, body) => {
    expect(await invite(ok(body))).toBe(false);
    expect(said()).toEqual([['There was a problem', UNCONFIRMED_CHANGE]]);
  });
  test('an older server: sent when the event’s record shows this invitation, unconfirmed when it does not', async () => {
    replies['GET /api/events/ev-1/activity'] = [
      ok({ activity: [{ event_id: 'ev-1', action: 'user_invited', metadata: { inviteeId: 'lou' } }] }),
      ok({ activity: [{ event_id: 'ev-1', action: 'user_invited', metadata: { inviteeId: 'kim' } }] }),
    ];
    expect(await invite(ok(reply))).toBe(true);
    expect(said()).toEqual([]);
    expect(await invite(ok(reply))).toBe(false);
    expect(said()).toEqual([['There was a problem', UNCONFIRMED_CHANGE]]);
  });
});

describe('an invitation without an answer', () => {
  test.each([['that got lost', LOST], ['that cannot be read', ok(null)]])('a reply %s does not read the event again, which could close the dashboard', async (_what, reply) => {
    replies['GET /api/users/search'] = ok({ users: [{ id: 'lou', displayName: 'Lou', username: 'lou', avatarUrl: null }] });
    replies['POST /api/events/ev-1/invite'] = reply;
    const view = await open('Invite');
    await act(async () => { fireEvent.changeText(view.getByPlaceholderText(/^Search by name/), 'lou'); });
    await settle();
    await act(async () => { fireEvent.press(view.getByRole('button', { name: 'Invite' })); });
    await settle();
    expect(said()).toEqual([['There was a problem', UNCONFIRMED_CHANGE]]);
    expect(onRefresh).not.toHaveBeenCalled();
    expect(view.getByText('Lou')).toBeTruthy();
  });
});

describe('answering a request to join', () => {
  const CALL = 'PATCH /api/events/ev-1/requests/guest';
  const LIST = 'GET /api/events/ev-1/requests';
  const waiting = ok({ requests: [{ id: 'r', userId: 'guest', status: 'pending', message: null, createdAt: '2026-10-01T18:00:00Z', user: { id: 'guest', handle: 'ari', displayName: 'Ari', avatarUrl: null } }] });
  const nobody = ok({ requests: [] });
  async function answer(action: 'Approve' | 'Deny', body: object, lists: Reply[]) {
    replies[LIST] = lists;
    replies[CALL] = ok(body);
    const view = await render(<HostDashboardPanel event={baseEvent} onRefresh={onRefresh} onDismiss={jest.fn()} />);
    await settle();
    await act(async () => { fireEvent.press(view.getByRole('button', { name: `${action} request from Ari` })); });
    await settle();
    expect(sent.filter((s) => s === CALL)).toHaveLength(1);
    return { listed: view.queryByText(/Ari/) !== null, reads: sent.filter((s) => s === LIST).length };
  }

  test('answered: the reply names this event and this person', async () => {
    const named = { ok: true, eventId: 'ev-1', userId: 'guest' };
    expect(await answer('Deny', { ...named, action: 'deny' }, [waiting])).toEqual({ listed: false, reads: 1 });
    expect(onRefresh).not.toHaveBeenCalled();
  });
  test.each([
    ['another event', { eventId: 'ev-2', userId: 'guest' }],
    ['another person', { eventId: 'ev-1', userId: 'lou' }],
    ['the event only', { eventId: 'ev-1' }],
  ])('unconfirmed, and the list is read again: the reply names %s', async (_what, named) => {
    expect(await answer('Approve', { ok: true, action: 'approve', ...named }, [waiting, waiting])).toEqual({ listed: true, reads: 2 });
    expect(said()).toEqual([['Decision not confirmed', UNCONFIRMED_CHANGE]]);
    expect(onRefresh).not.toHaveBeenCalled();
  });
  test('an older server names nobody: answered when the request, read again, no longer waits', async () => {
    expect(await answer('Approve', { ok: true, action: 'approve' }, [waiting, nobody])).toEqual({ listed: false, reads: 2 });
    expect(said()).toEqual([]);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
  test.each([
    ['still waits', waiting, true],
    ['cannot be read', { status: 503, body: { message: 'Try later.' } } as Reply, false],
  ])('an older server names nobody: unconfirmed when the request %s', async (_what, again, listed) => {
    expect(await answer('Approve', { ok: true, action: 'approve' }, [waiting, again])).toEqual({ listed, reads: 2 });
    expect(said()).toEqual([['Decision not confirmed', UNCONFIRMED_CHANGE]]);
    expect(onRefresh).not.toHaveBeenCalled();
  });
});

describe('taking a role back', () => {
  const going = (role?: string | null) => ({ goingAttendees: [{ ...baseEvent.goingAttendees[0], ...(role === undefined ? {} : { role }) }] });
  const MODERATOR = 'DELETE /api/events/ev-1/roles/guest';
  const COHOST = 'DELETE /api/events/ev-1/cohosts/guest';
  async function takeBack(role: string, name: string) {
    const view = await open('Attendees', going(role));
    await act(async () => { fireEvent.press(view.getByRole('button', { name })); });
    await settle();
  }
  const NAMED = { ok: true, eventId: 'ev-1', userId: 'guest' };

  test('a moderator loses the role; a co-host goes through the co-host route, which removes their rights too', async () => {
    replies[MODERATOR] = ok(NAMED);
    replies[COHOST] = ok(NAMED);
    await takeBack('moderator', 'Remove Ari as moderator');
    expect(sent.filter((s) => s.startsWith('DELETE'))).toEqual([MODERATOR]);
    await takeBack('co_host', 'Remove Ari as co-host');
    expect(sent.filter((s) => s.startsWith('DELETE'))).toEqual([MODERATOR, COHOST]);
    expect(said()).toEqual([]);
    expect(onRefresh).toHaveBeenCalledTimes(2);
  });

  test.each([
    ['ok:false', { ...NAMED, ok: false }],
    ['another event', { ...NAMED, eventId: 'ev-2' }],
    ['another person', { ...NAMED, userId: 'lou' }],
    ['nobody named', { ok: true }],
  ])('unconfirmed: %s', async (_what, body) => {
    replies[MODERATOR] = ok(body);
    await takeBack('moderator', 'Remove Ari as moderator');
    expect(said()).toEqual([['Role change not confirmed', UNCONFIRMED_CHANGE]]);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  test('is not offered without a role, when the server does not say, or to a co-host', async () => {
    for (const event of [going(null), going(), { ...going('moderator'), isHost: false, myRole: 'co_host' }]) {
      const view = await open('Attendees', event);
      expect(view.getByText('Ari')).toBeTruthy();
      expect(view.queryByRole('button', { name: /^Remove Ari/ })).toBeNull();
      await view.unmount();
    }
  });
});

describe('taking a role back from somebody who is not in the list of the going', () => {
  const NAMED = (userId: string) => ({ ok: true, eventId: 'ev-1', userId });
  const roleHolders = [
    { id: 'guest', handle: 'ari', displayName: 'Ari', avatarUrl: null, role: 'moderator' },
    { id: 'mo', handle: 'mo', displayName: 'Mo', avatarUrl: null, role: 'moderator' },
    { id: 'co', handle: 'co', displayName: null, avatarUrl: null, role: 'co_host' },
    { id: 'x', handle: null, displayName: null, avatarUrl: null, role: 'moderator' },
  ];
  const event = { goingAttendees: [{ ...baseEvent.goingAttendees[0], role: 'moderator' }], roleHolders };
  const buttons = (view: Awaited<ReturnType<typeof open>>) => view.queryAllByRole('button', { name: /^Remove / }).map((b) => b.props.accessibilityLabel);

  test('every moderator and co-host is offered, once, also when nobody is going', async () => {
    const view = await open('Attendees', event);
    expect(view.getByText('Mo · moderator')).toBeTruthy();
    expect(buttons(view)).toEqual(['Remove Ari as moderator', 'Remove Mo as moderator', 'Remove @co as co-host', 'Remove Traveler 4 as moderator']);
    await view.unmount();
    expect(buttons(await open('Attendees', { ...event, goingAttendees: [] }))).toHaveLength(4);
  });

  test('each goes through the route of the role they hold', async () => {
    replies['DELETE /api/events/ev-1/roles/mo'] = ok(NAMED('mo'));
    replies['DELETE /api/events/ev-1/cohosts/co'] = ok(NAMED('co'));
    const view = await open('Attendees', event);
    for (const name of ['Remove Mo as moderator', 'Remove @co as co-host']) {
      await act(async () => { fireEvent.press(view.getByRole('button', { name })); });
      await settle();
    }
    expect(sent.filter((s) => s.startsWith('DELETE'))).toEqual(['DELETE /api/events/ev-1/roles/mo', 'DELETE /api/events/ev-1/cohosts/co']);
    expect(said()).toEqual([]);
    expect(onRefresh).toHaveBeenCalledTimes(2);
  });

  test('is not shown to a co-host, and an older server that does not say changes nothing', async () => {
    for (const other of [{ ...event, isHost: false, myRole: 'co_host' }, { goingAttendees: event.goingAttendees }]) {
      const view = await open('Attendees', other);
      expect(view.getByText('Ari')).toBeTruthy();
      expect(view.queryByText(/^Mo\b/)).toBeNull(); // the person, not the button "Moderator"
      await view.unmount();
    }
  });
});

describe('cancel', () => {
  /** What the open question says went wrong, or null when it is gone. */
  async function cancel(body: Reply): Promise<string | null> {
    replies['POST /api/events/ev-1/cancel'] = body;
    const view = await open('Controls');
    await act(async () => { fireEvent.press(view.getByTestId('event-cancel-start')); });
    await act(async () => { fireEvent.press(view.getByTestId('event-cancel-submit')); });
    await settle();
    expect(onRefresh).toHaveBeenCalledTimes(1);
    return view.queryByTestId('event-cancel-error')?.props.children ?? null;
  }
  test('a server that answers { ok: true } alone: done when the event read again is cancelled', async () => {
    replies['GET /api/events/ev-1'] = ok({ ...baseEvent, state: 'cancelled' });
    expect(await cancel(ok({ ok: true }))).toBeNull();
  });
  test.each([
    ['ok:false', { ok: false }],
    ['another event', { ok: true, eventId: 'ev-2', state: 'cancelled' }],
    ['{ ok: true } while the event still runs', { ok: true }],
  ])('unconfirmed: %s', async (_what, body) => {
    replies['GET /api/events/ev-1'] = ok(baseEvent);
    expect(await cancel(ok(body))).toBe(UNCONFIRMED_CHANGE);
  });
});
