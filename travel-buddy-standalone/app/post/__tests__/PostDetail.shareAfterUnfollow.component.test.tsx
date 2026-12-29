/**
 * The post page is built anew when an unfollow, block or mute is answered. What was pressed in its share sheet must still
 * end in its action. The page, the sheet and the check of the post are real; the network and the phone's sheets are not.
 */
import React from 'react';
import { Alert, Platform, Share } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

// NOTE: deliver the native iOS dismissal event; a sheet that is taken out with its page never reports it.
jest.mock('react-native', () => require('../../../src/__fixtures__/modalDismissal.ts').withModalDismissal(jest.requireActual('react-native')));
jest.mock('../../../src/lib/supabase.ts', () => require('../../../src/services/__tests__/observedAuthStub.ts'));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — the native clipboard is asserted at its boundary.
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useLocalSearchParams: () => ({ id: 'post-1' }),
  useFocusEffect: (effect: () => void | (() => void)) => { jest.requireActual('react').useEffect(effect, [effect]); },
  router: { ...jest.requireActual('expo-router').router, push: jest.fn(), back: jest.fn() },
}));
jest.mock('../../../src/context/SessionContext.tsx', () => ({
  ...jest.requireActual('../../../src/context/SessionContext.tsx'),
  useSession: () => ({ userId: 'me', isAuthed: true, configured: true }),
}));
jest.mock('../../../src/services/posts.ts', () => ({ ...jest.requireActual('../../../src/services/posts.ts'), getPostById: jest.fn() }));
jest.mock('../../../src/hooks/useNavBarCollapse.ts', () => ({
  ...jest.requireActual('../../../src/hooks/useNavBarCollapse.ts'), NavBarFiller: () => null, useNavBarScrollHandler: () => () => {},
}));
jest.mock('../../../src/components/CommentsSheet.tsx', () => ({ ...jest.requireActual('../../../src/components/CommentsSheet.tsx'), CommentsSection: () => null }));
jest.mock('../../../src/components/TranslatedContent.tsx', () => ({ ...jest.requireActual('../../../src/components/TranslatedContent.tsx'), TranslatedContent: () => null }));
jest.mock('../../../src/components/ui/KeyboardSafeView.tsx', () => ({
  ...jest.requireActual('../../../src/components/ui/KeyboardSafeView.tsx'),
  KeyboardSafeScrollView: ({ children }: { children: React.ReactNode }) => children,
}));

import PostDetail from '../[id].tsx';
import { getPostById } from '../../../src/services/posts.ts';
import { _resetTestSupabase, _setTestSupabase } from '../../../src/services/apiToken.ts';
import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, observedOwnerAccessToken, seedObservedOwnerSession } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';

const realFetch = global.fetch, realBase = process.env.EXPO_PUBLIC_API_BASE_URL, realOS = Platform.OS;
let checks: Array<() => void>;
beforeEach(() => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  setDiscoveryViewerFromSession('me'); seedObservedOwnerSession('me', 'login');
  const session = { access_token: observedOwnerAccessToken('me', 'login'), expires_at: Math.floor(Date.now() / 1000) + 3600 };
  _setTestSupabase({ auth: { getSession: async () => ({ data: { session } }) } } as never);
  checks = [];
  global.fetch = jest.fn((url: string) => (String(url).endsWith('/api/posts/post-1?check=share')
    ? new Promise((resolve) => { checks.push(() => resolve({ ok: true, status: 200, json: async () => ({ id: 'post-1', canShare: true, canRepost: true }) } as Response)); })
    : Promise.resolve({ ok: false, status: 404, json: async () => ({}) } as Response))) as unknown as typeof fetch;
  jest.mocked(getPostById).mockResolvedValue({ ok: true, data: {
    id: 'post-1', authorId: 'other', tripId: null, content: 'Sunset', mediaUrls: [], media: [], visibility: 'public', status: 'active',
    createdAt: '2026-10-16T10:00:00Z', updatedAt: '2026-10-16T10:00:00Z', author: { id: 'other', handle: 'o', name: 'O', avatarUrl: null },
    likeCount: 0, stampCount: 0, commentCount: 0, shareCount: 0, likedByMe: false, savedByMe: false, saveCount: 0,
    canLike: true, canComment: true, canShare: true, filterId: 'original', filterIntensity: 0, tags: [], hashtagUsages: [],
  } } as never);
  jest.mocked(Clipboard.setStringAsync).mockClear();
  jest.spyOn(Share, 'share').mockResolvedValue({ action: Share.sharedAction });
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(async () => {
  jest.mocked(Share.share).mockRestore(); jest.mocked(Alert.alert).mockRestore();
  Object.defineProperty(Platform, 'OS', { configurable: true, value: realOS });
  global.fetch = realFetch;
  if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
  await act(async () => { _resetTestSupabase(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); });
});

const settle = async (step: () => unknown = () => {}) => { await act(async () => { await step(); await new Promise((r) => setTimeout(r, 0)); }); };

it.each([
  ['Share Post', () => jest.mocked(Share.share).mock.calls, []],
  ['Copy Link', () => jest.mocked(Clipboard.setStringAsync).mock.calls, ['Copied']],
] as Array<[string, () => unknown[][], string[]]>)('"%s" is done after a mute that is answered during the check', async (label, done, said) => {
  await render(<PostDetail />);
  await settle();
  await settle(() => { void fireEvent.press(screen.getAllByLabelText('More options')[0]!); });
  await settle(() => { void fireEvent.press(screen.getByText('Share post')); });
  await settle(() => { void fireEvent.press(screen.getAllByText(label).at(-1)!); });
  expect(checks).toHaveLength(1);
  const reads = jest.mocked(getPostById).mock.calls.length;
  await settle(invalidateDiscoveryCaches);
  expect(jest.mocked(getPostById).mock.calls.length).toBeGreaterThan(reads); // the page is a new one
  await settle(() => checks[0]!());
  expect(done()).toEqual([]);
  await settle(() => checks[1]?.());
  expect(done()).toHaveLength(1);
  expect(jest.mocked(Alert.alert).mock.calls.map(([title]) => title)).toEqual(said);
});
