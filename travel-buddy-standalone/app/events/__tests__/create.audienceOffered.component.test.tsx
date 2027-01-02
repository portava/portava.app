/**
 * Create Event does not offer "Circle members" and "Trip crew". The database cannot store either label yet, so the
 * server refuses them. An older draft can still hold one: it is never made wider by itself, and the host is asked to choose.
 */
import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';

// NOTE: intentionally exhaustive — resume draft d1.
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => ({ draftId: 'd1' }),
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

// NOTE: intentionally exhaustive — the provider fetches /api/feature-flags; the screen reads only isEnabled.
jest.mock('../../../src/context/FeatureFlagsContext', () => ({
  useFeatureFlags: () => ({ isEnabled: () => false, isLivePlacesEnabled: () => false, loading: false }),
}));

// NOTE: intentionally exhaustive — the cover picker needs expo-image-picker's native module.
jest.mock('../../../src/hooks/useMediaPicker.ts', () => ({
  useMediaPicker: () => ({ pickMedia: jest.fn(async () => null), pickerElement: null }),
}));

const DRAFT = {
  id: 'd1', title: 'Rooftop drinks', startsAt: '2030-06-07T20:00:00.000Z', locationName: 'Rooftop Bar', maxAttendees: 8,
  visibility: 'circle', circleId: 'c1', priceType: 'free', chatEnabled: true, waitlistEnabled: true, updatedAt: '2030-06-01T00:00:00.000Z',
};
const ASK = 'An event only for a circle or a trip is not possible yet. Please choose who can see this event.';

let stored: Record<string, unknown>, sent: Record<string, any>[];
let ui: Awaited<ReturnType<typeof render>>;
beforeAll(() => { process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test'; });
beforeEach(() => {
  sent = [];
  (globalThis as any).fetch = jest.fn(async (url: string, init?: any) => {
    const { pathname } = new URL(url, 'http://api.test');
    if (pathname !== '/api/events/drafts/d1') return { ok: false, status: 404, json: async () => ({ error: 'not_found' }) } as any;
    if (init?.method === 'PATCH') sent.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ ...stored, ...sent.at(-1) }) } as any;
  });
});
afterEach(async () => { await act(async () => {}); });

async function open(over: Record<string, unknown>) {
  stored = { ...DRAFT, ...over };
  const CreateEventScreen = require('../create/index').default;
  ui = await render(<CreateEventScreen />);
}

describe('Create Event asks for an audience the database can store', () => {
  for (const visibility of ['circle', 'trip']) it(`a draft for a ${visibility} opens at the question, goes no further, and stays as it is until another choice is made`, async () => {
    await open({ visibility });
    await waitFor(() => expect(ui.getByRole('header', { name: 'Who can see this event?' })).toBeTruthy());
    expect(ui.getByText(ASK)).toBeTruthy();
    for (const label of ['Circle members', 'Trip crew', 'Which circle?', 'Which trip?']) expect(ui.queryByText(label)).toBeNull();
    await act(async () => { fireEvent.press(ui.getByText('Next')); });
    expect(ui.getByRole('header', { name: 'Who can see this event?' })).toBeTruthy();
    expect(sent.filter((b) => b.visibility !== visibility)).toEqual([]);
    await act(async () => { fireEvent.press(ui.getByText('Invite only')); });
    expect(ui.queryByText(ASK)).toBeNull();
    await act(async () => { fireEvent.press(ui.getByText('Next')); });
    await waitFor(() => expect(sent.at(-1)?.visibility).toBe('invite_only'));
    expect(sent.at(-1)?.circleId).toBeUndefined();
    expect(ui.queryByRole('header', { name: 'Who can see this event?' })).toBeNull();
  });

  it('a draft with a choice that is offered opens at the end, as before (control)', async () => {
    await open({ visibility: 'friends_only', circleId: undefined });
    await waitFor(() => expect(ui.getByText('Friends only')).toBeTruthy());
    expect(ui.queryByRole('header', { name: 'Who can see this event?' })).toBeNull();
  });
});
