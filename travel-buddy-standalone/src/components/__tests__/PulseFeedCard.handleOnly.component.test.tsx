/**
 * The circle of an author without a picture, on the card of a post.
 *
 * An author who does not show their name is "@handle" on the card. The circle
 * holds the first two letters of it, "LA" for @lab_ana, not the "@".
 */
import React from 'react';
import { render, screen } from '@testing-library/react-native';

// NOTE: intentionally exhaustive — the real modules below reach native code, the
// network or Supabase, none of which is there under jest.
jest.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ auth: { getSession: jest.fn().mockResolvedValue({ data: { session: null } }), onAuthStateChange: jest.fn(() => ({ data: { subscription: { unsubscribe: jest.fn() } } })) } }),
}));
// NOTE: intentionally exhaustive — a native key store.
jest.mock('expo-secure-store', () => ({ getItemAsync: jest.fn().mockResolvedValue(null), setItemAsync: jest.fn(), deleteItemAsync: jest.fn() }));
// NOTE: intentionally exhaustive — the router needs a mounted navigation tree.
jest.mock('expo-router', () => ({
  router: { push: jest.fn() }, useLocalSearchParams: () => ({}),
  useFocusEffect: (effect: () => void | (() => void)) => { const React = require('react'); React.useEffect(effect, []); },
}));
// NOTE: intentionally exhaustive — SessionContext imports Supabase auth.
jest.mock('../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: 'viewer-1', isAuthed: true }) }));
// NOTE: intentionally exhaustive — BlockedIdsContext subscribes to Supabase.
jest.mock('../../context/BlockedIdsContext.tsx', () => ({ useBlockedIds: () => ({ blockedIds: new Set(), blockerIds: new Set(), isLoading: false }) }));
// NOTE: intentionally exhaustive — native insets.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }), SafeAreaProvider: ({ children }: any) => children }));
jest.mock('react-native-reanimated', () => { const Reanimated = require('react-native-reanimated/mock'); Reanimated.useReducedMotion = () => false; return Reanimated; });
// NOTE: intentionally exhaustive — needs navigation at run time.
jest.mock('../PlanPickerController.tsx', () => ({ usePlanPicker: () => ({ open: jest.fn(), isAdded: () => false }) }));
// NOTE: intentionally exhaustive — a native gradient.
jest.mock('expo-linear-gradient', () => ({ LinearGradient: ({ children }: any) => children ?? null }));
// NOTE: intentionally exhaustive — storage helpers.
jest.mock('../CachedImage.tsx', () => ({ CachedImage: () => null, withStorageParams: (uri: string) => uri }));
// NOTE: intentionally exhaustive — signs private pictures; nobody here has one. The real AvatarImage draws the circle.
jest.mock('../../services/mediaUrl.ts', () => ({ PRIVATE_BUCKETS: [], hydrateMediaUrls: async () => ({}), useHydratedMedia: () => ({ resolved: {}, sources: {}, loading: false }) }));
// NOTE: intentionally exhaustive — reads highlights from the server.
jest.mock('../../hooks/useHighlightRingState.ts', () => ({ useHighlightRingState: () => null }));
// NOTE: intentionally exhaustive — the ring draws with native code; what it holds is kept.
jest.mock('../HighlightRing.tsx', () => ({ HighlightRing: ({ children }: any) => children ?? null }));
// NOTE: intentionally exhaustive — sheets and buttons that are not looked at here.
jest.mock('../HighlightViewer.tsx', () => ({ HighlightViewer: () => null }));
// NOTE: intentionally exhaustive — as above.
jest.mock('../ReportSheet.tsx', () => ({ ReportSheet: () => null }));
// NOTE: intentionally exhaustive — as above.
jest.mock('../SaveButton.tsx', () => ({ SaveButton: () => null }));
// NOTE: intentionally exhaustive — as above.
jest.mock('../PostEngagementBar.tsx', () => ({ PostEngagementBar: () => null }));
// NOTE: intentionally exhaustive — as above.
jest.mock('../compass/CompassFeedbackMenu.tsx', () => ({ CompassFeedbackMenu: () => null }));
// NOTE: intentionally exhaustive — as above.
jest.mock('../compass/CompassWhySheet.tsx', () => ({ CompassWhySheet: () => null }));
// NOTE: intentionally exhaustive — as above.
jest.mock('../StampOverlayBadge.tsx', () => ({ MediaStampOverlay: () => null }));
// NOTE: intentionally exhaustive — native video.
jest.mock('../ui/VideoThumbnail.tsx', () => ({ VideoThumbnail: () => null }));
// NOTE: intentionally exhaustive — as above.
jest.mock('../RichText.tsx', () => ({ RichText: () => null }));
// NOTE: intentionally exhaustive — as above.
jest.mock('../PlaceQuickActions.tsx', () => ({ PlaceQuickActions: () => null }));
// NOTE: intentionally exhaustive — as above.
jest.mock('../PostWrongPlaceSheet.tsx', () => ({ PostWrongPlaceSheet: () => null }));
// NOTE: intentionally exhaustive — writes to the server.
jest.mock('../../services/postEngagement.ts', () => ({ deletePost: jest.fn() }));
// NOTE: intentionally exhaustive — writes to the server.
jest.mock('../../services/posts.ts', () => ({ hidePost: jest.fn() }));

import { PulseFeedCard } from '../PulseFeedCard.tsx';
import { pulsePostToFeedItem, type PulsePost } from '../../services/pulse.ts';

const post = (author: { username: string | null; name: string | null }) => ({
  id: 'post-1', authorId: 'author-1', tripId: null, content: '', mediaUrls: [], visibility: 'public', createdAt: '2026-01-01T00:00:00Z', locationVisibility: 'no_location',
  author: { id: 'author-1', avatarUrl: null, ...author }, likeCount: 0, commentCount: 0, likedByMe: false, canLike: true, canComment: true, canShare: true,
  spanTags: [], spanHashtags: [], savedByMe: false,
}) as unknown as PulsePost;

it.each([
  ['no name is shown', { username: 'lab_ana', name: null }, '@lab_ana', 'LA'],
  ['an older server repeats the handle as the name', { username: 'lab_ana', name: 'lab_ana' }, '@lab_ana', 'LA'],
  ['a name is shown', { username: 'lab_ana', name: 'Ana Real' }, 'Ana Real', 'AR'],
])('%s', async (_what, author, name, initials) => {
  await render(<PulseFeedCard item={pulsePostToFeedItem(post(author), 'viewer-1')} />);
  expect(screen.getAllByText(name).length).toBeGreaterThan(0);
  expect(screen.getAllByText(initials).length).toBeGreaterThan(0);
  expect(screen.queryByText('@L')).toBeNull();
});
