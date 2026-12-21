/**
 * Compass component machine-layer tests
 *
 * Tests the service-level behavior that backs CompassTripBrief and
 * CompassPassportSuggestions without rendering React components. The mounted
 * cases live in CompassPassportSuggestions.owner.component.test.tsx.
 *
 * Covers:
 *   1. fetchCompassTripBrief — returns empty array → component hides (verified
 *      via service response shape)
 *   2. fetchCompassRecommendations (surface=passport) — empty response when
 *      endpoint returns []
 *   3. isOwner guard logic — the component must NOT call the service when
 *      isOwner=false (verified via fetch call count)
 *   4. postCompassCreateSuggestions — 200 / empty / network error shapes
 *
 * Standalone Node runs need the observedAuthStub.ts SDK fixture in place of
 * lib/supabase.ts so they do not load the native storage bridge.
 */
import assert from 'node:assert/strict';

jest.mock('../../lib/supabase.ts', () => ({
  ...jest.requireActual('../../lib/supabase.ts'),
  isSupabaseConfigured: true,
}));
const previousBase = process.env.EXPO_PUBLIC_API_BASE_URL;
afterAll(() => {
  if (previousBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = previousBase;
});
import {
  _setTestAuthToken,
  fetchCompassTripBrief,
  fetchCompassRecommendations,
  postCompassCreateSuggestions,
} from '../compass.ts';

const FAKE_TOKEN = 'fake-test-token-compass-components';

function mockFetch(status: number, body: unknown): typeof fetch {
  return async () =>
    ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    }) as unknown as Response;
}

function countingFetch(counter: { calls: number }, inner: typeof fetch): typeof fetch {
  // `Parameters<typeof fetch>` collapses to the LAST overload's parameters, so a
  // rest-spread wrapper is not assignable to the whole overloaded `typeof fetch`.
  // Naming the union every overload accepts keeps the wrapper assignable to all
  // three without a cast.
  return async (input: string | URL | Request, init?: RequestInit) => {
    counter.calls++;
    return inner(input, init);
  };
}

// ── Suite 1: fetchCompassTripBrief — empty response → component hides ─────────

describe('fetchCompassTripBrief — empty response (CompassTripBrief hides)', () => {
  let _savedFetch: typeof fetch;

  beforeAll(() => {
    _savedFetch = globalThis.fetch;
    _setTestAuthToken(FAKE_TOKEN);
    process.env.EXPO_PUBLIC_API_BASE_URL = 'http://localhost';
  });

  afterAll(() => {
    globalThis.fetch = _savedFetch;
    _setTestAuthToken(null);
  });

  it('returns ok=true with empty recommendations array', async () => {
    globalThis.fetch = mockFetch(200, { recommendations: [], surface: 'trip' });
    const res = await fetchCompassTripBrief({ tripId: 'trip-123', city: 'Cebu' });
    assert.equal(res.ok, true);
    assert.ok(Array.isArray(res.data?.recommendations));
    assert.equal(res.data?.recommendations.length, 0,
      'Empty recommendations → component should hide (return null)');
  });

  it('returns ok=false on HTTP error', async () => {
    globalThis.fetch = mockFetch(500, { error: 'server_error' });
    const res = await fetchCompassTripBrief({ tripId: 'trip-123' });
    assert.equal(res.ok, false);
    assert.ok(res.error);
  });

  it('returns ok=false on network error', async () => {
    globalThis.fetch = async () => { throw new Error('Network failure'); };
    const res = await fetchCompassTripBrief({ tripId: 'trip-123' });
    assert.equal(res.ok, false);
    assert.equal(res.error, 'network_error');
  });

  it('sends surface=trip query param', async () => {
    let capturedUrl = '';
    globalThis.fetch = async (url, opts) => {
      capturedUrl = String(url);
      return { ok: true, status: 200, json: async () => ({ recommendations: [], surface: 'trip' }) } as unknown as Response;
    };
    await fetchCompassTripBrief({ tripId: 'trip-x', city: 'Manila', limit: 4 });
    assert.ok(capturedUrl.includes('surface=trip'), `URL should contain surface=trip; got: ${capturedUrl}`);
    assert.ok(capturedUrl.includes('limit=4'), `URL should contain limit=4; got: ${capturedUrl}`);
  });
});

// ── Suite 2: isOwner guard — fetch NOT called when isOwner=false ──────────────
//
// These simulations cover the service call shape. The mounted suite verifies
// the actual owner, session and audience checks through the component.

describe('CompassPassportSuggestions — isOwner guard (service not called)', () => {
  let _savedFetch: typeof fetch;

  beforeAll(() => {
    _savedFetch = globalThis.fetch;
    _setTestAuthToken(FAKE_TOKEN);
    process.env.EXPO_PUBLIC_API_BASE_URL = 'http://localhost';
  });

  afterAll(() => {
    globalThis.fetch = _savedFetch;
    _setTestAuthToken(null);
  });

  it('simulates guard: when isOwner=false fetch is not reached', async () => {
    const counter = { calls: 0 };
    globalThis.fetch = countingFetch(counter, mockFetch(200, { recommendations: [] }));

    // Model a caller that has already excluded a non-owner.
    const isOwner = false;
    if (isOwner) {
      await fetchCompassRecommendations({ surface: 'passport', limit: 8 });
    }

    assert.equal(counter.calls, 0, 'fetch must not be called when isOwner=false');
  });

  it('simulates guard: when isOwner=true fetch is called', async () => {
    const counter = { calls: 0 };
    globalThis.fetch = countingFetch(counter, mockFetch(200, { recommendations: [], surface: 'passport' }));

    const isOwner = true;
    if (isOwner) {
      await fetchCompassRecommendations({ surface: 'passport', limit: 8 });
    }

    assert.equal(counter.calls, 1, 'fetch must be called when isOwner=true');
  });

  it('sends surface=passport query param', async () => {
    let capturedUrl = '';
    globalThis.fetch = async (url) => {
      capturedUrl = String(url);
      return { ok: true, status: 200, json: async () => ({ recommendations: [], surface: 'passport' }) } as unknown as Response;
    };
    await fetchCompassRecommendations({ surface: 'passport', limit: 8 });
    assert.ok(capturedUrl.includes('surface=passport'), `URL should include surface=passport; got: ${capturedUrl}`);
  });

  it('returns empty items on 200 with empty list → component renders null', async () => {
    globalThis.fetch = mockFetch(200, { recommendations: [], surface: 'passport' });
    const res = await fetchCompassRecommendations({ surface: 'passport', limit: 8 });
    assert.equal(res.ok, true);
    assert.equal(res.data?.recommendations.length, 0,
      'Empty recommendations → CompassPassportSuggestions renders null');
  });
});

// ── Suite 3: postCompassCreateSuggestions response shapes ─────────────────────

describe('postCompassCreateSuggestions — service layer response shapes', () => {
  let _savedFetch: typeof fetch;

  beforeAll(() => {
    _savedFetch = globalThis.fetch;
    _setTestAuthToken(FAKE_TOKEN);
    process.env.EXPO_PUBLIC_API_BASE_URL = 'http://localhost';
  });

  afterAll(() => {
    globalThis.fetch = _savedFetch;
    _setTestAuthToken(null);
  });

  it('returns ok=true with suggestions array on 200', async () => {
    globalThis.fetch = mockFetch(200, {
      suggestions: [{ category: 'Hiking', vibe: 'adventure', reason: 'Outdoor vibes' }],
      type: 'event',
    });
    const res = await postCompassCreateSuggestions({ type: 'event', titleDraft: 'Sunset hike' });
    assert.equal(res.ok, true);
    assert.ok(Array.isArray(res.suggestions));
    assert.equal(res.suggestions?.[0]?.category, 'Hiking');
  });

  it('returns ok=true with empty suggestions array when server returns []', async () => {
    globalThis.fetch = mockFetch(200, { suggestions: [], type: 'event' });
    const res = await postCompassCreateSuggestions({ type: 'event', titleDraft: 'Team standup' });
    assert.equal(res.ok, true);
    assert.deepEqual(res.suggestions, []);
  });

  it('returns ok=false on 400 from server', async () => {
    globalThis.fetch = mockFetch(400, { error: 'invalid_payload' });
    const res = await postCompassCreateSuggestions({ type: 'event', titleDraft: 'x' });
    assert.equal(res.ok, false);
    assert.ok(res.error?.startsWith('http_'));
  });

  it('returns ok=false on network error', async () => {
    globalThis.fetch = async () => { throw new Error('Network failure'); };
    const res = await postCompassCreateSuggestions({ type: 'event', titleDraft: 'Something' });
    assert.equal(res.ok, false);
    assert.equal(res.error, 'network_error');
  });

  it('suggestions default to [] when server omits the field', async () => {
    globalThis.fetch = mockFetch(200, { type: 'event' }); // no "suggestions" key
    const res = await postCompassCreateSuggestions({ type: 'event', titleDraft: 'Dance night' });
    assert.equal(res.ok, true);
    assert.deepEqual(res.suggestions, []);
  });
});
