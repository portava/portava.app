/**
 * Create Event → the header, cover and suggestion controls work with a screen
 * reader (roadmap item 40, full-screen wizard).
 *
 * THE DEFECT. Five icon-only controls had no name or role, and the cover's
 * remove button sat INSIDE the cover picker's press target. A press target is
 * one accessibility element, so VoiceOver and TalkBack could not reach the
 * remove button at all.
 *
 * Driven through the REAL screen and the REAL events and Compass services; only
 * `fetch`, the native media picker and the upload transport are faked. Every
 * control is found by role and name, and every press is checked by its effects.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { router } from 'expo-router';
import { expectSeparateAction } from '../../../src/__fixtures__/accessibilityGroup.ts';
import CreateEventScreen from '../create/index.tsx';

let mockParams: Record<string, string> = {};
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

const TITLE = 'e.g. Sunset hike at Mount Batang';
const DRAFT = {
  id: 'd1', title: 'Rooftop drinks', startsAt: null, chatEnabled: true, waitlistEnabled: true,
  updatedAt: '2030-06-01T00:00:00.000Z',
};
const ASSET = { uri: 'file:///cover.jpg', mimeType: 'image/jpeg', fileName: 'cover.jpg', fileSize: 1000, width: 1600, height: 900 };
const SUGGESTIONS = [
  { category: 'Hiking', vibe: 'adventure', reason: 'r1' },
  { category: 'Photography', vibe: 'creative', reason: 'r2' },
];

const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
function deferred<T = unknown>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => { resolve = accept; });
  return { promise, resolve };
}

const fetchMock = jest.fn();
let suggestions: unknown[] = [];
/** Answers each draft write in turn; with none queued, the write succeeds. */
let draftAnswers: Array<() => Promise<unknown>> = [];
let alertSpy: jest.SpyInstance;
const originalFetch = global.fetch;
const originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;

const draftWrites = () => fetchMock.mock.calls
  .filter(([url, init]) => String(url).includes('/api/events') && init?.method && init.method !== 'GET')
  .map(([url, init]) => ({ path: new URL(String(url), 'http://api.test').pathname, method: init.method, body: init.body ? JSON.parse(init.body) : null }));
const button = (name: string) => screen.getByRole('button', { name });
const noButton = (name: string | RegExp) => expect(screen.queryByRole('button', { name })).toBeNull();
const savedAlerts = () => alertSpy.mock.calls.filter(([title]) => title === 'Draft saved');

beforeEach(() => {
  jest.useFakeTimers(); // the screen's 2.5 s autosave timer would otherwise outlive the test
  process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test';
  mockParams = {};
  suggestions = [];
  draftAnswers = [];
  (router.back as jest.Mock).mockClear();
  mockPickMedia.mockReset().mockResolvedValue([ASSET]);
  mockUploadMedia.mockReset().mockResolvedValue({ ok: true, url: 'https://cdn.test/cover.jpg' });
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  fetchMock.mockReset().mockImplementation(async (url: string, init?: RequestInit) => {
    const { pathname } = new URL(url, 'http://api.test');
    if (pathname === '/api/compass/create-suggestions') return reply(200, { suggestions });
    if (pathname === '/api/events/drafts/d1' && (!init?.method || init.method === 'GET')) return reply(200, DRAFT);
    if (pathname.startsWith('/api/events/drafts') && init?.method) {
      const next = draftAnswers.shift();
      return next ? next() : reply(200, { id: init.method === 'PATCH' ? pathname.split('/').pop() : 'new-draft', ok: true });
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
  global.fetch = originalFetch;
  if (originalBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = originalBase;
});

async function mount() { await render(<CreateEventScreen />); }
async function typeTitle(value: string) { await fireEvent.changeText(screen.getByPlaceholderText(TITLE), value); }

describe('Leave event creation (header arrow)', () => {
  it('leaves an empty form at once, with no dialog and no draft', async () => {
    await mount();
    const leave = button('Leave event creation');
    expectSeparateAction(leave);
    await fireEvent.press(leave);
    expect(router.back).toHaveBeenCalledTimes(1);
    expect(alertSpy).not.toHaveBeenCalled();
    expect(draftWrites()).toEqual([]);
  });

  it('asks before losing a typed title; Cancel stays and Discard leaves once', async () => {
    await mount();
    await typeTitle('Rooftop drinks');
    await fireEvent.press(button('Leave event creation'));
    expect(router.back).not.toHaveBeenCalled();
    expect(alertSpy).toHaveBeenCalledTimes(1);
    const [heading, message, actions] = alertSpy.mock.calls[0];
    expect(heading).toBe('Discard changes?');
    expect(message).toContain('No draft will be created.');
    const cancel = actions.find((a: any) => a.style === 'cancel');
    await act(async () => { cancel.onPress?.(); });
    expect(router.back).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText(TITLE).props.value).toBe('Rooftop drinks');
    await act(async () => { await actions.find((a: any) => a.text === 'Discard').onPress(); });
    expect(router.back).toHaveBeenCalledTimes(1);
    expect(draftWrites()).toEqual([]);
  });

  it('keeps a saved draft when its changes are discarded', async () => {
    mockParams = { draftId: 'd1' };
    await mount();
    await waitFor(() => expect(screen.getByText('Step 2 of 9')).toBeTruthy());
    await fireEvent.press(button('Leave event creation'));
    const [, message, actions] = alertSpy.mock.calls[0];
    expect(message).toContain('The saved draft will remain in your drafts.');
    await act(async () => { await actions.find((a: any) => a.text === 'Discard').onPress(); });
    expect(router.back).toHaveBeenCalledTimes(1);
    expect(draftWrites()).toEqual([]);
  });
});

describe('Delayed draft writes', () => {
  const tick = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });

  it('sends the latest title only after the full idle interval and reuses the receipt on Next', async () => {
    await mount();
    await typeTitle('Early');
    await tick(1800);
    await typeTitle('Latest');
    await tick(2499);
    expect(draftWrites()).toEqual([]);
    await tick(1);
    expect(draftWrites()).toEqual([expect.objectContaining({
      method: 'POST', path: '/api/events/drafts', body: expect.objectContaining({ title: 'Latest' }),
    })]);
    expect(savedAlerts()).toHaveLength(0);
    expect(screen.getByText(/^Draft saved /)).toBeTruthy();
    await fireEvent.press(screen.getByText('Next'));
    await tick(3000);
    expect(draftWrites()).toHaveLength(1);
  });

  it('serializes a manual save behind creation and patches only the returned draft', async () => {
    const held = deferred();
    draftAnswers = [() => held.promise];
    await mount();
    await typeTitle('Original');
    await tick(2500);
    expect(draftWrites()).toHaveLength(1);
    await typeTitle('Corrected');
    await act(async () => { void fireEvent.press(button('Save draft')); });
    expect(savedAlerts()).toHaveLength(0);
    expect(draftWrites()).toHaveLength(1);
    await act(async () => { held.resolve(reply(201, { id: 'new-draft' })); });
    await waitFor(() => expect(savedAlerts()).toHaveLength(1));
    await tick(2600);
    expect(draftWrites().map(w => [w.method, w.path, w.body.title])).toEqual([
      ['POST', '/api/events/drafts', 'Original'],
      ['PATCH', '/api/events/drafts/new-draft', 'Corrected'],
    ]);
  });

  it('does not repeat an in-flight POST or acknowledge an invalid creation receipt', async () => {
    const held = deferred();
    draftAnswers = [() => held.promise];
    await mount();
    await typeTitle('Ready');
    await tick(2500);
    await act(async () => { void fireEvent.press(button('Save draft')); });
    await act(async () => { held.resolve(reply(201, {})); });
    expect(draftWrites()).toHaveLength(1);
    expect(savedAlerts()).toHaveLength(0);
    expect(screen.queryByText(/^Draft saved /)).toBeNull();
    await fireEvent.press(button('Save draft'));
    expect(draftWrites()).toHaveLength(2);
    expect(savedAlerts()).toHaveLength(1);
  });

  it('does not automatically post again after losing the creation receipt', async () => {
    draftAnswers = [async () => { throw new Error('offline'); }];
    await mount();
    await typeTitle('First edit');
    await tick(2500);
    await typeTitle('More typing');
    await tick(3000);
    expect(draftWrites()).toHaveLength(1);
    expect(screen.queryByText(/^Draft saved /)).toBeNull();
    await fireEvent.press(button('Save draft'));
    expect(draftWrites()).toHaveLength(2);
    expect(savedAlerts()).toHaveLength(1);
  });

  it('refuses a receipt for another draft and allows a same-ID retry', async () => {
    mockParams = { draftId: 'd1' };
    draftAnswers = [async () => reply(200, { id: 'not-d1', ok: true })];
    await mount();
    await screen.findByText('Step 2 of 9');
    await fireEvent.press(button('Save draft'));
    expect(savedAlerts()).toHaveLength(0);
    await fireEvent.press(button('Save draft'));
    expect(savedAlerts()).toHaveLength(1);
    expect(draftWrites().map(w => w.path)).toEqual(['/api/events/drafts/d1', '/api/events/drafts/d1']);
  });

  it('lets Next consume the timer and never recreates the draft on the next edit', async () => {
    await mount();
    await typeTitle('Only once');
    await fireEvent.press(screen.getByText('Next'));
    await tick(3000);
    expect(draftWrites().map(w => w.method)).toEqual(['POST']);
  });

  it('retires pending timers after unmount or a change of draft', async () => {
    const first = await render(<CreateEventScreen />);
    await typeTitle('Abandoned');
    await first.unmount();
    await tick(3000);
    expect(draftWrites()).toHaveLength(0);
    const second = await render(<CreateEventScreen />);
    await typeTitle('Different form');
    mockParams = { draftId: 'd1' };
    await second.rerender(<CreateEventScreen />);
    await tick(3000);
    expect(draftWrites()).toHaveLength(0);
    await fireEvent.press(button('Save draft'));
    expect(draftWrites().map(w => [w.path, w.body.title])).toEqual([['/api/events/drafts/d1', DRAFT.title]]);
  });

  it('cancels the queued write when leaving, even with a delayed native confirmation', async () => {
    await mount();
    await typeTitle('Discard me');
    await fireEvent.press(button('Leave event creation'));
    await tick(3000);
    expect(draftWrites()).toHaveLength(0);
    await act(async () => { alertSpy.mock.calls[0][2].find((a: { text: string }) => a.text === 'Discard').onPress(); });
    await tick(3000);
    expect(draftWrites()).toHaveLength(0);
    expect(router.back).toHaveBeenCalledTimes(1);
  });
});

describe('Save draft (header icon)', () => {
  it.each(['', '   '])('is disabled for the blank title %p and submits nothing', async (title) => {
    await mount();
    await typeTitle(title);
    const save = button('Save draft');
    expectSeparateAction(save);
    expect(save).toBeDisabled();
    expect(save).not.toBeBusy();
    await fireEvent.press(save);
    expect(draftWrites()).toEqual([]);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('is busy while saving, submits once for repeated presses, and reports success only once acknowledged', async () => {
    const held = deferred();
    draftAnswers = [() => held.promise];
    await mount();
    await typeTitle('Rooftop drinks');
    const save = button('Save draft');
    expect(save).toBeEnabled();
    // Two activations before React can commit the disabled state, then a third after it.
    await act(async () => { void fireEvent.press(save); void fireEvent.press(save); });
    await waitFor(() => expect(draftWrites()).toHaveLength(1));
    expect(button('Save draft')).toBeDisabled();
    expect(button('Save draft')).toBeBusy();
    await fireEvent.press(button('Save draft'));
    expect(draftWrites()).toHaveLength(1);
    expect(savedAlerts()).toHaveLength(0);

    await act(async () => { held.resolve(reply(200, { id: 'new-draft' })); });
    await waitFor(() => expect(savedAlerts()).toHaveLength(1));
    expect(draftWrites()).toEqual([expect.objectContaining({ path: '/api/events/drafts', method: 'POST', body: expect.objectContaining({ title: 'Rooftop drinks' }) })]);
    expect(button('Save draft')).toBeEnabled();
    expect(button('Save draft')).not.toBeBusy();
    expect(router.back).not.toHaveBeenCalled();
    await act(async () => { savedAlerts()[0][2][0].onPress(); });
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a refusal', async () => reply(500, { message: 'Drafts are unavailable' })],
    ['a lost connection', async () => { throw new Error('offline'); }],
  ])('shows no success after %s, and a retry can still save', async (_name, failure) => {
    draftAnswers = [failure];
    await mount();
    await typeTitle('Rooftop drinks');
    await fireEvent.press(button('Save draft'));
    await waitFor(() => expect(draftWrites()).toHaveLength(1));
    await waitFor(() => expect(button('Save draft')).toBeEnabled());
    expect(button('Save draft')).not.toBeBusy();
    expect(savedAlerts()).toHaveLength(0);
    if (_name === 'a refusal') expect(screen.getByText('Drafts are unavailable')).toBeTruthy();
    expect(screen.getByPlaceholderText(TITLE).props.value).toBe('Rooftop drinks');

    await fireEvent.press(button('Save draft'));
    await waitFor(() => expect(savedAlerts()).toHaveLength(1));
    expect(draftWrites()).toHaveLength(2);
    expect(screen.queryByText('Drafts are unavailable')).toBeNull();
  });
});

describe('Cover photo', () => {
  async function addCover() {
    await fireEvent.press(button('Add cover photo'));
    await screen.findByText('✓ Cover photo uploaded');
  }

  it('choosing and replacing are their own actions, disabled and busy while a photo uploads', async () => {
    const held = deferred();
    mockUploadMedia.mockReturnValueOnce(held.promise);
    await mount();
    const add = button('Add cover photo');
    expectSeparateAction(add);
    expect(add).toBeEnabled();
    noButton('Remove cover photo');
    // Not awaited: the press handler stays pending for as long as the upload does.
    await act(async () => { void fireEvent.press(add); });

    const uploading = await screen.findByRole('button', { name: 'Replace cover photo' });
    expect(uploading).toBeDisabled();
    expect(uploading).toBeBusy();
    expect(within(uploading).getByText('Uploading…')).toBeTruthy();
    noButton('Remove cover photo');
    await fireEvent.press(uploading);
    expect(mockPickMedia).toHaveBeenCalledTimes(1);

    await act(async () => { held.resolve({ ok: true, url: 'https://cdn.test/cover.jpg' }); });
    const replace = button('Replace cover photo');
    expectSeparateAction(replace);
    expect(replace).toBeEnabled();
    expect(replace).not.toBeBusy();
    await fireEvent.press(replace);
    await waitFor(() => expect(mockUploadMedia).toHaveBeenCalledTimes(2));
    expect(mockPickMedia).toHaveBeenCalledTimes(2);
    expect(button('Replace cover photo')).toBeTruthy();
  });

  it('Remove is reachable on its own and clears the photo without opening the picker', async () => {
    await mount();
    await typeTitle('Rooftop drinks');
    await addCover();
    const remove = button('Remove cover photo');
    expectSeparateAction(remove);
    await fireEvent.press(remove);
    expect(mockPickMedia).toHaveBeenCalledTimes(1);
    expect(mockUploadMedia).toHaveBeenCalledTimes(1);
    noButton('Remove cover photo');
    noButton('Replace cover photo');
    expect(button('Add cover photo')).toBeEnabled();
    expect(screen.queryByText('✓ Cover photo uploaded')).toBeNull();

    await fireEvent.press(button('Save draft'));
    await waitFor(() => expect(draftWrites()).toHaveLength(1));
    expect(draftWrites()[0].body).not.toHaveProperty('coverUrl');
  });

  it('keeps an untouched photo in the saved draft', async () => {
    await mount();
    await typeTitle('Rooftop drinks');
    await addCover();
    await fireEvent.press(button('Save draft'));
    await waitFor(() => expect(draftWrites()).toHaveLength(1));
    expect(draftWrites()[0].body.coverUrl).toBe('https://cdn.test/cover.jpg');
  });

  it('a failed upload says so and returns to Add', async () => {
    mockUploadMedia.mockResolvedValueOnce({ ok: false, message: 'Storage is full' });
    await mount();
    await fireEvent.press(button('Add cover photo'));
    await waitFor(() => expect(alertSpy).toHaveBeenCalledWith('Upload failed', 'Storage is full'));
    expect(button('Add cover photo')).toBeEnabled();
    expect(button('Add cover photo')).not.toBeBusy();
    noButton('Remove cover photo');
    await addCover();
    expect(button('Remove cover photo')).toBeTruthy();
  });
});

describe('Compass category suggestions', () => {
  it('Dismiss names its category, selects nothing, and leaves the others to apply', async () => {
    suggestions = SUGGESTIONS;
    await mount();
    await typeTitle('Sunset hike');
    const dismiss = await screen.findByRole('button', { name: 'Dismiss Hiking suggestion' }, { timeout: 3000 });
    expectSeparateAction(dismiss);
    expectSeparateAction(button('Dismiss Photography suggestion'));
    const category = () => screen.getByPlaceholderText(/Hiking, Food/).props.value;

    await fireEvent.press(dismiss);
    noButton('Dismiss Hiking suggestion');
    expect(screen.queryByText('Hiking')).toBeNull();
    expect(category()).toBe('');
    expect(button('Dismiss Photography suggestion')).toBeTruthy();

    await fireEvent.press(screen.getByText('Photography'));
    expect(category()).toBe('Photography');
    noButton(/^Dismiss .* suggestion$/);
  });
});
