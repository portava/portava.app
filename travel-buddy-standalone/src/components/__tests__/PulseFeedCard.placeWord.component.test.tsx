/**
 * "Pulse posts" on the location settings page, on the card of a post.
 *
 * The app keeps to the word that comes with a post, whatever else the server
 * sent: an older server says `no_location` and sends the town and the venue
 * beside it. The author of the post still sees their own place.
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
let mockViewer = 'viewer-1';
// NOTE: intentionally exhaustive — SessionContext imports Supabase auth.
jest.mock('../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: mockViewer, isAuthed: true }) }));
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
// NOTE: intentionally exhaustive — storage helpers.
jest.mock('../ui/DisplayMediaImage.tsx', () => ({ AvatarImage: () => null }));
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

const VENUE = 'Lantern Kiosk', DISTRICT = 'Harbour Quarter', TOWN = 'Testhaven';

/** What a server sent before it kept to the word: the word, and the whole place beside it. */
const fromAnOlderServer = (locationVisibility: string, over: Partial<PulsePost> = {}): PulsePost => ({
  id: 'post-1', authorId: 'author-1', tripId: null, content: '', mediaUrls: [], visibility: 'public', createdAt: '2026-01-01T00:00:00Z',
  locationName: VENUE, locationCity: TOWN, locationCountry: 'Nowhereland', locationDistrict: DISTRICT, venueName: VENUE, locationVisibility, hotelBlurApplied: false,
  author: { id: 'author-1', username: 'alice', name: 'Alice', avatarUrl: null }, likeCount: 0, commentCount: 0, likedByMe: false,
  canLike: true, canComment: true, canShare: true, spanTags: [], spanHashtags: [], savedByMe: false, ...over,
});

const WORDS: Array<[word: string, told: string[]]> = [
  ['no_location', []], ['exact_hidden', []], ['city_only', [TOWN]], ['neighborhood', [DISTRICT, TOWN]], ['venue_tagged', [VENUE, TOWN]],
  ['a_word_from_later', []],
];
const named = () => { const text = JSON.stringify(screen.toJSON()); return [VENUE, DISTRICT, TOWN].filter((name) => new RegExp(name, 'i').test(text)); };

async function show(post: PulsePost, viewer: string) {
  mockViewer = viewer;
  await render(<PulseFeedCard item={pulsePostToFeedItem(post, viewer)} />);
}

describe('what the card of a post tells about its place', () => {
  for (const picture of [false, true]) for (const [word, told] of WORDS) {
    it(`${word}${picture ? ', with a photo' : ''}: somebody else, from an older server`, async () => {
      await show(fromAnOlderServer(word, picture ? { mediaUrls: ['https://example.com/a.jpg'] } : {}), 'viewer-1');
      expect(named()).toEqual(told);
      // There is nothing to correct on a card that names no place.
      expect(screen.queryByTestId('wrong-place-btn-post-1') !== null).toBe(told.length > 0);
    });
    it(`${word}${picture ? ', with a photo' : ''}: the author sees their own place`, async () => {
      await show(fromAnOlderServer(word, picture ? { mediaUrls: ['https://example.com/a.jpg'] } : {}), 'author-1');
      expect(named()).toEqual([VENUE, TOWN]);
    });
  }

  it('a server that keeps to the word sends no place, and the card names none', async () => {
    await show(fromAnOlderServer('no_location', { locationName: null, locationCity: null, locationCountry: null, locationDistrict: null, venueName: null }), 'viewer-1');
    expect(named()).toEqual([]);
    expect(screen.queryByTestId('wrong-place-btn-post-1')).toBeNull();
  });

  it('while nobody is known to be signed in, nobody is taken for the author', () => {
    expect(pulsePostToFeedItem(fromAnOlderServer('no_location')).neighborhood).toBeUndefined();
    expect(pulsePostToFeedItem(fromAnOlderServer('no_location', { authorId: '' }), '').neighborhood).toBeUndefined();
  });
});
