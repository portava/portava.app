import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { SafeReturnSetupSheet } from '../safeReturn/SafeReturnSetupSheet.tsx';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, observedOwnerAccessToken, seedObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';

jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
jest.mock('../../services/apiToken.ts', () => ({
  ...jest.requireActual('../../services/apiToken.ts'), freshToken: async () => mockToken,
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, left: 0, bottom: 0, right: 0 }),
}));

let mockToken = '';
const originalFetch = global.fetch;
const originalURL = process.env.EXPO_PUBLIC_API_BASE_URL;
const response = (body: unknown) => ({ status: 200, ok: true, json: async () => body });
/** The reads of the contacts that wait for an answer, in the order they were sent. */
const reads: Array<(names: string[]) => void> = [];

beforeEach(() => {
  mockToken = observedOwnerAccessToken('first', 'session-first');
  setDiscoveryViewerFromSession('first');
  seedObservedOwnerSession('first', 'session-first');
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://safe.test';
  reads.length = 0;
  global.fetch = jest.fn(async (url: unknown) => {
    const path = new URL(String(url), 'https://safe.test').pathname;
    if (path.endsWith('/sessions/active')) return response({ session: null });
    if (path.endsWith('/trusted-contacts')) return new Promise((answer) => {
      reads.push((names) => answer(response({ contacts: names.map((displayName) => ({ userId: `id-${displayName}`, displayName })) })));
    });
    throw new Error('unexpected path');
  }) as unknown as typeof fetch;
});
afterEach(async () => {
  await cleanup(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null);
  global.fetch = originalFetch;
  if (originalURL === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = originalURL;
});

it('keeps the newer list of contacts when the older read answers last', async () => {
  await render(<SafeReturnSetupSheet visible onClose={() => {}} onStarted={() => {}} planItemId="plan" tripId="trip" />);
  await waitFor(() => expect(reads).toHaveLength(1));
  // Somebody was blocked meanwhile: Discovery becomes anonymous for a moment, and the open form reads its contacts again.
  await act(async () => { setDiscoveryViewerFromSession(null); });
  await act(async () => { setDiscoveryViewerFromSession('first'); });
  await waitFor(() => expect(reads.length).toBeGreaterThan(1));
  const [older, ...newer] = reads;
  await act(async () => { for (const answer of newer) answer(['Anna']); });
  await act(async () => { older!(['Anna', 'Blocked Bob']); });
  await fireEvent.press(await screen.findByText('Alert Trusted Circle'));
  expect(await screen.findByText('Anna')).toBeTruthy();
  expect(screen.queryByText('Blocked Bob')).toBeNull();
});
