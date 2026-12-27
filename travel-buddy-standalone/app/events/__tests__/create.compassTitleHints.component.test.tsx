/**
 * Create Event — "Compass suggests" under the title belongs to the title that
 * is in the field now.
 *
 * The 600 ms debounce cleared its timer but not a request already sent, so a
 * late answer to an earlier title replaced the later one's suggestions, and
 * came back after the title had been cleared.
 *
 * Driven through the REAL Compass service; only `fetch` and the session are faked.
 */
import React from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react-native';

// NOTE: intentionally exhaustive — a new event, no params.
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => ({}),
  usePathname: () => '/events/create',
}));
// NOTE: intentionally exhaustive — requireActual pulls native modules unavailable in jest-expo.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — requireActual would construct the real
// Supabase client, whose auto-refresh timer outlives the test environment.
jest.mock('../../../src/lib/supabase', () => ({
  isSupabaseConfigured: true,
  authedClient: () => null,
  supabase: {
    auth: {
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: jest.fn() } } }),
      getSession: async () => ({ data: { session: { access_token: 'tok', expires_at: Math.floor(Date.now() / 1000) + 3600 } } }),
      refreshSession: async () => ({ data: { session: { access_token: 'tok' } } }),
    },
  },
}));
// NOTE: intentionally exhaustive — KeyboardAvoidingView hits native modules.
jest.mock('../../../src/components/ui/KeyboardSafeView', () => ({
  KeyboardSafeScrollView: ({ children }: any) => {
    const { View } = require('react-native');
    return <View>{children}</View>;
  },
}));
// NOTE: intentionally exhaustive — the cover picker needs expo-image-picker's native module.
jest.mock('../../../src/hooks/useMediaPicker.ts', () => ({
  useMediaPicker: () => ({ pickMedia: jest.fn(async () => null), pickerElement: null }),
}));

import CreateEventScreen from '../create/index';

const asked: Array<{ title: string; answer: (category: string) => Promise<void> }> = [];
let ui: Awaited<ReturnType<typeof render>>;

beforeAll(() => { process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test'; });
beforeEach(() => {
  jest.useFakeTimers();
  asked.length = 0;
  (globalThis as any).fetch = jest.fn((url: string, init: RequestInit = {}) => {
    if (!String(url).endsWith('/api/compass/create-suggestions')) {
      return Promise.resolve({ ok: false, status: 404, json: async () => ({ error: 'not_found' }) });
    }
    return new Promise((resolve) => {
      asked.push({
        title: JSON.parse(String(init.body)).titleDraft,
        answer: (category) => act(async () => {
          resolve({ ok: true, status: 200, json: async () => ({ suggestions: [{ category, vibe: '', reason: 'title' }] }) });
        }),
      });
    });
  });
});
afterEach(async () => { await cleanup(); jest.clearAllTimers(); jest.useRealTimers(); });

async function open() {
  ui = await render(<CreateEventScreen />);
  await act(async () => {});
}
async function typeTitle(title: string) {
  await act(async () => { fireEvent.changeText(ui.getByPlaceholderText('e.g. Sunset hike at Mount Batang'), title); });
  await act(async () => { jest.advanceTimersByTime(700); });
  await act(async () => {});
}
const hint = (category: string) => ui.queryByLabelText(`Dismiss ${category} suggestion`);

it('keeps the current title\'s suggestions when an earlier title is answered late', async () => {
  await open();
  await typeTitle('Sunset hike');
  await typeTitle('Street food');
  expect(asked.map((a) => a.title)).toEqual(['Sunset hike', 'Street food']);
  await asked[1].answer('food');
  expect(hint('food')).toBeTruthy();
  await asked[0].answer('hiking');
  expect(hint('hiking')).toBeNull();
  expect(hint('food')).toBeTruthy();
});

it('shows nothing for a title that has been cleared', async () => {
  await open();
  await typeTitle('Sunset hike');
  await typeTitle('');
  await asked[0].answer('hiking');
  expect(hint('hiking')).toBeNull();
});
