/**
 * "Ask to join" shows what the server answers. Somebody who was invited, or let in, since the page was opened is not told
 * to wait for the organiser. The real panel and the real service; only the network is a stand-in.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

// NOTE: exhaustive-by-design — the service reads only isSupabaseConfigured, and the real module drags SecureStore in.
jest.mock('../../../lib/supabase.ts', () => ({ isSupabaseConfigured: true, supabase: {}, authedClient: () => ({}) }));
// NOTE: intentionally exhaustive — apiToken reaches the Supabase auth session.
jest.mock('../../../services/apiToken.ts', () => ({ freshToken: async () => 'test-token' }));

import { SharedMomentJoinPanel } from '../SharedMomentJoinPanel.tsx';
import type { SharedMomentPreview } from '../../../services/sharedMoments.ts';

const SM = '55555555-5555-4555-8555-555555555555';
const WAITING = 'Your request is waiting for the organiser.', INVITED = 'You were invited to this Moment';
const preview = {
  moment: { id: SM, title: 'Sunset at the pier', description: null, placeDayId: null, placeId: 'p1', tripId: null, joinPolicy: 'approval_required', status: 'active', createdAt: 'x', updatedAt: 'x', role: null },
  myStatus: null, myRole: null,
} as unknown as SharedMomentPreview;

let answers: Array<{ status: number; json: unknown }> = [], asked: string[] = [];
const onJoined = jest.fn();
const realFetch = globalThis.fetch, realBase = process.env.EXPO_PUBLIC_API_BASE_URL;
beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test';
  (globalThis as { fetch: unknown }).fetch = async (url: string) => {
    asked.push(String(url).replace('http://api.test/api/shared-moments/', ''));
    const next = answers.shift();
    if (!next) throw new TypeError('Network request failed');
    return { ok: next.status < 300, status: next.status, json: async () => next.json };
  };
});
afterAll(() => {
  (globalThis as { fetch: unknown }).fetch = realFetch;
  if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
});
beforeEach(() => { answers = []; asked = []; onJoined.mockReset(); jest.spyOn(Alert, 'alert').mockImplementation(() => {}); });
afterEach(() => jest.restoreAllMocks());

async function askWith(status: number, json: unknown) {
  answers.push({ status, json });
  await render(<SharedMomentJoinPanel preview={preview} onJoined={onJoined} />);
  await act(async () => { fireEvent.press(screen.getByTestId('moment-request-join')); });
}

it('somebody who was invited meanwhile gets the invitation, and can accept it', async () => {
  await askWith(200, { ok: true, status: 'invited', idempotent: true });
  expect(screen.getByText(INVITED)).toBeTruthy();
  expect(screen.queryByText(WAITING)).toBeNull();
  answers.push({ status: 200, json: { ok: true, status: 'accepted' } });
  await act(async () => { fireEvent.press(screen.getByTestId('moment-invite-accept')); });
  expect(asked).toEqual([`${SM}/request`, `${SM}/respond`]);
  expect(onJoined).toHaveBeenCalledTimes(1);
});

it('somebody who was let in meanwhile is taken into the Moment', async () => {
  await askWith(200, { ok: true, status: 'accepted', idempotent: true });
  expect(onJoined).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(WAITING)).toBeNull();
});

it('a request that waits says so, also when the server names no status', async () => {
  await askWith(201, { ok: true });
  expect(screen.getByText(WAITING)).toBeTruthy();
  expect(onJoined).not.toHaveBeenCalled();
});

it('a refused request says so and can be sent again', async () => {
  await askWith(409, { error: 'conflict' });
  expect(Alert.alert).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('moment-request-join')).toBeTruthy();
  expect(screen.queryByText(WAITING)).toBeNull();
});
