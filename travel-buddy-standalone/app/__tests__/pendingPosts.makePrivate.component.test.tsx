/**
 * Pending posts — "Make private".
 *
 * The button promises that the post "will be saved to your profile but visible
 * only to you". It used to ask the server to hide the LOCATION, and the server
 * published the post to everybody.
 *
 * Drives the real screen and the real services/posts.ts against a stand-in for
 * the server, and asserts what the server was asked, what the server then holds,
 * and what the author is told. What the real server does with the request is
 * tested in artifacts/api-server/src/test/db/makePostPrivate.db.test.ts.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

const originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;
jest.mock('../../src/lib/supabase.ts', () => require('../../src/services/__tests__/observedAuthStub.ts'));
// NOTE: intentionally exhaustive — the real hook reads native scroll state.
jest.mock('../../src/hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => () => {}, NavBarFiller: () => null }));

import { _setTestSupabase, _resetTestSupabase } from '../../src/services/apiToken.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession, observedOwnerAccessToken } from '../../src/services/__tests__/observedOwnerSessionFixture.ts';
import { setDiscoveryViewerFromSession } from '../../src/services/discoveryViewerScope.ts';
import PendingPostsScreen from '../pending-posts.tsx';

const ID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const realFetch = global.fetch;

type Row = Record<string, unknown> & { id: string; visibility: string; post_status: string };
/** The server's posts, and the requests that change them. */
let rows: Row[] = [];
let asked: Array<{ method: string; path: string; body: unknown }> = [];
/** Which server answers PATCH: the repaired one, one that does not know "Make private", one that is down, one whose answer is lost on the way. */
let server: 'repaired' | 'older' | 'down' | 'answer lost' = 'repaired';
let alerts: jest.SpyInstance;

const waiting = (id: string, content: string): Row => ({
  id, author_id: 'a', content, media_urls: [], visibility: 'public', status: 'active', post_status: 'pending_location_exit',
  location_privacy_mode: 'delayed_until_exit', location_name: 'Lantern Kiosk', location_city: 'Testhaven', created_at: '2026-01-02T03:04:05Z',
});
const reply = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body }) as unknown as Response;

beforeEach(() => {
  setDiscoveryViewerFromSession('a');
  seedObservedOwnerSession('a', 'login');
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  const session = { access_token: observedOwnerAccessToken('a', 'login'), expires_at: Math.floor(Date.now() / 1000) + 3600 };
  _setTestSupabase({ auth: { getSession: async () => ({ data: { session } }) } } as any);
  rows = [waiting(ID, 'paper lantern drift'), waiting(OTHER, 'a second one')];
  asked = [];
  server = 'repaired';
  alerts = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  global.fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
    const method = String(init.method ?? 'GET').toUpperCase();
    const path = String(url).replace('https://api.test', '');
    if (path === '/api/posts/pending') return reply(200, { posts: rows.filter((r) => r.post_status.startsWith('pending_')) });
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    asked.push({ method, path, body });
    const row = rows.find((r) => path === `/api/posts/${r.id}/location-privacy`);
    if (method !== 'PATCH' || !row) return reply(404, { error: 'not_found', message: 'no such thing' });
    if (server === 'down') return reply(500, { error: 'db_error', message: 'synthetic outage' });
    if (server === 'older') {
      // The server before the repair, to the letter: it knows a location mode and nothing else, and "hidden" releases the post as it is.
      if (body?.locationPrivacyMode !== 'hidden') return reply(400, { error: 'invalid_payload', message: 'Required' });
      Object.assign(row, { post_status: 'published', location_privacy_mode: 'hidden' });
      return reply(200, row);
    }
    if (body?.makePrivate !== true && body?.locationPrivacyMode !== 'hidden') return reply(400, { error: 'invalid_payload', message: 'Required' });
    Object.assign(row, { post_status: 'published', visibility: 'private', location_privacy_mode: 'hidden' });
    if (server === 'answer lost') throw new TypeError('Network request failed');
    return reply(200, row);
  }) as any;
});

afterEach(async () => {
  await act(async () => {});
  global.fetch = realFetch;
  alerts.mockRestore();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  _resetTestSupabase();
  if (originalBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = originalBase;
});

/** Tap "Make private" on the first post and confirm the question. */
async function makeFirstPostPrivate(): Promise<void> {
  await render(<PendingPostsScreen />);
  await screen.findByText('paper lantern drift');
  await act(async () => { fireEvent.press(screen.getAllByText('Make private')[0]!); });
  const [title, promise, buttons] = alerts.mock.calls.at(-1)!;
  expect([title, promise]).toEqual(['Make post private?', 'The post will be saved to your profile but visible only to you.']);
  await act(async () => { await buttons.find((b: any) => b.text === 'Make private').onPress(); });
}
const heldByTheServer = () => { const { visibility, post_status } = rows.find((r) => r.id === ID)!; return { visibility, post_status }; };
const told = () => alerts.mock.calls.slice(1).map(([title, text]) => `${title}: ${text}`);

test('one request, which names the intent; the post is private and leaves the list', async () => {
  await makeFirstPostPrivate();
  expect(asked).toEqual([{ method: 'PATCH', path: `/api/posts/${ID}/location-privacy`, body: { makePrivate: true } }]);
  expect(heldByTheServer()).toEqual({ visibility: 'private', post_status: 'published' });
  await waitFor(() => expect(screen.queryByText('paper lantern drift')).toBeNull());
  expect(screen.getByText('a second one')).toBeTruthy();
  expect(told()).toEqual([]);
});

test('a server that does not know "Make private" refuses it: the post still waits, and the author is told', async () => {
  server = 'older';
  await makeFirstPostPrivate();
  expect(heldByTheServer()).toEqual({ visibility: 'public', post_status: 'pending_location_exit' });
  expect(screen.getByText('paper lantern drift')).toBeTruthy();
  expect(told()).toEqual(['Not made private: This post could not be made private. It has not been published: it is still waiting here.']);
});

test('a server that fails: the same', async () => {
  server = 'down';
  await makeFirstPostPrivate();
  expect(heldByTheServer()).toEqual({ visibility: 'public', post_status: 'pending_location_exit' });
  expect(screen.getByText('paper lantern drift')).toBeTruthy();
  expect(told()).toEqual(['Not made private: This post could not be made private. It has not been published: it is still waiting here.']);
});

test('an answer that is lost on the way is not reported as "still waiting"', async () => {
  server = 'answer lost';
  await makeFirstPostPrivate();
  expect(heldByTheServer()).toEqual({ visibility: 'private', post_status: 'published' });
  await waitFor(() => expect(screen.queryByText('paper lantern drift')).toBeNull());
  expect(told()).toEqual(['No longer waiting: This post is not waiting any more and may already be published. Look for it on your profile.']);
});

test('without a connection nothing is claimed', async () => {
  await render(<PendingPostsScreen />);
  await screen.findByText('paper lantern drift');
  await act(async () => { fireEvent.press(screen.getAllByText('Make private')[0]!); });
  global.fetch = jest.fn(async () => { throw new TypeError('Network request failed'); }) as any;
  await act(async () => { await alerts.mock.calls.at(-1)![2].find((b: any) => b.text === 'Make private').onPress(); });
  expect(screen.getByText('paper lantern drift')).toBeTruthy();
  expect(told()).toEqual(['Not confirmed: We could not check whether this post is private now. Open this page again when you are online.']);
});
