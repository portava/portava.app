/**
 * What the media area sends, stores and compares is the same in every language. When a text on the screen takes the
 * place of such a value, nothing fails in English: the answer of the server is refused, hidden gems open the wrong
 * view, and a question reaches other travellers in a language they cannot read.
 */
import React from 'react';
import { inLanguage } from '../../../i18n/testing/inLanguage.ts';

// NOTE: Synthetic session events drive the existing app owner observer; the services under test are the real ones.
jest.mock('../../../lib/supabase.ts', () => {
  const listeners = new Set<unknown>();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners,
    onAuthStateChange(listener: unknown) {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  } } };
});
let mockToken: string | null = null;
jest.mock('../../../services/apiToken.ts', () => ({ ...jest.requireActual('../../../services/apiToken.ts'), freshToken: async () => mockToken }));
// NOTE: intentionally exhaustive — the prompt is behind a flag, and Safe Return only matters for its other half.
jest.mock('../../../context/FeatureFlagsContext.tsx', () => ({ useFeatureFlags: () => ({ isEnabled: () => true }) }));
jest.mock('../../../hooks/useSafeReturnActive.ts', () => ({ useSafeReturnActive: () => ({ active: false, loading: false }) }));

const USER = '11111111-1111-4111-8111-111111111111';
const ID = '22222222-2222-4222-8222-222222222222';
const [originalFetch, base] = [global.fetch, process.env.EXPO_PUBLIC_API_BASE_URL];
const sent: { url: string; body: unknown }[] = [];
/** The server answers every request with this body. */
const answer = (body: () => Promise<unknown>) => {
  global.fetch = (async (url: string, init?: RequestInit) => {
    sent.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return { url: String(url), ok: true, status: 200, redirected: false, headers: new Headers(), json: body };
  }) as unknown as typeof fetch;
};
beforeEach(() => { sent.length = 0; process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.lab.test'; });
afterEach(() => {
  global.fetch = originalFetch;
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = base;
});

const WORDS = {
  vi: { busy: 'Có đông không?', age: 'Hình ảnh mới nhất: 28 phút trước', asked: /^Đã hỏi/ },
  ar: { busy: 'هل المكان مزدحم؟', age: 'آخر تحديث للصور: \u2068قبل 28 دقيقة\u2069', asked: /^تم سؤال/ },
};

describe.each(['vi', 'ar'] as const)('media values in %s', (locale) => {
  const app = inLanguage(locale, () => ({
    ...require('../components/RequestAViewPrompt.tsx') as typeof import('../components/RequestAViewPrompt.tsx'),
    ...require('../services/mediaProjection.ts') as typeof import('../services/mediaProjection.ts'),
    ...require('../../../services/media/dubbing.ts') as typeof import('../../../services/media/dubbing.ts'),
    viewRequest: require('../services/viewRequest.ts') as typeof import('../services/viewRequest.ts'),
    ...require('../../../services/discoveryViewerScope.ts') as typeof import('../../../services/discoveryViewerScope.ts'),
    ...require('../../../services/__tests__/observedOwnerSessionFixture.ts') as typeof import('../../../services/__tests__/observedOwnerSessionFixture.ts'),
  }));
  beforeEach(() => {
    app().setDiscoveryViewerFromSession(USER);
    mockToken = app().seedObservedOwnerSession(USER, 's1').access_token;
  });

  it('accepts the answer about AI audio, which names it in the fixed English of the server', async () => {
    const state = { consentRevision: 'a'.repeat(64), optedIn: false, label: 'AI-generated translated audio', disclosureVersion: 'synthetic-dubbing-v1' };
    answer(async () => state);
    await expect(app().getDubbingConsent({ userId: USER, assetId: ID }, 'vi')).resolves.toEqual(state);
  });

  it('asks others the question every phone asks, whatever the button says', async () => {
    const { RequestAViewPrompt, viewRequest, render, screen, fireEvent, englishOnScreen } = app();
    const words = WORDS[locale];
    viewRequest._setTestFreshToken('token');
    answer(async () => ({ coverage: { lastObservedAt: '2026-09-26T09:32:00.000Z', ageMinutes: 28, lastUpdateLabel: '28m ago', stale: true, noCoverage: false } }));
    await render(<RequestAViewPrompt placeId={ID} />);
    await screen.findByText(words.age);
    expect(englishOnScreen('media')).toEqual([]);
    answer(async () => ({ requestId: 'r1', recipientCount: 2, recipientsDetermined: true }));
    await fireEvent.press(screen.getByText(words.busy));
    await screen.findByText(words.asked);
    expect(sent.at(-1)).toEqual({ url: 'https://api.lab.test/api/v1/media/view-requests', body: { subjectId: ID, claimFamily: 'crowd.level', question: 'Is the entrance still busy?', city: null, zoneId: null, coverageScore: null } });
  });

  it('knows a bucket of hidden gems by its code when the server names it in this language', () => {
    const world = app().mapWorldProjection({ forYouNow: [{ category: 'hidden_gem', label: locale === 'vi' ? 'Viên ngọc ẩn' : 'جواهر خفية', freshPerspectives: 3 }] });
    expect(world.forYouNow[0]).toMatchObject({ lens: 'gems', kind: 'recently_confirmed', count: 3 });
  });
});
