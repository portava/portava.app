/**
 * Create Event → autosave really saves, and only when it should.
 *
 * THE DEFECT. Every edit scheduled a save 2.5 s later, but the timer ran the
 * FIRST render's save, whose title was always empty, so it returned at once:
 * typing never saved a draft. Only Next and Save draft did.
 *
 * A working autosave must not make anything else worse, so this also pins that
 * it never creates a second draft, writes after the host leaves or publishes,
 * overwrites a draft it could not load, drops fields a resumed draft had, or
 * writes into another account.
 *
 * Driven through the REAL screen and the REAL events service; only `fetch`, the
 * native media picker and the upload transport are faked.
 */
import React from 'react';
import { Alert, type AlertButton } from 'react-native';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import CreateEventScreen from '../create/index.tsx';

let mockParams: Record<string, string> = {};
let mockOwner = 'owner-a';
// A request is refused unless its token belongs to the signed-in viewer, so the token follows mockOwner.
const mockToken = () => `header.${btoa(JSON.stringify({ sub: mockOwner }))}.signature`;
// NOTE: intentionally exhaustive — the screen reads only these three.
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => mockParams,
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
      getSession: async () => ({ data: { session: { access_token: mockToken(), expires_at: Math.floor(Date.now() / 1000) + 3600 } } }),
      refreshSession: async () => ({ data: { session: { access_token: mockToken() } } }),
    },
  },
}));

// NOTE: intentionally exhaustive — KeyboardAvoidingView hits native modules.
jest.mock('../../../src/components/ui/KeyboardSafeView', () => ({
  KeyboardSafeScrollView: ({ children }: React.PropsWithChildren) => {
    const { View } = jest.requireActual<typeof import('react-native')>('react-native');
    return <View>{children}</View>;
  },
}));

// NOTE: intentionally exhaustive — the provider fetches /api/feature-flags; the screen reads only isEnabled.
jest.mock('../../../src/context/FeatureFlagsContext', () => ({
  useFeatureFlags: () => ({ isEnabled: () => false, isLivePlacesEnabled: () => false, loading: false }),
}));

const mockPickMedia = jest.fn();
// NOTE: intentionally exhaustive — the cover picker needs expo-image-picker's native module.
jest.mock('../../../src/hooks/useMediaPicker.ts', () => ({
  useMediaPicker: () => ({ pickMedia: mockPickMedia }),
}));

const mockUploadMedia = jest.fn();
jest.mock('../../../src/services/media', () => ({
  ...jest.requireActual('../../../src/services/media'),
  uploadMedia: (...args: unknown[]) => mockUploadMedia(...args),
}));

// The Privacy step reads the viewer's circles and trips; neither is under test here.
jest.mock('../../../src/services/circles.ts', () => ({
  ...jest.requireActual('../../../src/services/circles.ts'), getMyCircles: async () => [],
}));
jest.mock('../../../src/services/trips.ts', () => ({
  ...jest.requireActual('../../../src/services/trips.ts'), listMyTrips: async () => [],
}));

const TITLE = 'e.g. Sunset hike at Mount Batang';
const DESCRIPTION = /^Tell people what to expect/;
/** Everything a wizard draft can hold, as the server hands it back. */
const FULL_DRAFT = {
  id: 'd1', title: 'Rooftop drinks', description: 'Bring a jacket', category: 'Nightlife', vibe: 'party',
  startsAt: '2030-06-07T20:00:00.000Z', locationName: 'Rooftop Bar', locationLat: 16.07, locationLng: 108.22,
  timezone: 'Asia/Ho_Chi_Minh', city: 'Da Nang', country: 'Vietnam', maxAttendees: 10, rsvpOptions: ['going', 'maybe'],
  safetyNotes: 'Use the north stairs', visibility: 'public', chatEnabled: true, waitlistEnabled: true, priceType: 'free',
  updatedAt: '2030-06-01T00:00:00.000Z',
};

const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
function deferred<T = unknown>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => { resolve = accept; });
  return { promise, resolve };
}

const fetchMock = jest.fn();
let draft: unknown = null;
/** Answers each write in turn; with none queued, the write succeeds. */
let answers: Array<() => Promise<unknown>> = [];
let alertSpy: jest.SpyInstance;
const originalFetch = global.fetch;
const originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;

const writes = () => fetchMock.mock.calls
  .filter(([url, init]) => String(url).includes('/api/events') && init?.method && init.method !== 'GET')
  .map(([url, init]) => ({ call: `${init.method} ${new URL(String(url), 'http://api.test').pathname}`, body: JSON.parse(init.body) }));
const calls = () => writes().map((w) => w.call);

beforeEach(() => {
  jest.useFakeTimers();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test';
  mockParams = {};
  draft = null;
  answers = [];
  mockOwner = 'owner-a';
  setDiscoveryViewerFromSession(mockOwner);
  (router.back as jest.Mock).mockClear();
  (router.replace as jest.Mock).mockClear();
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  fetchMock.mockReset().mockImplementation(async (url: string, init?: RequestInit) => {
    const { pathname } = new URL(url, 'http://api.test');
    if (pathname === '/api/events/drafts/d1' && (!init?.method || init.method === 'GET')) {
      return draft ? reply(200, draft) : reply(503, { message: 'unavailable' });
    }
    if (pathname.startsWith('/api/events') && init?.method) {
      const next = answers.shift();
      if (next) return next();
      return reply(200, { id: pathname.endsWith('/publish') ? 'ev-1' : init.method === 'PATCH' ? pathname.split('/').pop() : 'new-draft' });
    }
    return reply(404, { error: 'not_found' });
  });
  global.fetch = fetchMock as unknown as typeof fetch;
});
afterEach(async () => {
  await cleanup();
  jest.clearAllTimers();
  jest.useRealTimers();
  alertSpy.mockRestore();
  setDiscoveryViewerFromSession(null);
  global.fetch = originalFetch;
  if (originalBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = originalBase;
});

const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const type = (field: string | RegExp, value: string) => fireEvent.changeText(screen.getByPlaceholderText(field), value);
const press = (text: string) => fireEvent.press(screen.getByText(text));
const pressButton = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
async function resume() {
  mockParams = { draftId: 'd1' };
  draft = FULL_DRAFT;
  await render(<CreateEventScreen />);
  await screen.findByText('Publish event');
}

describe('typing saves the draft', () => {
  it('writes once, 2.5 s after the last edit, with what the form holds then', async () => {
    await render(<CreateEventScreen />);
    await type(TITLE, 'Roof');
    await wait(2000);
    await type(TITLE, 'Rooftop drinks');
    await type(DESCRIPTION, 'Bring a jacket');
    await wait(2400);
    expect(writes()).toEqual([]);
    await wait(200);
    expect(writes()).toEqual([{ call: 'POST /api/events/drafts', body: expect.objectContaining({ title: 'Rooftop drinks', description: 'Bring a jacket' }) }]);
    expect(screen.getByText(/^Draft saved /)).toBeTruthy();
    expect(alertSpy).not.toHaveBeenCalled();

    await type(DESCRIPTION, 'Bring two jackets');
    await wait(2600);
    expect(calls()).toEqual(['POST /api/events/drafts', 'PATCH /api/events/drafts/new-draft']);
    expect(writes()[1].body.description).toBe('Bring two jackets');
    await wait(10_000);
    expect(writes()).toHaveLength(2);
  });

  it('writes nothing without a title', async () => {
    await render(<CreateEventScreen />);
    await type(DESCRIPTION, 'Bring a jacket');
    await wait(5000);
    expect(writes()).toEqual([]);
  });

  it('holds an uncertain creation after a 500 until an explicit retry and then saves the latest edit', async () => {
    answers = [async () => reply(500, { message: 'down' })];
    await render(<CreateEventScreen />);
    await type(TITLE, 'Rooftop drinks');
    await wait(2600);
    expect(calls()).toEqual(['POST /api/events/drafts']);
    expect(screen.queryByText(/^Draft saved /)).toBeNull();
    await type(DESCRIPTION, 'Bring a jacket');
    await wait(2600);
    expect(calls()).toEqual(['POST /api/events/drafts']);
    expect(screen.queryByText(/^Draft saved /)).toBeNull();
    await pressButton('Save draft');
    expect(calls()).toEqual(['POST /api/events/drafts', 'POST /api/events/drafts']);
    expect(writes()[1].body).toMatchObject({ description: 'Bring a jacket' });
    expect(screen.getByText(/^Draft saved /)).toBeTruthy();
  });

  it('Next saves at once and leaves no second save behind', async () => {
    await render(<CreateEventScreen />);
    await type(TITLE, 'Rooftop drinks');
    await press('Next');
    await wait(5000);
    expect(calls()).toEqual(['POST /api/events/drafts']);
  });
});

describe('a limit that cannot be read', () => {
  const AGE_PROBLEM = 'Min age: enter a number such as 20.', PLACES_PROBLEM = 'Max attendees: enter a number such as 20.';

  it('is told under its field, and is neither saved nor published as no limit', async () => {
    await resume();
    while (!screen.queryByPlaceholderText('Min age')) await press('Back');
    await wait(5000);
    fetchMock.mockClear();
    await type('Min age', 'adults');
    expect(screen.getByText(AGE_PROBLEM)).toBeTruthy();
    await wait(5000);
    await press('Next');
    await pressButton('Save draft');
    expect(writes()).toEqual([]);
    expect(screen.getByText(AGE_PROBLEM)).toBeTruthy();

    await press('Back');
    await type('Leave blank for unlimited', '20 pp');
    expect(screen.getByText(PLACES_PROBLEM)).toBeTruthy();
    await type('Leave blank for unlimited', '1.000');
    expect(screen.queryByText(PLACES_PROBLEM)).toBeNull();
    await press('Next');
    await type('Min age', '18+');
    expect(screen.queryByText(AGE_PROBLEM)).toBeNull();
    while (!screen.queryByText('Publish event')) await press(screen.queryByText('Skip to preview') ? 'Skip to preview' : 'Next');
    expect(screen.getByText(/^Age 18\+$/)).toBeTruthy();
    await press('Publish event');
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/event/ev-1'));
    expect(writes().at(-1)!).toMatchObject({ call: 'POST /api/events/drafts/d1/publish', body: { ageMin: 18, maxAttendees: 1000 } });
  });
});

describe('saves never overlap', () => {
  it('Save draft during a slow autosave updates that draft instead of creating another', async () => {
    const slow = deferred();
    answers = [() => slow.promise];
    await render(<CreateEventScreen />);
    await type(TITLE, 'Rooftop drinks');
    await wait(2600);
    await type(TITLE, 'Rooftop dinner');
    await act(async () => { void pressButton('Save draft'); });
    await wait(100);
    expect(calls()).toEqual(['POST /api/events/drafts']);
    await act(async () => { slow.resolve(reply(200, { id: 'new-draft' })); });
    await waitFor(() => expect(alertSpy).toHaveBeenCalledWith('Draft saved', expect.any(String), expect.any(Array)));
    expect(calls()).toEqual(['POST /api/events/drafts', 'PATCH /api/events/drafts/new-draft']);
    expect(writes()[1].body.title).toBe('Rooftop dinner');
  });

  it('Publish waits for a save in flight, publishes that draft, and writes nothing after it', async () => {
    const slow = deferred();
    await resume();
    await press('Back');
    answers = [() => slow.promise];
    await press('Skip to preview');
    await act(async () => { void press('Publish event'); });
    await wait(100);
    expect(calls()).toEqual(['PATCH /api/events/drafts/d1']);
    await act(async () => { slow.resolve(reply(200, { ok: true })); });
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/event/ev-1'));
    await wait(5000);
    expect(calls()).toEqual(['PATCH /api/events/drafts/d1', 'POST /api/events/drafts/d1/publish']);
  });

  it('Publish drops a save that is still waiting', async () => {
    await resume();
    await pressButton('Leave event creation');
    await act(async () => { alertSpy.mock.calls[0][2].find((a: AlertButton) => a.style === 'cancel').onPress?.(); });
    const slow = deferred();
    answers = [() => slow.promise];
    await act(async () => { void press('Publish event'); });
    await wait(5000);
    expect(calls()).toEqual(['POST /api/events/drafts/d1/publish']);
    await act(async () => { slow.resolve(reply(200, { id: 'ev-1' })); });
  });
});

describe('leaving', () => {
  const choose = async (label: string) => act(async () => {
    await alertSpy.mock.calls[0][2].find((a: AlertButton) => a.text === label).onPress?.();
  });

  it('creates no draft while the dialog is open or after Discard', async () => {
    await render(<CreateEventScreen />);
    await type(TITLE, 'Rooftop drinks');
    await pressButton('Leave event creation');
    expect(alertSpy.mock.calls[0][1]).toContain('No draft will be created.');
    await wait(5000);
    expect(writes()).toEqual([]);
    await choose('Discard');
    await wait(5000);
    expect(writes()).toEqual([]);
  });

  it('saves the edit after all when the host stays', async () => {
    await render(<CreateEventScreen />);
    await type(TITLE, 'Rooftop drinks');
    await pressButton('Leave event creation');
    await choose('Cancel');
    await wait(2600);
    expect(calls()).toEqual(['POST /api/events/drafts']);
  });

  it('writes nothing once the screen is gone', async () => {
    await render(<CreateEventScreen />);
    await type(TITLE, 'Rooftop drinks');
    await cleanup();
    await wait(5000);
    expect(writes()).toEqual([]);
  });

  it('writes nothing into an account that signed in after the edit', async () => {
    await render(<CreateEventScreen />);
    await type(TITLE, 'Rooftop drinks');
    await act(async () => { mockOwner = 'owner-b'; setDiscoveryViewerFromSession(mockOwner); });
    await wait(5000);
    expect(writes()).toEqual([]);
    expect(screen.getByPlaceholderText(TITLE).props.value).toBe('');
    await type(DESCRIPTION, 'Typed by owner-b');
    await wait(2600);
    expect(writes()).toEqual([]);
    await type(TITLE, 'A different walk');
    await wait(2600);
    expect(calls()).toEqual(['POST /api/events/drafts']);
    expect(writes()[0].body).toMatchObject({ title: 'A different walk', description: 'Typed by owner-b' });
  });

  it('drops a queued save when the account changes before its turn', async () => {
    const slow = deferred();
    answers = [() => slow.promise];
    await render(<CreateEventScreen />);
    await type(TITLE, 'Rooftop drinks');
    await press('Next');
    await act(async () => { void pressButton('Save draft'); });
    await act(async () => { mockOwner = 'owner-b'; setDiscoveryViewerFromSession(mockOwner); });
    await act(async () => { slow.resolve(reply(200, { id: 'new-draft' })); });
    await wait(5000);
    expect(calls()).toEqual(['POST /api/events/drafts']);
    expect(alertSpy).not.toHaveBeenCalled();
  });
});

describe('a resumed draft', () => {
  it('keeps every field it had when an edit autosaves', async () => {
    await resume();
    for (let i = 0; i < 8; i++) await press('Back');
    await type(DESCRIPTION, 'Bring two jackets');
    await wait(2600);
    expect(calls()).toHaveLength(1);
    const { id, updatedAt, ...fields } = FULL_DRAFT;
    expect(writes()[0].call).toBe(`PATCH /api/events/drafts/${id}`);
    expect(JSON.stringify(writes()[0].body)).not.toContain(updatedAt);
    expect(writes()[0].body).toEqual({ ...fields, description: 'Bring two jackets', showHeaderPublicly: true });
  });

  it('retries an update on the next edit of the same known draft and preserves zero coordinates', async () => {
    mockParams = { draftId: 'd1' };
    draft = { ...FULL_DRAFT, locationLat: 0, locationLng: 0 };
    answers = [async () => reply(500, { message: 'down' })];
    await render(<CreateEventScreen />);
    await screen.findByText('Publish event');
    for (let i = 0; i < 8; i++) await press('Back');
    await type(DESCRIPTION, 'First change');
    await wait(2600);
    expect(calls()).toEqual(['PATCH /api/events/drafts/d1']);
    expect(screen.queryByText(/^Draft saved /)).toBeNull();
    await type(DESCRIPTION, 'Second change');
    await wait(2600);
    expect(calls()).toEqual(['PATCH /api/events/drafts/d1', 'PATCH /api/events/drafts/d1']);
    expect(writes()[1].body).toMatchObject({ description: 'Second change', locationLat: 0, locationLng: 0 });
    expect(screen.getByText(/^Draft saved /)).toBeTruthy();
  });

  it('is never overwritten by the empty form when it could not be loaded', async () => {
    mockParams = { draftId: 'd1' };
    await render(<CreateEventScreen />);
    await wait(100);
    await type(TITLE, 'Something else');
    await pressButton('Save draft');
    expect(screen.queryByText(/^Draft saved /)).toBeNull();
    await wait(5000);
    await press('Next');
    await wait(5000);
    expect(writes()).toEqual([]);
  });
});
