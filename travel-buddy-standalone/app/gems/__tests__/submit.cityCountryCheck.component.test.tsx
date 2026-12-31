/**
 * Census G149 (§23 city-country mismatch → suggest the canonical correction),
 * reached from a mounted creation form (lead ruling PR-D2-9 list).
 *
 * The server's check reads the creation DRAFT's city and country, and the hook
 * sent a draft only for an opted-in AI request, so on every mounted form the
 * check never ran. The Gem wizard now sends the City and Country its location
 * step holds, as `checkDraft`, through the REAL screen, useCreationAssistance and
 * hook:
 *   1. the name field's request carries exactly the pair — nothing else of the
 *      form — and the server's correction renders in the form's banner;
 *   2. after the Country is corrected, the name field asks again with the new
 *      pair: a verdict about one pair is never served for another (cache key).
 *
 * (`hidden_gem_name` is `sensitive_location`, so it is never cached; the cache
 * key and the effect dependency on the pair are pinned for a PUBLIC creation
 * field in hooks/__tests__/useInputAssistance.checkDraft.component.test.tsx.)
 *
 * MUTATION LOG (applied alone, watched go red, restored):
 *   - useInputAssistance.ts: send no draft without AI (`checkPair` dropped from
 *     the request) → 1 and 2 red.
 *   - submit.tsx: DetailsStep passes no draft → 1 and 2 red.
 *   - useCreationAssistance.ts: the draft not forwarded → 1 and 2 red.
 */
import React from 'react';
import { Alert } from 'react-native';
import { render, act, waitFor, fireEvent, cleanup, screen } from '@testing-library/react-native';

// NOTE: exhaustive-by-design stub — services/inputAssistance.ts reaches the
// Supabase-backed token helper at load.
jest.mock('../../../src/platform/input-assistance/services/inputAssistance.ts', () => ({
  requestSuggestions: jest.fn(),
  requestMapSearchPage: jest.fn(),
  SUGGEST_TIMEOUT_MS: 5000,
}));
// NOTE: exhaustive-by-design stub — the module reaches Supabase through apiToken.ts at load.
jest.mock('../../../src/platform/input-assistance/services/selectionRecorder.ts', () => ({
  recordSuggestionSelection: jest.fn(),
  recordExplicitSelection: jest.fn(),
}));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ back: jest.fn(), push: jest.fn(), replace: jest.fn() }),
}));
// NOTE: intentionally exhaustive — requireActual pulls native-module internals
// that are not safe under jest.
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return {
    ...jest.requireActual('react-native-safe-area-context'),
    SafeAreaView: ({ children }: any) => <View>{children}</View>,
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  };
});
jest.mock('../../../src/services/hiddenGems', () => ({
  ...jest.requireActual('../../../src/services/hiddenGems'),
  submitGem: jest.fn(),
}));
// NOTE: exhaustive-by-design stub — the photo step is passed without a photo.
jest.mock('../../../src/hooks/useMediaPicker.ts', () => ({
  useMediaPicker: () => ({ pickMedia: jest.fn() }),
}));
jest.mock('../../../src/components/ui/KeyboardSafeView', () => {
  const R = require('react');
  const { View } = require('react-native');
  return {
    KeyboardSafeView: ({ children }: { children: React.ReactNode }) => R.createElement(View, null, children),
    KeyboardSafeScrollView: ({ children }: { children: React.ReactNode }) => R.createElement(View, null, children),
  };
});
// NOTE: exhaustive-by-design stub — GPS capture is a native flow, not under test.
jest.mock('../../../src/components/location/GpsLocationCapture', () => ({
  GpsLocationCapture: () => null,
}));
// NOTE: exhaustive-by-design stub — the map preview needs a native map module.
jest.mock('../../../src/components/gems/GemLocationPreview', () => ({
  GemLocationPreview: () => null,
}));
// NOTE: exhaustive-by-design stub — the picker's provider search is out of scope.
jest.mock('../../../src/hooks/usePlaceSearch.ts', () => ({
  usePlaceSearch: () => ({ results: [], loading: false, error: null }),
  fetchPlacesFromApi: jest.fn(),
}));
// NOTE: exhaustive-by-design stub — Google autocomplete is out of scope.
jest.mock('../../../src/hooks/useGooglePlacesAutocomplete.ts', () => ({
  useGooglePlacesAutocomplete: () => ({ places: [], loading: false }),
  fetchGooglePlaceDetails: jest.fn(),
}));
// NOTE: exhaustive-by-design stub — the picker's /api/me/recent-places list.
jest.mock('../../../src/hooks/useRecentPlaces.ts', () => ({
  useRecentPlaces: () => ({ recents: [], saveRecent: jest.fn() }),
}));
// NOTE: exhaustive-by-design stub — popular falls back to the seed list.
jest.mock('../../../src/hooks/usePopularCities.ts', () => ({
  usePopularCities: () => ({ places: [] }),
}));
// NOTE: exhaustive-by-design stub — canonical resolution is a network call.
jest.mock('../../../src/lib/location/resolveCanonical.ts', () => ({
  resolveCanonicalPlace: jest.fn(async (p: any) => p),
}));
// NOTE: intentionally exhaustive — the native module is not available under jest.
jest.mock('expo-location', () => ({
  getForegroundPermissionsAsync: async () => ({ granted: false }),
  getLastKnownPositionAsync: async () => null,
}));

import SubmitGemScreen from '../submit.tsx';
import { submitGem } from '../../../src/services/hiddenGems';
import { requestSuggestions } from '../../../src/platform/input-assistance/services/inputAssistance.ts';
import { sharedSuggestionCache } from '../../../src/platform/input-assistance/services/suggestionCache.ts';
import { checkDraftPair } from '../../../src/platform/input-assistance/hooks/useInputAssistance.ts';
import type { InputSuggestion } from '../../../src/platform/input-assistance/types/inputSuggestion.ts';
import * as mediaService from '../../../src/services/media';
import * as apiToken from '../../../src/services/apiToken.ts';
import { expectSeparateAction } from '../../../src/__fixtures__/accessibilityGroup.ts';
import { INPUT_CONTEXTS as _SEED_CONTEXTS } from '../../../src/platform/input-assistance/types/inputContext.ts';
import { _seedPolicyForTests as _seedPolicy } from '../../../src/platform/input-assistance/services/policyStore.ts';

_seedPolicy(_SEED_CONTEXTS, {
  hidden_gem_location: { debounceMs: 0 },
  neighborhood_picker: { debounceMs: 0 },
  hidden_gem_name: { debounceMs: 0 },
});

const mockRequest = requestSuggestions as jest.MockedFunction<typeof requestSuggestions>;
(submitGem as jest.Mock).mockResolvedValue({ id: 'gem-1' });

/** `validationSuite.ts#projectCityCountryCorrection`, field for field. */
const correction = {
  id: 'hidden_gem_name:validation:city-country', type: 'correction', context: 'hidden_gem_name',
  label: 'Did you mean Paris, France?', subtitle: 'Paris is in France, not Japan.',
  action: { type: 'set_structured_value', value: { kind: 'city_country_correction', city: 'Paris', country: 'France', countryCode: 'FR' } },
  structuredValue: { kind: 'city_country_correction', city: 'Paris', country: 'France', countryCode: 'FR' },
  confidence: 0.7, source: 'canonical', reason: 'Paris is in France, not Japan.', policyVersion: 'input-2026-08',
} as InputSuggestion;

function nameCalls() {
  return mockRequest.mock.calls.map(([r]: any[]) => r).filter((r: any) => r.context === 'hidden_gem_name');
}

beforeEach(() => {
  mockRequest.mockReset();
  mockRequest.mockImplementation((req: any) => Promise.resolve({
    ok: true as const, requestId: 'r', policyVersion: 'input-2026-08',
    suggestions: req.context === 'hidden_gem_name' && req.draft?.country === 'Japan' ? [correction] : [],
  }));
  sharedSuggestionCache.clear();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

async function locationThenName(country: string) {
  await act(async () => { fireEvent.press(screen.getByText('Next')); }); // the photo comes first, and may be left out
  await act(async () => { fireEvent.changeText(screen.getByPlaceholderText('e.g. Tokyo'), 'Paris'); });
  await act(async () => { fireEvent.changeText(screen.getByPlaceholderText('e.g. Japan'), country); });
  await act(async () => { fireEvent.press(screen.getByText('Next')); });
  await act(async () => { fireEvent.changeText(screen.getByPlaceholderText('What locals call it'), 'Lantern Steps'); });
}

describe('G149 — the Gem form sends its city and country to the city-country check', () => {
  it('opens the suggested existing Gem in the installed detail screen and keeps the draft', async () => {
    const push = jest.fn();
    jest.spyOn(jest.requireMock('expo-router'), 'useRouter').mockReturnValue({ back: jest.fn(), push, replace: jest.fn() });
    mockRequest.mockResolvedValue({
      ok: true, requestId: 'existing', policyVersion: 'input-2026-08',
      suggestions: [{
        id: 'hidden_gem_name:dup:hidden_gem:g1', type: 'disambiguation', context: 'hidden_gem_name',
        label: 'Did you mean Lantern Steps?', entityType: 'hidden_gem', entityId: 'g1',
        action: { type: 'open_entity', entityType: 'hidden_gem', entityId: 'g1' },
        structuredValue: { kind: 'resolve_existing', entityType: 'hidden_gem', entityId: 'g1' },
        destination: { route: '/hidden-gem/g1', entityType: 'hidden_gem', entityId: 'g1' },
        confidence: 0.75, source: 'canonical', policyVersion: 'input-2026-08',
      }],
    });
    await render(<SubmitGemScreen />);
    await locationThenName('France');
    await fireEvent.press(await screen.findByTestId('creation-duplicate-g1'));
    expect(push.mock.calls).toEqual([['/gems/g1']]);
    expect(screen.getByDisplayValue('Lantern Steps')).toBeTruthy();
    expect(submitGem).not.toHaveBeenCalled();
  });

  it('the name field sends exactly the pair, and the correction renders in the form', async () => {
    await act(async () => { render(<SubmitGemScreen />); });
    await locationThenName('Japan');
    await waitFor(() => expect(screen.getByTestId('creation-validation-banner')).toBeTruthy());
    expect(screen.getByText('Paris is in France, not Japan.')).toBeTruthy();
    const req = nameCalls().find((r: any) => r.text === 'Lantern Steps');
    expect(req).toBeTruthy();
    expect(req.draft).toEqual({ city: 'Paris', country: 'Japan' });
    expect(req.aiAssist).toBeUndefined();
  });

  it('after the Country is corrected, the name field asks again with the new pair', async () => {
    await act(async () => { render(<SubmitGemScreen />); });
    await locationThenName('Japan');
    await waitFor(() => expect(screen.getByTestId('creation-validation-banner')).toBeTruthy());
    // Back to the location step, correct the Country, forward again.
    await act(async () => { fireEvent.press(screen.getByTestId('gem-wizard-back')); });
    await act(async () => { fireEvent.changeText(screen.getByPlaceholderText('e.g. Japan'), 'France'); });
    await act(async () => { fireEvent.press(screen.getByText('Next')); });
    await waitFor(() => expect(nameCalls().some((r: any) => r.draft?.country === 'France')).toBe(true));
    await waitFor(() => expect(screen.queryByTestId('creation-validation-banner')).toBeNull());
  });

  it('checkDraftPair: only the two strings, trimmed and bounded; neither present → nothing is sent', () => {
    expect(checkDraftPair(null)).toBeNull();
    expect(checkDraftPair({ city: '  ', country: '' })).toBeNull();
    expect(checkDraftPair({ city: ' Paris ', country: null })).toEqual({ city: 'Paris' });
    expect(checkDraftPair({ city: 'x'.repeat(150), country: 'France' })).toEqual({ city: 'x'.repeat(100), country: 'France' });
    expect(Object.keys(checkDraftPair({ city: 'Paris', country: 'France', name: 'secret' } as any)!)).toEqual(['city', 'country']);
  });
});

// Roadmap item 40: the header arrow and the photo removal control, on the real
// wizard. The picker and router stand-ins above are swapped per test; the upload
// is stubbed at the service the screen calls.
describe('wizard controls', () => {
  const back = jest.fn();
  const pickMedia = jest.fn();
  let upload: jest.SpyInstance;
  const button = (name: string) => screen.getByRole('button', { name });
  const press = async (el: ReturnType<typeof screen.getByText>) => { await act(async () => { await fireEvent.press(el); }); };
  const type = async (placeholder: string, text: string) => {
    await act(async () => { await fireEvent.changeText(screen.getByPlaceholderText(placeholder), text); });
  };
  const photo = (name: string) => [{ uri: `file:///test/${name}`, mimeType: 'image/jpeg', fileName: name, width: 10, height: 10 }];
  const done = (name: string) => ({ ok: true, url: `https://cdn.example.com/${name}` });
  const payload = () => (submitGem as jest.Mock).mock.calls.at(-1)![0];

  beforeEach(() => {
    back.mockReset();
    pickMedia.mockReset().mockResolvedValue(photo('one.jpg'));
    (submitGem as jest.Mock).mockReset().mockResolvedValue({ id: 'gem-1' });
    jest.spyOn(jest.requireMock('expo-router'), 'useRouter').mockReturnValue({ back, push: jest.fn(), dismissTo: jest.fn() });
    // The way back is taken with the app-wide router, which first asks whether a page lies below.
    Object.assign(jest.requireMock('expo-router').router, { back, canGoBack: () => true });
    jest.spyOn(jest.requireMock('../../../src/hooks/useMediaPicker.ts'), 'useMediaPicker').mockReturnValue({ pickMedia });
    upload = jest.spyOn(mediaService, 'uploadMedia').mockResolvedValue(done('one.jpg') as any);
  });

  async function openPhotoStep() {
    await act(async () => { await render(<SubmitGemScreen />); });
    expect(screen.getByRole('header', { name: 'Add a photo' })).toBeTruthy();
  }
  /** Photo → Location → Details → Privacy → Review. */
  async function reviewFromPhotoStep() {
    await press(screen.getByText('Next'));
    await type('e.g. Tokyo', 'Hoi An');
    await type('e.g. Japan', 'Vietnam');
    await press(screen.getByText('Next'));
    await type('What locals call it', 'Lantern Steps');
    await press(screen.getByText('Viewpoint'));
    await press(screen.getByText('Next'));
    await press(screen.getByText('Next'));
  }
  async function submitFromPhotoStep() {
    await reviewFromPhotoStep();
    await press(screen.getByText('Submit Gem'));
    expect(submitGem).toHaveBeenCalledTimes(1);
  }

  it('the arrow leaves from the first step, and afterwards goes back exactly one step with every edit kept', async () => {
    await act(async () => { await render(<SubmitGemScreen />); });
    expect(screen.getByRole('header', { name: 'Add a photo' })).toBeTruthy();
    expectSeparateAction(button('Go back'));
    await press(button('Go back'));
    expect(back).toHaveBeenCalledTimes(1);

    await press(screen.getByText('Next'));
    await type('e.g. Tokyo', 'Hoi An');
    await press(screen.getByText('Next'));
    await type('What locals call it', 'Lantern Steps');
    await press(screen.getByText('Viewpoint'));
    await press(screen.getByText('Next'));
    expect(screen.getByRole('header', { name: 'Who can see the location?' })).toBeTruthy();
    expectSeparateAction(button('Back to Details'));
    await press(button('Back to Details'));
    expect(screen.getByPlaceholderText('What locals call it').props.value).toBe('Lantern Steps');
    await press(button('Back to Location'));
    expect(screen.getByPlaceholderText('e.g. Tokyo').props.value).toBe('Hoi An');
    await press(button('Back to Photo'));
    expect(button('Go back')).toBeTruthy();
    expect(back).toHaveBeenCalledTimes(1);
  });

  it('removes the photo, keeps the rest of the form and lets the optional step go on', async () => {
    await openPhotoStep();
    await press(screen.getByText('Choose a photo'));
    expectSeparateAction(button('Remove photo'));
    await press(button('Remove photo'));
    expect(screen.queryByRole('button', { name: 'Remove photo' })).toBeNull();
    expect(screen.getByText('Choose a photo')).toBeTruthy();
    expect(pickMedia).toHaveBeenCalledTimes(1);
    await submitFromPhotoStep();
    expect(payload()).toMatchObject({ name: 'Lantern Steps', category: 'viewpoint', city: 'Hoi An', country: 'Vietnam', imageUrl: undefined });
  });

  it('a failed replacement keeps the photo and shows its error; removing clears both', async () => {
    await openPhotoStep();
    await press(screen.getByText('Choose a photo'));
    upload.mockResolvedValueOnce({ ok: false, message: 'The upload was refused.' });
    await press(screen.getByText('Replace photo'));
    expect(screen.getByText('The upload was refused.')).toBeTruthy();
    await press(button('Remove photo'));
    expect(screen.queryByText('The upload was refused.')).toBeNull();
    // The step is usable again, with the next photo.
    upload.mockResolvedValueOnce(done('three.jpg'));
    await press(screen.getByText('Choose a photo'));
    await submitFromPhotoStep();
    expect(payload().imageUrl).toBe('https://cdn.example.com/three.jpg');
  });

  it.each([
    ['finishes', (settle: (v: unknown) => void) => settle(done('two.jpg'))],
    ['is refused', (settle: (v: unknown) => void) => settle({ ok: false, message: 'Late failure' })],
    ['throws', (_: (v: unknown) => void, fail: (e: Error) => void) => fail(new Error('Late failure'))],
  ])('removing while a replacement is pending stays removed when that upload %s', async (_label, end) => {
    await openPhotoStep();
    await press(screen.getByText('Choose a photo'));
    let settle!: (v: unknown) => void; let fail!: (e: Error) => void;
    upload.mockReturnValueOnce(new Promise((res, rej) => { settle = res; fail = rej; }) as any);
    void fireEvent.press(screen.getByText('Replace photo')); // not awaited: its upload is still open
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('Late failure')).toBeNull(); // pending is not failed
    await press(button('Remove photo'));
    expect(screen.getByText('Choose a photo')).toBeTruthy(); // and nothing is pending any more
    await act(async () => { end(settle, fail); });
    expect(screen.queryByRole('button', { name: 'Remove photo' })).toBeNull();
    expect(screen.queryByText('Late failure')).toBeNull();
    await submitFromPhotoStep();
    expect(payload().imageUrl).toBeUndefined();
  });

  it('a pending replacement is still dropped after leaving the step, coming back and removing', async () => {
    await openPhotoStep();
    await press(screen.getByText('Choose a photo'));
    let settle!: (v: unknown) => void;
    upload.mockReturnValueOnce(new Promise((res) => { settle = res; }) as any);
    void fireEvent.press(screen.getByText('Replace photo')); // not awaited: its upload is still open
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(2));
    await press(screen.getByText('Next'));
    await press(screen.getByTestId('gem-wizard-back'));
    await press(button('Remove photo'));
    await act(async () => { settle(done('two.jpg')); });
    expect(screen.getByText('Choose a photo')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove photo' })).toBeNull();
  });

  it('a replacement that is not removed still lands', async () => {
    await openPhotoStep();
    await press(screen.getByText('Choose a photo'));
    upload.mockResolvedValueOnce(done('two.jpg'));
    await press(screen.getByText('Replace photo'));
    await submitFromPhotoStep();
    expect(payload().imageUrl).toBe('https://cdn.example.com/two.jpg');
  });

  it('a gem whose reply was lost is sent again under the same key; an edit gets a new key, and undoing it gets the first back', async () => {
    const realFetch = globalThis.fetch;
    const fetchMock = jest.fn<Promise<Response>, [string, RequestInit]>(async (): Promise<Response> => { throw new TypeError('Network request failed'); });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    // The real submitGem, so this reads the header the server gets.
    (submitGem as jest.Mock).mockImplementation(jest.requireActual('../../../src/services/hiddenGems').submitGem);
    jest.spyOn(apiToken, 'freshToken').mockResolvedValue(null);
    const submit = async (attempt: number) => {
      await press(screen.getByText('Submit Gem'));
      await waitFor(() => expect(Alert.alert).toHaveBeenCalledTimes(attempt));
    };
    const rename = async (name: string) => {
      for (const step of ['Privacy', 'Details']) await press(button(`Back to ${step}`));
      await type('What locals call it', name);
      for (let i = 0; i < 2; i++) await press(screen.getByText('Next'));
    };
    try {
      await openPhotoStep();
      await reviewFromPhotoStep();
      await submit(1);
      await submit(2);
      await rename('Lantern Stairs');
      await submit(3);
      await rename('Lantern Steps');
      await submit(4);
    } finally { globalThis.fetch = realFetch; }

    const [first, retry, edited, undone] = fetchMock.mock.calls.map(([, init]) => (init.headers as Record<string, string>)['Idempotency-Key']);
    expect(first).toMatch(/^[A-Za-z0-9][A-Za-z0-9._:-]{7,254}$/); // what the server accepts
    expect(retry).toBe(first);
    expect(edited).not.toBe(first);
    expect(undone).toBe(first);
  });
});
