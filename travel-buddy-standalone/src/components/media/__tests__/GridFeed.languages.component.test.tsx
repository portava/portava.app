/**
 * The media feed in Vietnamese and in Arabic, from the row of filters down to the request. Without a connection people
 * must read exactly that, although the sentence it is recognised by is now in their language; a filter reaches the
 * server as its code; and the category of a post, a code of the server, is shown in words.
 */
import React from 'react';
import { inLanguage } from '../../../i18n/testing/inLanguage.ts';

// NOTE: Synthetic session events drive the existing app owner observer; the feed, its hook and its request are real.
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
// NOTE: the space above the navigation bar is not under test.
jest.mock('../../../hooks/useBottomInset.ts', () => ({ useLayoverAwareBottomInset: () => 24 }));

const WORDS = {
  vi: { offline: 'Không có kết nối', advice: 'Hãy kiểm tra kết nối rồi thử lại.', following: 'Đang theo dõi', saved: 'Đã lưu' },
  ar: { offline: 'لا يوجد اتصال', advice: 'يُرجى التحقق من الاتصال وإعادة المحاولة.', following: 'من تتابعهم', saved: 'المحفوظات' },
};
const POST = { id: 'post-1', mediaType: 'image', posterUrl: null, thumbnailUrl: null, width: 200, height: 300, durationMs: null, contentType: 'food', creatorId: 'c1', locationLabel: 'Hội An' };

const [originalFetch, base] = [global.fetch, process.env.EXPO_PUBLIC_API_BASE_URL];
beforeEach(() => { process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.lab.test'; });
afterEach(() => {
  global.fetch = originalFetch;
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = base;
});

describe.each(['vi', 'ar'] as const)('the media feed in %s', (locale) => {
  const app = inLanguage(locale, () => ({
    ...require('../GridFeed.tsx') as typeof import('../GridFeed.tsx'),
    ...require('../../../stores/mediaStore.ts') as typeof import('../../../stores/mediaStore.ts'),
    ...require('../../../services/discoveryViewerScope.ts') as typeof import('../../../services/discoveryViewerScope.ts'),
    ...require('../../../i18n/index.ts') as typeof import('../../../i18n/index.ts'),
    ...require('../../../services/__tests__/observedOwnerSessionFixture.ts') as typeof import('../../../services/__tests__/observedOwnerSessionFixture.ts'),
  }));

  it('says that there is no connection, and asks for the chosen filter by its code', async () => {
    const { GridFeed, MediaStoreProvider, setDiscoveryViewerFromSession, seedObservedOwnerSession, codeText, render, screen, fireEvent, englishOnScreen } = app();
    const words = WORDS[locale];
    setDiscoveryViewerFromSession('alice');
    mockToken = seedObservedOwnerSession('alice', 'a1').access_token;
    const asked: (string | null)[] = [];
    let online = false;
    global.fetch = (async (input: string) => {
      const url = new URL(String(input));
      if (!online) { asked.push(url.searchParams.get('filter')); throw new TypeError('Network request failed'); }
      const feed = url.pathname === '/api/media/feed';
      if (feed) asked.push(url.searchParams.get('filter'));
      return { url: url.href, ok: feed, status: feed ? 200 : 404, redirected: false, headers: new Headers(), json: async () => (feed ? { items: [POST], nextCursor: null, sessionId: url.searchParams.get('sessionId') } : {}) };
    }) as unknown as typeof fetch;

    await render(<MediaStoreProvider><GridFeed /></MediaStoreProvider>);
    await screen.findByText(words.offline);
    expect(screen.getByText(words.advice)).toBeTruthy();
    expect(screen.getByText(words.saved)).toBeTruthy();
    expect(englishOnScreen('media')).toEqual([]);

    online = true;
    await fireEvent.press(screen.getByText(words.following));
    await screen.findByText('Hội An');
    expect(asked).toEqual(['all', 'following']);
    expect(codeText('food')).not.toBe('food');
    expect(screen.getByText(codeText('food'))).toBeTruthy();
    expect(englishOnScreen('media')).toEqual([]);
  });
});

describe('the media feed in English', () => {
  const app = inLanguage('en', () => ({
    ...require('../GridFeed.tsx') as typeof import('../GridFeed.tsx'),
    ...require('../../../stores/mediaStore.ts') as typeof import('../../../stores/mediaStore.ts'),
    ...require('../../../services/discoveryViewerScope.ts') as typeof import('../../../services/discoveryViewerScope.ts'),
    ...require('../../../services/__tests__/observedOwnerSessionFixture.ts') as typeof import('../../../services/__tests__/observedOwnerSessionFixture.ts'),
  }));

  it('tells a missing connection from a failure of the server', async () => {
    const { GridFeed, MediaStoreProvider, setDiscoveryViewerFromSession, seedObservedOwnerSession, render, screen, fireEvent } = app();
    setDiscoveryViewerFromSession('alice');
    mockToken = seedObservedOwnerSession('alice', 'a1').access_token;
    let online = false;
    global.fetch = (async (input: string) => {
      if (!online) throw new TypeError('Network request failed');
      return { url: String(input), ok: false, status: 500, redirected: false, headers: new Headers(), json: async () => ({}) };
    }) as unknown as typeof fetch;
    await render(<MediaStoreProvider><GridFeed /></MediaStoreProvider>);
    await screen.findByText('No connection');
    online = true;
    await fireEvent.press(screen.getByText('Try again'));
    await screen.findByText('Couldn’t load feed');
    expect(screen.queryByText('No connection')).toBeNull();
  });
});
