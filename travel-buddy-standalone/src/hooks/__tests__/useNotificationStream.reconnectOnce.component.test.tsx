/**
 * useNotificationStream — one reconnect per failed connection, on the 5 → 10 → 20 s ladder.
 *
 * React Native's XHR fires BOTH onreadystatechange(readyState 4) and onerror when a request fails on the network.
 * Each scheduled a reconnect, so every failure doubled the backoff twice: the waits ran 10 → 40 → 160 s instead of
 * 5 → 10 → 20 s (independent verification of the 2026-10-22 reconnect fix). The real policy runs; only the XHR is a
 * double.
 */
import React from 'react';
import { AppState } from 'react-native';
import { act, render } from '@testing-library/react-native';

type FakeXhr = { readyState: number; status: number; responseText: string; onprogress?: () => void; onreadystatechange?: () => void; onerror?: () => void; send: jest.Mock; abort: jest.Mock };
const opened: FakeXhr[] = [];
// NOTE: intentionally exhaustive at the seam — _connectOnce is replaced by a fake XHR maker; the reconnect policy
// (nextStreamReconnectDelay / grownReconnectDelay) is the real one.
jest.mock('../notificationStreamUtils.ts', () => ({
  ...jest.requireActual('../notificationStreamUtils.ts'),
  _connectOnce: () => {
    const xhr: FakeXhr = { readyState: 1, status: 0, responseText: '', send: jest.fn(), abort: jest.fn() };
    opened.push(xhr);
    return xhr;
  },
}));
// NOTE: intentionally exhaustive — token minting is not under test.
jest.mock('../../services/apiToken.ts', () => ({ freshToken: jest.fn(async () => 'tok') }));
// NOTE: intentionally exhaustive — the toast is not under test.
jest.mock('../../components/NotificationToast.tsx', () => ({ showNotificationToast: jest.fn() }));

import { useNotificationStream } from '../useNotifications.ts';

function Harness() { useNotificationStream(); return null; }

/** A network failure the way RN reports it: readyState 4 with status 0, then onerror. */
function failOnNetwork(xhr: FakeXhr) {
  xhr.readyState = 4; xhr.status = 0;
  xhr.onreadystatechange?.();
  xhr.onerror?.();
}

beforeEach(() => {
  opened.length = 0;
  jest.useFakeTimers();
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
});
afterEach(() => { jest.useRealTimers(); });

it('a failure that fires both events reconnects once, and the waits are 5 s then 10 s', async () => {
  await render(<Harness />);
  await act(async () => {});
  expect(opened).toHaveLength(1);

  await act(async () => { failOnNetwork(opened[0]!); });
  await act(async () => { jest.advanceTimersByTime(4_999); });
  expect(opened).toHaveLength(1);
  await act(async () => { jest.advanceTimersByTime(1); });
  await act(async () => {});
  expect(opened).toHaveLength(2);

  await act(async () => { failOnNetwork(opened[1]!); });
  await act(async () => { jest.advanceTimersByTime(9_999); });
  expect(opened).toHaveLength(2);
  await act(async () => { jest.advanceTimersByTime(1); });
  await act(async () => {});
  expect(opened).toHaveLength(3);
});

it('a 401 does not reconnect at all while the app stays in the foreground', async () => {
  await render(<Harness />);
  await act(async () => {});
  await act(async () => { const x = opened[0]!; x.readyState = 4; x.status = 401; x.onreadystatechange?.(); });
  await act(async () => { jest.advanceTimersByTime(600_000); });
  expect(opened).toHaveLength(1);
});

it('sends only invalidation to the bus for a raw Memory event; a matching fresh row can prompt only neutral Activity Center navigation', async () => {
  const { setDiscoveryViewerFromSession } = require('../../services/discoveryViewerScope.ts');
  const { freshToken } = require('../../services/apiToken.ts');
  const { subscribeNotificationEvents } = require('../../services/notificationEvents.ts');
  const watch = jest.fn();
  const off = subscribeNotificationEvents(watch);
  const show = require('../../components/NotificationToast.tsx').showNotificationToast as jest.Mock;
  const api = jest.spyOn(require('../../services/notifications.ts'), 'listNotifications');
  const viewer = 'signed-viewer';
  const raw = { id: 'private-id', userId: viewer, eventType: 'trip.memory_tagged', title: 'My private identity', body: 'private text', actionUrl: '/memory/private' };
  const send = (xhr: FakeXhr) => {
    xhr.responseText += 'event: notification.created\ndata: ' + JSON.stringify(raw) + '\n\n';
    (xhr as any).onprogress();
  };
  try {
    show.mockClear();
    setDiscoveryViewerFromSession(viewer);
    require('../../services/tagDisplayPrivacy.ts').readOwnTagChoice()('anyone');
    freshToken.mockResolvedValue('x.' + btoa(JSON.stringify({ sub: viewer })) + '.x');
    api.mockResolvedValueOnce({ ok: true, data: { notifications: [], total: 0 } });
    await render(<Harness />);
    await act(async () => {});
    await act(async () => { send(opened[0]!); });
    expect(watch).toHaveBeenLastCalledWith({ eventType: 'trip.memory_tagged' });
    expect(show).not.toHaveBeenCalled();
    expect(api).toHaveBeenLastCalledWith({ id: 'private-id', limit: 1 });
    api.mockResolvedValueOnce({ ok: true, data: { notifications: [{ ...raw, tagDisplayGrant: 'a'.repeat(64) }], total: 1 } });
    await act(async () => { send(opened[0]!); });
    expect(show).toHaveBeenCalledTimes(1);
    const notice = show.mock.calls[0][0];
    expect(notice).toMatchObject({ userId: viewer, title: 'New activity', actionUrl: '/notifications', sourceId: null, actorId: null });
    expect(JSON.stringify(notice)).not.toContain('private-id');
    expect(JSON.stringify(notice)).not.toContain('private text');
    let finish!: (r: unknown) => void;
    api.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await act(async () => { send(opened[0]!); });
    setDiscoveryViewerFromSession('next');
    await act(async () => { finish({ ok: true, data: { notifications: [{ ...raw, tagDisplayGrant: 'b'.repeat(64) }], total: 1 } }); });
    expect(show).toHaveBeenCalledTimes(1);
  } finally {
    off(); api.mockRestore(); setDiscoveryViewerFromSession(null); freshToken.mockResolvedValue('tok');
  }
});

it.each(['trip.memory_tagged','pulse.user_tagged','telegraph.mention'])('validates minimal %s SSE in camel and snake case without forwarding protected content', async eventType => {
  const { setDiscoveryViewerFromSession } = require('../../services/discoveryViewerScope.ts');
  const { readOwnTagChoice } = require('../../services/tagDisplayPrivacy.ts');
  const { freshToken } = require('../../services/apiToken.ts');
  const emit = jest.fn();
  const off = require('../../services/notificationEvents.ts').subscribeNotificationEvents(emit);
  const show = require('../../components/NotificationToast.tsx').showNotificationToast as jest.Mock;
  const api = jest.spyOn(require('../../services/notifications.ts'), 'listNotifications');
  const viewer = 'same-viewer';
  try {
    show.mockClear(); setDiscoveryViewerFromSession(viewer); readOwnTagChoice()('anyone');
    freshToken.mockResolvedValue('x.' + btoa(JSON.stringify({ sub: viewer })) + '.x');
    await render(<Harness />); await act(async () => {});
    const xhr = opened[0]!;
    const send = async (payload: object) => {
      await act(async () => {
        xhr.responseText += 'event: notification.created\ndata: ' + JSON.stringify(payload) + '\n\n';
        (xhr as any).onprogress();
      });
    };
    const id = 'confirmed';
    api.mockResolvedValueOnce({ ok: true, data: { notifications: [{ id, userId: viewer, eventType: 'ordinary', tagDisplayGrant: 'a'.repeat(64) }], total: 1 } });
    await send({ id, userId: viewer, eventType });
    expect(emit).toHaveBeenLastCalledWith({ eventType });
    expect(show).not.toHaveBeenCalled();
    api.mockResolvedValueOnce({ ok: true, data: { notifications: [{ id, userId: viewer, eventType, tagDisplayGrant: 'a'.repeat(64) }], total: 1 } });
    await send({ id, user_id: viewer, event_type: eventType });
    expect(emit).toHaveBeenLastCalledWith({ eventType });
    expect(api).toHaveBeenLastCalledWith({ id, limit: 1 });
    expect(show.mock.calls[0][0]).toMatchObject({ title: 'New activity', actionUrl: '/notifications', sourceId: null, actorId: null });
  } finally { off(); api.mockRestore(); setDiscoveryViewerFromSession(null); freshToken.mockResolvedValue('tok'); }
});
