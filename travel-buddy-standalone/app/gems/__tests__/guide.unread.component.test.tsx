/**
 * A Local Guide's page when the profile cannot be read.
 *
 * Every failure was shown as "Guide not found", also while the server was busy.
 * Only the answer "not found" says that now; anything else offers a retry.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react-native';
import GuideProfileScreen from '../guide.tsx';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({ userId: 'guide-1' }),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/hooks/useHiddenGems', () => ({
  ...jest.requireActual('../../../src/hooks/useHiddenGems'),
  useGemList: () => ({ gems: [], loading: false, error: null, refresh: jest.fn() }),
}));

const FAILED = 'This guide could not be loaded.';
const originalFetch = global.fetch;
const answer = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body }) as Response;
const guide = answer(200, { guide: { user_id: 'guide-1', guide_level: 3, city_expertise: ['Da Nang'], status: 'active' } });
let server: jest.Mock;
beforeEach(() => { server = jest.fn(); global.fetch = server as unknown as typeof fetch; });
afterEach(() => { global.fetch = originalFetch; });

it.each([
  ['a busy server', () => server.mockResolvedValueOnce(answer(503, { error: 'db_error', message: 'relation "x" is locked' }))],
  ['no connection', () => server.mockRejectedValueOnce(new TypeError('Load failed'))],
  ['an answer that is no JSON', () => server.mockResolvedValueOnce({ ok: false, status: 502, json: async () => { throw new SyntaxError('<html>'); } })],
])('%s: the guide is not called missing, and a retry shows the page', async (_what, fail) => {
  fail();
  server.mockResolvedValue(guide);
  await render(<GuideProfileScreen />);
  await screen.findByText(FAILED);
  expect(screen.queryByText('Guide not found')).toBeNull();
  await fireEvent.press(screen.getByText('Try again'));
  await screen.findByText('Expert in: Da Nang');
  expect(screen.queryByText(FAILED)).toBeNull();
});

it.each(['not_found', 'feature_disabled'])('CONTROL: %s says that there is no such guide', async (error) => {
  server.mockResolvedValue(answer(404, { error }));
  await render(<GuideProfileScreen />);
  await screen.findByText('Guide not found');
  expect(screen.queryByText('Try again')).toBeNull();
});
