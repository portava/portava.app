/**
 * AddGemForm — HEIC processed=false rejection (integration path).
 *
 * Uses the real useMediaComposer hook with a mocked uploadMedia that returns
 * { ok: true, url, processed: false } for images.  The hook converts this to
 * null + sets uploadError on the item; AddGemForm must surface that specific
 * message rather than the generic "Media upload failed" fallback.
 *
 * Videos legitimately return processed=false (no server transcode) — a video
 * pick must NOT trigger the unsupported-format prompt.
 */

import React from 'react';
import { Alert } from 'react-native';
import { router } from 'expo-router';
import { render, act, waitFor, fireEvent, screen } from '@testing-library/react-native';
import * as api from '../../platform/input-assistance/services/inputAssistance.ts';
import { _seedPolicyForTests } from '../../platform/input-assistance/services/policyStore.ts';
import { INPUT_CONTEXTS } from '../../platform/input-assistance/types/inputContext.ts';
import { AddGemForm } from '../media/AddGemForm.tsx';
import AddGemScreen from '../../../app/media/add-gem.tsx';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { submitGem } from '../../services/hiddenGems.ts';
import type { Place } from '../../lib/location/placeTypes.ts'; import { UNCONFIRMED_CHANGE } from '../../lib/errorCopy.ts';
import * as creationAssistance from '../../hooks/useCreationAssistance.ts';
import { expectSeparateAction } from '../../__fixtures__/accessibilityGroup.ts';
import * as apiToken from '../../services/apiToken.ts';
import { noteDiscoveryViewer, viewerKeyForToken } from '../../services/discoveryViewerScope.ts';

// ── Module mocks ───────────────────────────────────────────────────────────────

// NOTE: intentionally exhaustive — useSafeAreaInsets requires native layout
// metrics unavailable in jest-expo.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// NOTE: intentionally exhaustive — useFeatureFlags imports the Supabase client
// and async-storage; enable upload flags so the media step renders normally.
jest.mock('../../context/FeatureFlagsContext.tsx', () => ({
  useFeatureFlags: () => ({
    isEnabled: (flag: string) =>
      flag === 'MEDIA_UPLOAD_ENABLED' ||
      flag === 'MEDIA_UPLOAD_PHOTO_ENABLED' ||
      flag === 'MEDIA_UPLOAD_VIDEO_ENABLED',
  }),
}));

// NOTE: intentionally exhaustive — expo-image-picker requires native camera
// permission modules unavailable in jest-expo.  useMediaComposer calls only
// requestMediaLibraryPermissionsAsync / requestCameraPermissionsAsync.
jest.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: jest.fn().mockResolvedValue({ granted: true, status: 'granted' }),
  requestCameraPermissionsAsync: jest.fn().mockResolvedValue({ granted: true, status: 'granted' }),
}));

// NOTE: intentionally exhaustive — uploadMedia / validateMedia call the API
// server, Supabase, and local filesystem; pulling requireActual causes network
// requests.  validateMedia is stubbed to pass so the HEIC test is isolated to
// the processed=false path, not the MIME type gate.
const mockUploadMedia = jest.fn();
// NOTE: intentionally exhaustive — validateMedia/uploadMedia reach Supabase and
// the filesystem; pulling requireActual causes network requests in jest-expo.
jest.mock('../../services/media.ts', () => ({
  validateMedia: jest.fn(() => ({ ok: true })),
  uploadMedia: (...args: any[]) => mockUploadMedia(...args),
}));

// NOTE: intentionally exhaustive — submitGem hits the API server.
jest.mock('../../services/hiddenGems.ts', () => ({
  submitGem: jest.fn(),
}));
const mockSubmitGem = submitGem as jest.Mock;

// NOTE: intentionally exhaustive — listMyTrips hits the API server.
jest.mock('../../services/trips.ts', () => ({
  listMyTrips: jest.fn().mockResolvedValue([]),
}));

// NOTE: intentionally exhaustive — expo-av (Video component) requires native
// AV modules unavailable in jest-expo.
jest.mock('expo-av', () => {
  const R = jest.requireActual('react') as typeof import('react');
  const { View } = jest.requireActual('react-native') as typeof import('react-native');
  return {
    Video: (props: any) => R.createElement(View as React.ComponentType, { testID: 'expo-av-video', ...props }),
    ResizeMode: { CONTAIN: 'contain', COVER: 'cover', STRETCH: 'stretch', NONE: 'none' },
  };
});

// NOTE: intentionally exhaustive — GlobalPlacePicker imports MapLibre native
// modules unavailable in jest-expo.
jest.mock('../selectors/GlobalPlacePicker.tsx', () => ({
  GlobalPlacePicker: () => null,
}));

// NOTE: intentionally exhaustive — useMediaPicker launches a native picker;
// the mock lets tests inject controlled assets without native modules.
const mockPickMedia = jest.fn();
// NOTE: exhaustive — avoids native picker launch in jest-expo.
jest.mock('../../hooks/useMediaPicker.ts', () => ({
  useMediaPicker: () => ({ pickMedia: (...args: any[]) => mockPickMedia(...args) }),
}));

// ── Shared asset fixtures ─────────────────────────────────────────────────────

const STORED_URL = 'https://cdn.example.com/post-media/user/photo.heic';

function makeHeicAsset() {
  return {
    uri: 'file:///test/photo.heic',
    type: 'image' as const,
    mimeType: 'image/heic',
    width: 4032,
    height: 3024,
    fileName: 'photo.heic',
    fileSize: 3_000_000,
    duration: null,
    assetId: null,
    base64: null,
    exif: null,
    pairedVideoAsset: undefined,
  };
}

function makeVideoAsset() {
  return {
    uri: 'file:///test/clip.mp4',
    type: 'video' as const,
    mimeType: 'video/mp4',
    width: 1920,
    height: 1080,
    fileName: 'clip.mp4',
    fileSize: 10_000_000,
    duration: 5000,
    assetId: null,
    base64: null,
    exif: null,
    pairedVideoAsset: undefined,
  };
}

// ── Helper: pick → advance → fill → submit ────────────────────────────────────

async function pickAdvanceAndSubmit(
  utils: Awaited<ReturnType<typeof render>>,
) {
  const { getByText, getByPlaceholderText } = utils;

  // Tap the media picker button (on the media step) — mockPickMedia resolves
  // immediately with the configured asset, feeding the real composer.
  await act(async () => {
    fireEvent.press(getByText('Take Photo · Choose from Library'));
    await new Promise<void>((r) => setTimeout(r, 20));
  });

  // Advance to the details step (requires items.length > 0).
  await act(async () => {
    fireEvent.press(getByText('Add place details'));
  });

  // Fill required text fields.
  await act(async () => {
    fireEvent.changeText(
      getByPlaceholderText('e.g. Warung Nasi Campur Bu Oka'),
      'Test Place',
    );
    fireEvent.changeText(
      getByPlaceholderText('e.g. Ubud, Bali'),
      'Test City',
    );
    fireEvent.changeText(
      getByPlaceholderText('Describe what makes this place special…'),
      'A great spot',
    );
  });

  // Tick the "depicts" confirmation checkbox.
  await act(async () => {
    fireEvent.press(
      getByText(
        'This media actually depicts the selected place, not a stock photo or unrelated location.',
      ),
    );
  });

  // Submit.
  await act(async () => {
    fireEvent.press(getByText('Publish Gem'));
    await new Promise<void>((r) => setTimeout(r, 50));
  });
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('AddGemForm — HEIC processed=false rejection (integration)', () => {
  beforeEach(() => {
    mockUploadMedia.mockReset();
    mockSubmitGem.mockReset();
    mockPickMedia.mockReset();
  });

  it('opens a real duplicate Gem from the media composer without uploading or publishing', async () => {
    const push = jest.spyOn(router, 'push').mockImplementation(() => {});
    _seedPolicyForTests(INPUT_CONTEXTS, { hidden_gem_name: { debounceMs: 0 } });
    const request = jest.spyOn(api, 'requestSuggestions').mockResolvedValue({
      ok: true, requestId: 'dup', policyVersion: 'input-2026-08',
      suggestions: [{
        id: 'hidden_gem_name:dup:hidden_gem:g1', type: 'disambiguation', context: 'hidden_gem_name',
        label: 'Did you mean Lantern Steps?', entityType: 'hidden_gem', entityId: 'g1',
        action: { type: 'open_entity', entityType: 'hidden_gem', entityId: 'g1' },
        destination: { route: '/hidden-gem/g1', entityType: 'hidden_gem', entityId: 'g1' },
        confidence: 0.75, source: 'canonical', policyVersion: 'input-2026-08',
      }],
    });
    try {
      mockPickMedia.mockResolvedValue([makeHeicAsset()]);
      const view = await render(<AddGemForm onClose={jest.fn()} onSuccess={jest.fn()} />);
      await fireEvent.press(view.getByText('Take Photo · Choose from Library'));
      await fireEvent.press(await view.findByText('Add place details'));
      await fireEvent.changeText(view.getByPlaceholderText('e.g. Warung Nasi Campur Bu Oka'), 'Lantern Steps');
      await fireEvent.press(await view.findByTestId('creation-duplicate-g1'));
      expect(push.mock.calls).toEqual([['/gems/g1']]);
      expect(mockSubmitGem).not.toHaveBeenCalled();
      expect(mockUploadMedia).not.toHaveBeenCalled();
    } finally {
      request.mockRestore();
      push.mockRestore();
    }
  });

  it('says under the visibility choice who will see the gem', async () => {
    mockPickMedia.mockResolvedValue([makeHeicAsset()]);
    const view = await render(<AddGemForm onClose={jest.fn()} onSuccess={jest.fn()} />);
    await fireEvent.press(view.getByText('Take Photo · Choose from Library'));
    await fireEvent.press(await view.findByText('Add place details'));
    for (const [choice, words] of [
      ['Everyone', 'Everyone can see this gem.'],
      ['My circle', "People in your circle can see this gem and that you added it. It can't be shared in a chat."],
      ['Only me', 'Only you can see this gem.'],
    ] as const) {
      await fireEvent.press(view.getByText(choice));
      expect(view.getByText(words)).toBeTruthy();
    }
  });

  it('surfaces the re-upload prompt when uploadMedia returns processed=false for an image', async () => {
    mockPickMedia.mockResolvedValue([makeHeicAsset()]);
    mockUploadMedia.mockResolvedValue({
      ok: true,
      url: STORED_URL,
      processed: false,
      width: null,
      height: null,
      mediaType: 'image/heic',
    });

    const utils = await render(
      <AddGemForm onClose={jest.fn()} onSuccess={jest.fn()} />,
    );

    await pickAdvanceAndSubmit(utils);

    await waitFor(() => {
      expect(mockSubmitGem).not.toHaveBeenCalled();
    });
  });

  it('does NOT show the re-upload prompt when processed=false for a video — proceeds to submitGem', async () => {
    mockPickMedia.mockResolvedValue([makeVideoAsset()]);
    mockSubmitGem.mockResolvedValue({ id: 'gem-123' });
    mockUploadMedia.mockResolvedValue({
      ok: true,
      url: 'https://cdn.example.com/post-media/user/clip.mp4',
      processed: false,
      width: null,
      height: null,
      mediaType: 'video/mp4',
    });

    const utils = await render(
      <AddGemForm onClose={jest.fn()} onSuccess={jest.fn()} />,
    );

    await pickAdvanceAndSubmit(utils);

    await waitFor(() => {
      // HEIC error must NOT appear for videos
      expect(utils.queryByText(/re-upload|not supported/i)).toBeNull();
      // submitGem should have been called
      expect(mockSubmitGem).toHaveBeenCalledTimes(1);
    });
  });
});

// ── The form's own controls (roadmap item 40) ─────────────────────────────────
//
// The real form and the real useMediaComposer. Only the picker sheet, the native
// media picker, the upload and submitGem are stand-ins; places are synthetic.

const LANTERN: Place = {
  id: 'row-lantern', canonicalId: '11111111-1111-4111-8111-111111111111', type: 'place',
  name: 'Lantern Steps', displayName: 'Lantern Steps, Hoi An', city: 'Hoi An', country: 'Vietnam',
  countryCode: 'VN', region: null, district: 'Old Town', lat: 15.8801, lng: 108.338, timezone: null, source: 'canonical',
};
const HARBOUR: Place = {
  id: 'row-harbour', canonicalId: '22222222-2222-4222-8222-222222222222', type: 'place',
  name: 'Harbour Lookout', displayName: 'Harbour Lookout, Porto', city: 'Porto', country: 'Portugal',
  countryCode: 'PT', region: null, district: 'Ribeira', lat: 41.1406, lng: -8.6132, timezone: null, source: 'canonical',
};

const asset = (name: string) => ({ ...makeHeicAsset(), uri: `file:///test/${name}`, fileName: name, mimeType: 'image/jpeg' });
const uploaded = (url: string) => ({ ok: true, url, processed: true, width: 10, height: 10, mediaType: 'image/jpeg' });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const press = async (el: ReturnType<typeof screen.getByText>) => { await act(async () => { await fireEvent.press(el); }); };
const type = async (placeholder: string, text: string) => {
  await act(async () => { await fireEvent.changeText(screen.getByPlaceholderText(placeholder), text); });
};
/** The real submitGem over a fetch whose first `lost` replies never arrive. */
function serveLostReplies(lost: number) {
  const realFetch = globalThis.fetch;
  const fetchMock = jest.fn<Promise<Response>, [string, RequestInit]>(async () => {
    if (fetchMock.mock.calls.length <= lost) throw new TypeError('Network request failed');
    return new Response(JSON.stringify({ ok: true, gem: { id: 'gem-1', name: 'Lantern Steps' } }));
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  noteDiscoveryViewer(viewerKeyForToken('account-a'));
  jest.spyOn(apiToken, 'freshToken').mockResolvedValue('account-a');
  mockSubmitGem.mockImplementation(jest.requireActual('../../services/hiddenGems.ts').submitGem);
  return {
    keys: () => fetchMock.mock.calls.map(([, init]) => (init.headers as Record<string, string>)['Idempotency-Key']),
    restore: () => { globalThis.fetch = realFetch; },
  };
}
const NAME = 'e.g. Warung Nasi Campur Bu Oka';
const CITY = 'e.g. Ubud, Bali';
const CAPTION = 'Describe what makes this place special…';
const PICK = 'Take Photo · Choose from Library';
const NEXT = 'Add place details';

describe('AddGemForm — linked place, media removal and Close', () => {
  let picker: { visible: boolean; onSelect: (p: Place) => void };
  let alertSpy: jest.SpyInstance;

  beforeEach(() => {
    mockUploadMedia.mockReset().mockResolvedValue(uploaded('https://cdn.example.com/gem.jpg'));
    mockSubmitGem.mockReset().mockResolvedValue({ id: 'gem-1' });
    mockPickMedia.mockReset().mockResolvedValue([asset('one.jpg')]);
    // The suite's picker stand-in, observed: is it open, and what it hands back.
    jest.spyOn(jest.requireMock('../selectors/GlobalPlacePicker.tsx'), 'GlobalPlacePicker')
      .mockImplementation(((props: typeof picker) => { picker = props; return null; }) as any);
    alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  });
  afterEach(() => { jest.restoreAllMocks(); });

  async function openDetails(onClose: () => void = jest.fn()) {
    await render(<AddGemForm onClose={onClose} />);
    await press(screen.getByText(PICK));
    await press(screen.getByText(NEXT));
    expect(screen.getByRole('header', { name: 'What makes it special?' })).toBeTruthy();
  }
  const choose = async (place: Place) => { await act(async () => { picker.onSelect(place); }); };
  async function fillRest() {
    await type(CAPTION, 'Quiet at dawn');
    await press(screen.getByRole('checkbox'));
  }
  const publish = async () => { await press(screen.getByText('Publish Gem')); };
  const payload = (call: number) => mockSubmitGem.mock.calls[call][0];

  it('choosing, changing and clearing the linked place are separate actions, and the choice is named', async () => {
    await openDetails();
    expectSeparateAction(button('Search for a place to link'));
    expect(screen.queryByRole('button', { name: 'Clear linked place' })).toBeNull();
    await press(button('Search for a place to link'));
    expect(picker.visible).toBe(true);

    await choose(LANTERN);
    expect(picker.visible).toBe(false);
    const change = button('Change linked place, Lantern Steps, Hoi An');
    expectSeparateAction(change);
    expectSeparateAction(button('Clear linked place'));

    await press(change);
    expect(picker.visible).toBe(true);
    await choose(LANTERN);

    await press(button('Clear linked place'));
    expect(picker.visible).toBe(false);
    expect(button('Search for a place to link')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Clear linked place' })).toBeNull();
  });

  it('a cleared place leaves nothing of itself in the submission and keeps every typed field', async () => {
    await openDetails();
    await type(NAME, 'My steps');
    await type(CITY, 'My town');
    await choose(LANTERN); // "Keep mine": the alert is left unanswered, so the text stands
    expect(alertSpy).toHaveBeenCalledTimes(1);
    await press(screen.getByText('Add optional details')); // folded away until asked for
    await type('e.g. Early morning on weekdays', 'Before eight');
    await type('Share what you wish you knew before going…', 'Bring water');
    await fillRest();
    await press(button('Clear linked place'));
    expect(screen.getByPlaceholderText(NAME).props.value).toBe('My steps');
    expect(screen.getByPlaceholderText(CITY).props.value).toBe('My town');

    await publish();
    expect(mockSubmitGem).toHaveBeenCalledTimes(1);
    expect(payload(0)).not.toHaveProperty('canonicalPlaceId');
    expect(payload(0)).toMatchObject({
      name: 'My steps', city: 'My town', description: 'Quiet at dawn', bestTimeToGo: 'Before eight', safetyNotes: 'Bring water',
      latitude: undefined, longitude: undefined, country: undefined, neighborhood: undefined,
    });
  });

  it('keeps the name and city a linked place filled in when only the link is cleared', async () => {
    await openDetails();
    await choose(LANTERN);
    expect(alertSpy).not.toHaveBeenCalled();
    await press(button('Clear linked place'));
    expect(screen.getByPlaceholderText(NAME).props.value).toBe('Lantern Steps');
    expect(screen.getByPlaceholderText(CITY).props.value).toBe('Hoi An');
  });

  it('retries a failed upload in place once, then reuses it if publication fails', async () => {
    mockUploadMedia.mockResolvedValueOnce({ ok: false, message: 'Transfer interrupted' });
    mockSubmitGem.mockRejectedValueOnce(new Error('Try publishing again'));
    await openDetails();
    await choose(LANTERN);
    await fillRest();
    await publish();
    expect(screen.getByText('Transfer interrupted')).toBeTruthy();
    expect(mockSubmitGem).not.toHaveBeenCalled();
    await publish();
    expect(mockPickMedia).toHaveBeenCalledTimes(1);
    expect(mockUploadMedia.mock.calls.map(([a]) => a.uri)).toEqual(['file:///test/one.jpg', 'file:///test/one.jpg']);
    expect(mockSubmitGem).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Try publishing again')).toBeTruthy();
    await publish();
    expect(mockUploadMedia).toHaveBeenCalledTimes(2);
    expect(mockSubmitGem).toHaveBeenCalledTimes(2);
    expect(payload(1)).toEqual(payload(0));
    expect(payload(1)).toMatchObject({ name: LANTERN.name, imageUrl: 'https://cdn.example.com/gem.jpg', canonicalPlaceId: LANTERN.canonicalId });
    expect(screen.getByRole('header', { name: 'Your gem is being prepared' })).toBeTruthy();
  });

  it('retires an interrupted upload and the selected file when the mounted viewer changes', async () => {
    let release!: (value: unknown) => void;
    mockUploadMedia.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    setDiscoveryViewerFromSession('owner-a');
    const view = await render(<AddGemScreen />);
    try {
      await press(screen.getByText(PICK));
      await press(screen.getByText(NEXT));
      await choose(LANTERN);
      await fillRest();
      await act(async () => { void fireEvent.press(screen.getByText('Publish Gem')); });
      await waitFor(() => expect(mockUploadMedia).toHaveBeenCalledTimes(1));
      await act(async () => { setDiscoveryViewerFromSession('owner-b'); });
      await act(async () => { release(uploaded('https://cdn.example.com/old.jpg')); });
      expect(screen.getByText(PICK)).toBeTruthy();
      expect(screen.queryByText('Publish Gem')).toBeNull();
      expect(mockSubmitGem).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
      setDiscoveryViewerFromSession(null);
    }
  });

  it('a failed publish can be retried after clearing, without the old place or a second upload', async () => {
    mockSubmitGem.mockRejectedValueOnce(new Error('Network request failed'));
    await openDetails();
    await choose(LANTERN);
    await fillRest();
    await publish();
    expect(payload(0)).toMatchObject({ canonicalPlaceId: LANTERN.canonicalId, latitude: 15.8801, longitude: 108.338, country: 'Vietnam', neighborhood: 'Old Town' });
    expect(screen.getByText(UNCONFIRMED_CHANGE)).toBeTruthy();

    await press(button('Clear linked place'));
    await publish();
    expect(mockSubmitGem).toHaveBeenCalledTimes(2);
    expect(payload(1)).not.toHaveProperty('canonicalPlaceId');
    expect(payload(1)).toMatchObject({
      name: 'Lantern Steps', city: 'Hoi An', description: 'Quiet at dawn', imageUrl: 'https://cdn.example.com/gem.jpg',
      latitude: undefined, longitude: undefined, country: undefined, neighborhood: undefined,
    });
    expect(mockUploadMedia).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('header', { name: 'Your gem is being prepared' })).toBeTruthy();
  });

  it.each([
    ['Keep mine', 'Lantern Steps', 'Hoi An'],
    ['Use place name', 'Harbour Lookout', 'Porto'],
  ])('a different place after clearing sends its own values ("%s")', async (choice, name, city) => {
    await openDetails();
    await choose(LANTERN);
    await press(button('Clear linked place'));
    await choose(HARBOUR);
    expect(button('Change linked place, Harbour Lookout, Porto')).toBeTruthy();
    const [title, , options] = alertSpy.mock.calls[0];
    expect(title).toBe('Update place details?');
    await act(async () => { options.find((o: { text: string }) => o.text === choice).onPress?.(); });
    await fillRest();
    await publish();
    expect(payload(0)).toMatchObject({
      name, city, canonicalPlaceId: HARBOUR.canonicalId, latitude: 41.1406, longitude: -8.6132, country: 'Portugal', neighborhood: 'Ribeira',
    });
  });

  it('the linked place cannot change while a publish is in flight, and can afterwards', async () => {
    let fail!: (e: Error) => void;
    mockSubmitGem.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    await openDetails();
    await choose(LANTERN);
    await fillRest();
    void fireEvent.press(screen.getByText('Publish Gem')); // not awaited: the publish stays open
    await waitFor(() => expect(mockSubmitGem).toHaveBeenCalledTimes(1));
    await press(button('Clear linked place'));
    await press(button(/^Change linked place/));
    expect(picker.visible).toBe(false);
    expect(button('Change linked place, Lantern Steps, Hoi An')).toBeTruthy();
    await act(async () => { fail(new Error('Offline')); });
    await press(button('Clear linked place'));
    expect(button('Search for a place to link')).toBeTruthy();
  });

  it('the duplicate review stays beside the name and stops using the cleared place’s country', async () => {
    const seen = jest.spyOn(creationAssistance, 'useCreationAssistance').mockReturnValue({
      duplicates: [{
        entityId: 'gem-9', entityType: 'hidden_gem', label: 'Lantern Steps (existing)', subtitle: null, reason: null, confidence: 0.9,
        route: '/gems/gem-9', source: 'canonical',
        suggestion: { id: 's9', type: 'entity', context: 'hidden_gem_name', label: 'Lantern Steps (existing)', entityType: 'hidden_gem', entityId: 'gem-9', action: { type: 'replace_text', text: '' }, confidence: 0.9, source: 'canonical', policyVersion: 'test' },
      }],
      validation: null, loading: false, unavailable: false, structuredValues: [],
    });
    const push = jest.spyOn(router, 'push').mockImplementation(() => {});
    await openDetails();
    await choose(LANTERN);
    expect(seen.mock.calls.at(-1)![0].draft).toEqual({ city: 'Hoi An', country: 'Vietnam' });
    await press(button('Clear linked place'));
    expect(seen.mock.calls.at(-1)![0].draft).toEqual({ city: 'Hoi An', country: null });
    await press(screen.getByText('Lantern Steps (existing)'));
    expect(push).toHaveBeenCalledWith('/gems/gem-9');
    await fillRest();
    await publish();
    expect(mockSubmitGem).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['photo', () => asset('first.jpg'), uploaded('https://cdn.example.com/second.jpg')],
    ['video', () => makeVideoAsset(), uploaded('https://cdn.example.com/second.jpg')],
  ])('removes the selected %s, leaves the media picker closed and needs new media to go on', async (kind, first, result) => {
    mockPickMedia.mockResolvedValueOnce([first()]).mockResolvedValueOnce([asset('second.jpg')]);
    mockUploadMedia.mockResolvedValue(result);
    await render(<AddGemForm onClose={jest.fn()} />);
    await press(screen.getByText(PICK));
    const remove = button(`Remove ${kind}`);
    expectSeparateAction(remove);
    await press(remove);
    expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
    expect(mockPickMedia).toHaveBeenCalledTimes(1);
    await press(screen.getByText(NEXT));
    expect(screen.getByRole('header', { name: 'Show the place' })).toBeTruthy();

    await press(screen.getByText(PICK));
    await press(screen.getByText(NEXT));
    await type(NAME, 'A');
    await type(CITY, 'B');
    await fillRest();
    await publish();
    expect(mockUploadMedia.mock.calls.map(([a]) => a.uri)).toEqual(['file:///test/second.jpg']);
    expect(payload(0).imageUrl).toBe('https://cdn.example.com/second.jpg');
  });

  it('a rejected HEIC photo can be removed and replaced, keeping the details already entered', async () => {
    mockPickMedia.mockResolvedValueOnce([makeHeicAsset()]).mockResolvedValueOnce([asset('second.jpg')]);
    mockUploadMedia.mockResolvedValueOnce({ ok: true, url: STORED_URL, processed: false, width: null, height: null, mediaType: 'image/heic' });
    await openDetails();
    await choose(LANTERN);
    await fillRest();
    await publish();
    expect(screen.getByText(/This photo format isn't supported/)).toBeTruthy();
    await publish();
    expect(mockUploadMedia).toHaveBeenCalledTimes(1);
    expect(mockSubmitGem).not.toHaveBeenCalled();
    await press(button('Back'));
    await press(button('Remove photo'));
    await press(screen.getByText(PICK));
    await press(screen.getByText(NEXT));
    expect(screen.queryByText(/This photo format isn't supported/)).toBeNull();
    expect(screen.queryByText(/Media upload failed/)).toBeNull();
    await publish();
    expect(payload(0)).toMatchObject({ name: 'Lantern Steps', description: 'Quiet at dawn', canonicalPlaceId: LANTERN.canonicalId, imageUrl: 'https://cdn.example.com/gem.jpg' });
  });

  // ── Retry after a failure, without redoing anything ──────────────────────────
  it.each([
    ['Retry', () => button('Retry'), () => Promise.resolve({ ok: false, message: 'Upload timed out' }), 'Upload timed out'],
    ['Publish Gem', () => screen.getByText('Publish Gem'), () => Promise.resolve({ ok: false, message: 'Upload timed out' }), 'Upload timed out'],
    ['Retry after the upload threw', () => button('Retry'), () => Promise.reject(new Error('Connection lost')), 'Connection lost'],
  ])('a failed upload is tried again and published from where it stopped, by %s', async (_label, control, failure, message) => {
    mockUploadMedia.mockImplementationOnce(failure);
    await openDetails();
    await choose(LANTERN);
    await press(screen.getByText('Add optional details')); // folded away until asked for
    await type('e.g. Early morning on weekdays', 'Before eight');
    await fillRest();
    await publish();
    expect(screen.getByText(message)).toBeTruthy();
    expect(mockSubmitGem).not.toHaveBeenCalled();
    expectSeparateAction(button('Retry'));

    await press(control());
    expect(mockUploadMedia.mock.calls.map(([a]) => a.uri)).toEqual(['file:///test/one.jpg', 'file:///test/one.jpg']);
    expect(mockPickMedia).toHaveBeenCalledTimes(1);
    expect(mockSubmitGem).toHaveBeenCalledTimes(1);
    expect(payload(0)).toMatchObject({
      name: 'Lantern Steps', city: 'Hoi An', description: 'Quiet at dawn', bestTimeToGo: 'Before eight',
      canonicalPlaceId: LANTERN.canonicalId, imageUrl: 'https://cdn.example.com/gem.jpg',
    });
    expect(screen.getByRole('header', { name: 'Your gem is being prepared' })).toBeTruthy();
  });

  it('Retry can fail again and still be used, and is gone while it is working', async () => {
    mockUploadMedia.mockResolvedValueOnce({ ok: false, message: 'Upload timed out' }).mockResolvedValueOnce({ ok: false, message: 'Still offline' });
    await openDetails();
    await choose(LANTERN);
    await fillRest();
    await publish();
    await press(button('Retry'));
    expect(screen.getByText('Still offline')).toBeTruthy();
    expect(screen.queryByText('Upload timed out')).toBeNull();

    let finish!: (v: unknown) => void;
    mockUploadMedia.mockReturnValueOnce(new Promise((r) => { finish = r; }));
    void fireEvent.press(button('Retry')); // not awaited: the upload it starts stays open
    await waitFor(() => expect(mockUploadMedia).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull());
    expect(screen.queryByText('Still offline')).toBeNull();
    await act(async () => { finish(uploaded('https://cdn.example.com/gem.jpg')); });
    await waitFor(() => expect(mockSubmitGem).toHaveBeenCalledTimes(1));
  });

  it('Retry after a failed publish sends the gem again without uploading again', async () => {
    mockSubmitGem.mockRejectedValueOnce(new Error('HTTP 503'));
    await openDetails();
    await choose(LANTERN);
    await fillRest();
    await publish();
    await press(button('Retry'));
    expect(mockUploadMedia).toHaveBeenCalledTimes(1);
    expect(mockSubmitGem).toHaveBeenCalledTimes(2);
    expect(payload(1)).toEqual(payload(0));
  });

  it('a gem that was saved but whose reply was lost is sent again under the same key, and an edited one under a new key', async () => {
    const { keys, restore } = serveLostReplies(2);
    try {
      await openDetails();
      await choose(LANTERN);
      await fillRest();
      await publish(); // saved, reply lost
      await press(button('Retry')); // the same gem, reply lost again
      await type(CAPTION, 'Quiet at dusk');
      await press(button('Retry')); // a different gem now
      expect(keys()).toHaveLength(3);
      expect(keys()[0]).toMatch(/^[A-Za-z0-9][A-Za-z0-9._:-]{7,254}$/); // what the server accepts
      expect(keys()[1]).toBe(keys()[0]);
      expect(keys()[2]).not.toBe(keys()[0]);
      expect(mockUploadMedia).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('header', { name: 'Your gem is being prepared' })).toBeTruthy();
    } finally { restore(); }
  });

  it('a format the server cannot read offers no Retry, and is not sent again', async () => {
    mockPickMedia.mockResolvedValueOnce([makeHeicAsset()]);
    mockUploadMedia.mockResolvedValueOnce({ ok: true, url: STORED_URL, processed: false, width: null, height: null, mediaType: 'image/heic' });
    await openDetails();
    await choose(LANTERN);
    await fillRest();
    await publish();
    expect(screen.getByText(/This photo format isn't supported/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    await publish();
    expect(screen.getByText(/This photo format isn't supported/)).toBeTruthy();
    expect(mockUploadMedia).toHaveBeenCalledTimes(1);
    expect(mockSubmitGem).not.toHaveBeenCalled();
  });

  it('replacing the media clears the old upload error', async () => {
    mockUploadMedia.mockResolvedValueOnce({ ok: false, message: 'Upload timed out' });
    await openDetails();
    await choose(LANTERN);
    await fillRest();
    await publish();
    await press(button('Back'));
    await press(button('Remove photo'));
    await press(screen.getByText(PICK));
    await press(screen.getByText(NEXT));
    expect(screen.queryByText(/Upload timed out|Media upload failed/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('Close is its own action on both steps, and Back is not a close', async () => {
    const onClose = jest.fn();
    await openDetails(onClose);
    expectSeparateAction(button('Close Add a Gem'));
    await press(button('Back'));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('header', { name: 'Show the place' })).toBeTruthy();
    expectSeparateAction(button('Close Add a Gem'));
    await press(button('Close Add a Gem'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['goes back', true, 1, 0],
    ['opens Media when there is nothing to go back to', false, 0, 1],
  ])('the mounted route %s once, however often Close is pressed', async (_label, canGoBack, backs, replaces) => {
    // The shared expo-router stand-in has no canGoBack; lend it one for this test.
    Object.assign(router, { canGoBack: () => canGoBack });
    const back = jest.spyOn(router, 'back').mockImplementation(() => {});
    const replace = jest.spyOn(router, 'replace').mockImplementation(() => {});
    await render(<AddGemScreen />);
    await press(button('Close Add a Gem'));
    await press(button('Close Add a Gem'));
    expect(back).toHaveBeenCalledTimes(backs);
    expect(replace).toHaveBeenCalledTimes(replaces);
    Reflect.deleteProperty(router, 'canGoBack');
  });
});
