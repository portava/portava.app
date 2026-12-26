/**
 * Pending posts — "Release now", "Cancel", and what is offered for a cancelled post.
 *
 * Drives the real page and the real services/posts.ts against a stand-in for the
 * server. Each case looks at what the server then holds, what the page then
 * shows, and what the author was told before and after. What the real server does
 * is tested in artifacts/api-server/src/test/db/waitingPostButtons.db.test.ts.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import * as Location from 'expo-location';

jest.mock('../../src/lib/supabase.ts', () => require('../../src/services/__tests__/observedAuthStub.ts'));
// NOTE: intentionally exhaustive; the tab bar's animated context is not under test.
jest.mock('../../src/hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => undefined, NavBarFiller: () => null }));
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn(), back: jest.fn() } }));
jest.mock('expo-location', () => ({
  ...jest.requireActual('expo-location'),
  getForegroundPermissionsAsync: jest.fn(async () => ({ status: 'granted' })), hasServicesEnabledAsync: jest.fn(async () => true),
}));

import { router } from 'expo-router';
import { _setTestSupabase, _resetTestSupabase } from '../../src/services/apiToken.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession, observedOwnerAccessToken } from '../../src/services/__tests__/observedOwnerSessionFixture.ts';
import { setDiscoveryViewerFromSession } from '../../src/services/discoveryViewerScope.ts';
import { UNCONFIRMED_CHANGE } from '../../src/lib/errorCopy.ts';
import PendingPosts from '../pending-posts.tsx';

type Row = Record<string, unknown> & { id: string; post_status: string };
const realFetch = global.fetch, originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const PLACE_STAYS = 'Your post is published without its location, but the place it had added could not be removed yet. Please try again.';
const UNDER_REVIEW = 'This post is under review. It goes out only if it is approved.';
let rows: Row[], alerts: jest.SpyInstance;
/** What happens to the next request that changes something, before the server looks at it. */
let meanwhile: (() => void) | null, answerLost: boolean, canceledUnreadable: boolean, placeStays: boolean;

const row = (post_status: string, over: object = {}): Row => ({
  id: 'p1', content: 'paper lantern drift', visibility: 'public', post_status, location_privacy_mode: 'delayed_until_exit',
  location_name: 'Lantern Kiosk', location_city: 'Testhaven', location_country: 'Nowhere', location_lat: -31.2, location_lng: -98.1, geofence_radius_meters: 400, ...over,
});
const reply = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body }) as unknown as Response;

/** The routes of the server that these buttons ask, as far as the page can tell. */
function server(method: string, path: string, body: any): Response {
  if (path === '/api/posts/pending') {
    return reply(200, { posts: rows.filter((r) => r.post_status.startsWith('pending_')), canceled: canceledUnreadable ? null : rows.filter((r) => r.post_status === 'canceled') });
  }
  meanwhile?.();
  const [, id, what] = /^\/api\/posts\/([^/]+)\/?(.*)$/.exec(path)!;
  const post = rows.find((r) => r.id === id)!;
  const to = (state: object) => { Object.assign(post, state); return reply(200, post); };
  if (method === 'DELETE') { rows = rows.filter((r) => r !== post); return reply(204, null); }
  if (post.post_status === 'pending_safety_review') return reply(403, { error: 'forbidden', message: UNDER_REVIEW });
  if (what === 'publish-now-without-location') {
    const out = to({ post_status: 'published', location_privacy_mode: 'hidden' });
    return placeStays ? reply(503, { error: 'degraded_unavailable', message: PLACE_STAYS }) : out;
  }
  if (what === 'cancel-delayed-publish') return to({ post_status: 'canceled' });
  if (what === 'location-privacy' && body.makePrivate === true) return to({ post_status: 'published', visibility: 'private' });
  if (what === 'location-privacy' && body.locationPrivacyMode === 'delayed_until_exit') return to({ post_status: 'pending_location_exit' });
  return reply(404, { error: 'not_found', message: 'no such thing' });
}

beforeEach(() => {
  jest.clearAllMocks();
  setDiscoveryViewerFromSession('a');
  seedObservedOwnerSession('a', 'login');
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  const session = { access_token: observedOwnerAccessToken('a', 'login'), expires_at: Math.floor(Date.now() / 1000) + 3600 };
  _setTestSupabase({ auth: { getSession: async () => ({ data: { session } }) } } as any);
  meanwhile = null; answerLost = false; canceledUnreadable = false; placeStays = false;
  alerts = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  global.fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
    const method = String(init.method ?? 'GET').toUpperCase();
    const answer = server(method, String(url).replace('https://api.test', ''), init.body ? JSON.parse(String(init.body)) : undefined);
    if (answerLost && method !== 'GET') throw new TypeError('Network request failed');
    return answer;
  }) as any;
});
afterEach(async () => {
  await act(async () => {});
  global.fetch = realFetch;
  alerts.mockRestore();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  _resetTestSupabase();
  if (originalBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = originalBase;
});

async function open(...held: Row[]): Promise<void> {
  rows = held;
  await render(<PendingPosts />);
  await screen.findAllByText(/paper lantern/);
}
/** Press a button of the card, and answer the question that it asks with the button of this name. */
async function press(button: string, answer: string): Promise<string> {
  await fireEvent.press(screen.getByText(button));
  const [, text, ways] = alerts.mock.calls.at(-1)! as [string, string, Array<{ text: string; onPress?: () => Promise<void> }>];
  await act(async () => { await ways.find((way) => way.text === answer)!.onPress!(); });
  return text;
}
const offered = () => ['Release now', 'Make private', 'Cancel', 'Post again', 'Edit', 'Delete'].filter((label) => screen.queryAllByText(label).length > 0);
const states = () => rows.map((r) => r.post_status);
/** The windows after the question: what the author was told about the outcome. */
const told = () => alerts.mock.calls.slice(1).map(([title, text]) => `${title}: ${text}`);

describe('"Release now" says what will happen', () => {
  it.each([
    [{}, 'Everybody will be able to see this post now. The place is not named, but Testhaven, Nowhere stays on it.'],
    [{ visibility: 'trip_only' }, 'The people on your trip will be able to see this post now. The place is not named, but Testhaven, Nowhere stays on it.'],
    [{ visibility: 'private' }, 'Only you will see this post. The place is not named, but Testhaven, Nowhere stays on it.'],
    [{ location_name: null }, 'Everybody will be able to see this post now. Testhaven, Nowhere stays on it.'],
    [{ location_city: null, location_country: null }, 'Everybody will be able to see this post now. The place is not named.'],
    [{ location_name: null, location_city: null, location_country: null }, 'Everybody will be able to see this post now.'],
  ])('%j', async (over, text) => {
    await open(row('pending_location_exit', over));
    expect(await press('Release now', 'Release now')).toBe(text);
    expect(states()).toEqual(['published']);
    expect(screen.queryByText('paper lantern drift')).toBeNull();
    expect(told()).toEqual([]);
  });
});

describe('a post under review', () => {
  it('says why it cannot be published, and offers to delete it and nothing else', async () => {
    await open(row('pending_safety_review'));
    expect(screen.getByText('Under review')).toBeTruthy();
    expect(screen.getByText(/It goes out only if it is approved/)).toBeTruthy();
    expect(offered()).toEqual(['Delete']);
    await press('Delete', 'Delete');
    expect(rows).toEqual([]);
    expect(await screen.findByText('No pending posts')).toBeTruthy();
  });

  it.each([['Release now', 'Release now', 'Could not publish'], ['Cancel', 'Cancel post', 'Could not cancel'], ['Make private', 'Make private', 'Not made private']])(
    'that was held after the page was opened: "%s" says why, and the page shows it', async (button, answer, title) => {
      await open(row('pending_location_exit'));
      meanwhile = () => { rows[0]!.post_status = 'pending_safety_review'; };
      await press(button, answer);
      expect(states()).toEqual(['pending_safety_review']);
      expect(told()).toEqual([expect.stringMatching(new RegExp(`^${title}: .*It goes out only if it is approved`))]);
      expect(await screen.findByText('Under review')).toBeTruthy();
      expect(offered()).toEqual(['Delete']);
    });
});

describe('a cancelled post', () => {
  it('is where "Cancel" says it will be, and can be edited there', async () => {
    await open(row('pending_location_exit'));
    expect(offered()).toEqual(['Release now', 'Make private', 'Cancel']);
    expect(await press('Cancel', 'Cancel post')).toBe("The post won't be published. You'll find it on this page under Cancelled, where you can edit it and post it again.");
    expect(states()).toEqual(['canceled']);
    expect(await screen.findByText('Only you can see these.')).toBeTruthy();
    expect(screen.getByText('paper lantern drift')).toBeTruthy();
    expect(offered()).toEqual(['Post again', 'Edit', 'Delete']);
    await fireEvent.press(screen.getByText('Edit'));
    expect(router.push).toHaveBeenLastCalledWith('/post/edit/p1');
  });

  it('is posted again now', async () => {
    await open(row('canceled'));
    expect(await press('Post again', 'Post now')).toBe([
      'Everybody will be able to see this post.', 'Post now: The place is not named, but Testhaven, Nowhere stays on it.',
      "After I leave: Your post waits until you've left this spot. Others may then see the place for up to 24 hours — after that, only your city and country.",
    ].join('\n\n'));
    expect(states()).toEqual(['published']);
    expect(await screen.findByText('No pending posts')).toBeTruthy();
  });

  it('or waits again until its author has left', async () => {
    await open(row('canceled'));
    await press('Post again', 'After I leave');
    expect(states()).toEqual(['pending_location_exit']);
    expect(await screen.findByText('Waiting to leave')).toBeTruthy();
    expect(offered()).toEqual(['Release now', 'Make private', 'Cancel']);
  });

  it('whose place was not to be named: nobody is told that it will be', async () => {
    await open(row('canceled', { location_privacy_mode: 'city_only' }));
    const text = await press('Post again', 'After I leave');
    expect(text).toContain("After I leave: Your post waits until you've left this spot. The place is not named, but Testhaven, Nowhere stays on it.");
    expect(text).not.toContain('24 hours');
  });

  it.each([['the post has no position', { location_lat: null, location_lng: null }, true], ['this phone may not use the location', {}, false]])(
    'is not offered a wait that would never end: %s', async (_why, over, allowed) => {
      if (!allowed) jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValue({ status: 'denied' } as never);
      await open(row('canceled', over));
      await fireEvent.press(screen.getByText('Post again'));
      expect(alerts.mock.calls[0]![2].map((way: { text: string }) => way.text)).toEqual(['Not now', 'Post now']);
      jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValue({ status: 'granted' } as never);
    });

  it('is listed below the posts that wait, under its own heading', async () => {
    await open(row('canceled', { id: 'p2', content: 'paper lantern tide' }), row('pending_location_exit'));
    expect(screen.getAllByText(/^(paper lantern|Only you can see)/).map((node) => node.props.children)).toEqual(['paper lantern drift', 'Only you can see these.', 'paper lantern tide']);
  });

  it('that could not be read is not reported as none', async () => {
    canceledUnreadable = true;
    await open(row('pending_location_exit'));
    expect(screen.getByText('Your cancelled posts could not be loaded.')).toBeTruthy();
    rows = []; canceledUnreadable = false;
    await fireEvent.press(screen.getByText(/try again/i));
    expect(await screen.findByText('No pending posts')).toBeTruthy();
  });
});

it('what is still to be done can be tried again, although the post has left the list', async () => {
  await open(row('pending_location_exit'));
  placeStays = true;
  await press('Release now', 'Release now');
  expect(await screen.findByText('No pending posts')).toBeTruthy();
  expect(told()).toEqual([`Could not publish: ${PLACE_STAYS}`]);
  placeStays = false;
  const asked = jest.mocked(global.fetch).mock.calls.length;
  await act(async () => { await alerts.mock.calls.at(-1)![2].find((way: { text: string }) => way.text === 'Try again').onPress(); });
  expect(jest.mocked(global.fetch).mock.calls.slice(asked).map(([url]) => String(url))).toContain('https://api.test/api/posts/p1/publish-now-without-location');
  expect(told()).toHaveLength(1);
});

it('a refusal is not offered again', async () => {
  await open(row('pending_location_exit'));
  meanwhile = () => { rows[0]!.post_status = 'pending_safety_review'; };
  await press('Release now', 'Release now');
  expect(alerts.mock.calls.at(-1)![2].map((way: { text: string }) => way.text)).toEqual(['OK']);
});

it('an answer that is lost on the way is not reported as a failure', async () => {
  await open(row('pending_location_exit'));
  answerLost = true;
  await press('Release now', 'Release now');
  expect(states()).toEqual(['published']);
  expect(told()).toEqual([`Not confirmed: ${UNCONFIRMED_CHANGE}`]);
  expect(await screen.findByText('No pending posts')).toBeTruthy();
});
