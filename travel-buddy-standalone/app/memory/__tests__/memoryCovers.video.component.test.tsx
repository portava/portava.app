/**
 * The picture of a memory (or an archived story) whose first item is a video, in every list that shows one.
 *
 * An image view cannot draw a video file. These lists handed it the video's own address, so the card stayed empty, for
 * the owner too. Pinned for each list, through the real image components and the real signing hook:
 *   - a photo is drawn as before and carries no video mark;
 *   - a video draws the poster stored beside it and is marked as a video; the video file never reaches an image view;
 *   - a video without a poster (refused, or gone when it is loaded) still shows the marked video tile;
 *   - a shared post keeps its own cover.
 * The same for posts (of a recap, of a hashtag), for the postcards of a destination and for highlights, and for what the
 * edit form saves.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import PlaceFeedScreen from '../location.tsx';
import StoryArchive from '../../story-archive.tsx';
import DestinationDetailScreen from '../../destinations/[city].tsx';
import RecapDetailScreen from '../../recaps/[id].tsx';
import HashtagFeedScreen from '../../hashtag/[slug].tsx';
import ArchivedHighlightsScreen from '../../highlights/archived.tsx';
import { PassportHighlightsStrip } from '../../../src/components/passport/PassportHighlightsStrip.tsx';
import { MemoriesStrip } from '../../../src/components/MemoriesStrip.tsx';
import { MemoriesTab } from '../../../src/components/MemoriesTab.tsx';
import { PassportHomePreviews } from '../../../src/components/passport/PassportHomePreviews.tsx';
import { ProfileMemoryAlbums } from '../../../src/features/memories/social/ProfileMemoryAlbums.tsx';
import { TripMemorySection } from '../../../src/features/memories/TripMemorySection.tsx';
import { CandidateInbox } from '../../../src/features/memories/candidates/CandidateInbox.tsx';
import { POST_REFERENCE_MEDIA_TYPE } from '../../../src/constants/postReference.ts';
import { usePassport } from '../../../src/hooks/usePassport.ts';
import { getMemoryFeed, getTripMemory, getUserMemories } from '../../../src/services/memories.ts';
import { getStoryArchive } from '../../../src/services/storyArchive.ts';
import { getPlaceRecap } from '../../../src/services/placeRecaps.ts';
import { getHashtag, getHashtagFeed } from '../../../src/services/hashtag.ts';
import { fetchArchivedHighlights } from '../../../src/services/highlights.ts';
import { uploadMedia } from '../../../src/services/media.ts';
import { updatePassportMemory } from '../../../src/services/passportStamps.ts';
import { listMemoryCandidates } from '../../../src/features/memories/candidates/memoryCandidatesApi.ts';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';

let mockParams: Record<string, unknown> = {};
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useFocusEffect: (cb: () => void) => jest.requireActual('react').useEffect(cb, [cb]),
  useLocalSearchParams: () => mockParams,
  Stack: { Screen: () => null },
}));
// NOTE: intentionally exhaustive — expo-image is a native view; this one says which address it was given.
jest.mock('expo-image', () => {
  const { createElement } = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return { Image: (props: Record<string, unknown>) => createElement(View, { ...props, testID: 'drawn-image' }) };
});
// The only stand-in on the way from a stored address to a picture: the server's signer. It refuses what is listed.
const mockRefused = new Set<string>();
jest.mock('../../../src/lib/batchSignMedia.ts', () => ({
  ...jest.requireActual('../../../src/lib/batchSignMedia.ts'),
  batchSignUrls: async (urls: string[]) => new Map(urls.map((u) => [u, mockRefused.has(u) ? u : `https://signed.test/${u}?token=t`])),
  lastSignOutcome: () => null,
}));
// NOTE: intentionally exhaustive — the real observer against a controlled SDK.
jest.mock('../../../src/lib/supabase.ts', () => jest.requireActual('../../../src/services/__tests__/observedAuthStub.ts'));
// NOTE: intentionally exhaustive — the viewer the screens see.
jest.mock('../../../src/context/SessionContext', () => ({ useSession: () => ({ userId: 'me', loading: false }) }));
jest.mock('../../../src/context/SessionContext.tsx', () => ({ useSession: () => ({ userId: 'me', loading: false }) }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — the tab bar's animated context is not under test.
jest.mock('../../../src/hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => undefined, NavBarFiller: () => null }));
// NOTE: intentionally exhaustive — a shared post reads itself from the server; here only that it is the one drawn.
jest.mock('../../../src/components/PostReferenceCard.tsx', () => {
  const { createElement } = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return { PostReferenceCover: ({ uri }: { uri: string }) => createElement(View, { testID: 'post-reference-cover', uri }) };
});
// NOTE: intentionally exhaustive — the player is a native video view; it is not part of a list.
jest.mock('../../../src/components/ui/SharedVideoPlayer.tsx', () => {
  const { createElement } = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return { SharedVideoPlayer: ({ uri }: { uri: string }) => createElement(View, { testID: 'video-player', uri }) };
});
// NOTE: intentionally exhaustive — saving has its own tests.
jest.mock('../../../src/components/SaveButton.tsx', () => ({ SaveButton: () => null }));
// NOTE: intentionally exhaustive — the owner's album list is ProfileMemoryAlbums, covered on its own here.
jest.mock('../../../src/features/memories/social/OwnMemoryAlbums.tsx', () => ({ OwnMemoryAlbums: () => null }));
jest.mock('../../../src/services/memories.ts', () => ({
  ...jest.requireActual('../../../src/services/memories.ts'), getMemoryFeed: jest.fn(), getUserMemories: jest.fn(), getTripMemory: jest.fn(),
}));
jest.mock('../../../src/services/storyArchive.ts', () => ({
  ...jest.requireActual('../../../src/services/storyArchive.ts'), getStoryArchive: jest.fn(),
}));
jest.mock('../../../src/services/storyRetentionPolicy.ts', () => ({
  ...jest.requireActual('../../../src/services/storyRetentionPolicy.ts'),
  fetchStoryRetentionPolicy: jest.fn(async () => ({ status: 'unavailable', reason: 'network' })),
}));
jest.mock('../../../src/services/placeRecaps.ts', () => ({
  ...jest.requireActual('../../../src/services/placeRecaps.ts'), getPlaceRecap: jest.fn(),
}));
jest.mock('../../../src/services/hashtag.ts', () => ({
  ...jest.requireActual('../../../src/services/hashtag.ts'), getHashtag: jest.fn(), getHashtagFeed: jest.fn(),
}));
jest.mock('../../../src/services/highlights.ts', () => ({
  ...jest.requireActual('../../../src/services/highlights.ts'), fetchArchivedHighlights: jest.fn(),
}));
jest.mock('../../../src/context/LocationContext.tsx', () => ({
  ...jest.requireActual('../../../src/context/LocationContext.tsx'), useLocationContext: () => ({ locationState: { place: { city: null } } }),
}));
jest.mock('../../../src/services/media.ts', () => ({ ...jest.requireActual('../../../src/services/media.ts'), uploadMedia: jest.fn() }));
jest.mock('../../../src/services/passportStamps.ts', () => ({
  ...jest.requireActual('../../../src/services/passportStamps.ts'), updatePassportMemory: jest.fn(),
}));
// NOTE: intentionally exhaustive — the sheet opens the phone's own picker; here one press picks this photo.
jest.mock('../../../src/components/ui/MediaSourceSheet.tsx', () => {
  const { createElement } = jest.requireActual('react');
  const { Pressable } = jest.requireActual('react-native');
  return { MediaSourceSheet: ({ visible, onClose, onResult }: { visible: boolean; onClose: () => void; onResult: (asset: unknown) => void }) => (visible
    ? createElement(Pressable, { testID: 'pick-photo', onPress: () => { onClose(); onResult({ uri: 'file:///picked.jpg', mimeType: 'image/jpeg' }); } }) : null) };
});
jest.mock('../../../src/features/memories/candidates/memoryCandidatesApi.ts', () => ({
  ...jest.requireActual('../../../src/features/memories/candidates/memoryCandidatesApi.ts'), listMemoryCandidates: jest.fn(),
}));
// NOTE: intentionally exhaustive — the real hook reads the whole passport over the network.
jest.mock('../../../src/hooks/usePassport', () => ({ usePassport: jest.fn(), isProfileStaleSince: () => false, markProfileStale: jest.fn() }));
// NOTE: intentional stub — the trips service imports Supabase.
jest.mock('../../../src/services/trips', () => ({ listMyTrips: async () => [] }));

type Media = { mediaUrl: string; mediaType: string };
const VIDEO = 'post-media/me/clip.mov';
const POSTER = `${VIDEO}.poster.jpg`;
const photo: Media = { mediaUrl: 'post-media/me/beach.jpg', mediaType: 'image/jpeg' };
const video: Media = { mediaUrl: VIDEO, mediaType: 'video/quicktime' };
const sharedPost: Media = { mediaUrl: 'portava-post-reference:11111111-1111-4111-8111-111111111111', mediaType: POST_REFERENCE_MEDIA_TYPE };

const memory = (cover: Media | null) => ({
  id: 'm1', ownerId: 'me', title: 'Beach day', caption: null, visibility: 'public', state: 'published', createdAt: '2026-10-01T10:00:00Z', items: [], cover,
});
/** A memory of the passport names its file `photoUrl`, and says only "image" or "video". */
const entry = (m: Media) => ({
  id: 'p1', userId: 'me', title: 'Beach day', description: null, city: 'Cebu', country: null, category: 'city', visibility: 'private', verificationLevel: 'self',
  photoUrl: m.mediaUrl, mediaType: m.mediaType.split('/')[0], earnedAt: '2026-05-01T00:00:00Z', tripId: null,
});
const access = { viewerId: 'me', isCurrent: () => true, signal: new AbortController().signal };

type Surface = [name: string, open: (m: Media) => Promise<unknown>];
const memoryLists: Surface[] = [
  ['the memories strip', async (m) => {
    jest.mocked(getMemoryFeed).mockResolvedValue({ ok: true, memories: [memory(m)], nextCursor: null } as never);
    await render(<MemoriesStrip />);
  }],
  ['the albums of a profile', async (m) => {
    jest.mocked(getUserMemories).mockResolvedValue({ ok: true, memories: [memory(m)], nextCursor: null } as never);
    await render(<ProfileMemoryAlbums userId="me" />);
  }],
  ['the albums of a profile, when only the items came', async (m) => {
    jest.mocked(getUserMemories).mockResolvedValue({ ok: true, memories: [{ ...memory(null), items: [m] }], nextCursor: null } as never);
    await render(<ProfileMemoryAlbums userId="me" />);
  }],
  ['the memory of a trip', async (m) => {
    jest.mocked(getTripMemory).mockResolvedValue({ ok: true, memory: memory(m) } as never);
    await render(<TripMemorySection tripId="t1" isOwner tripStatus="completed" />);
  }],
  ['the memories of a place', async (m) => {
    mockParams = { city: 'Cebu', country: 'PH', label: 'Cebu' };
    jest.mocked(getMemoryFeed).mockResolvedValue({ ok: true, memories: [memory(m)], nextCursor: null } as never);
    await render(<PlaceFeedScreen />);
  }],
];
const otherLists: Surface[] = [
  ['the memories of the passport', async (m) => {
    await render(<MemoriesTab memories={[entry(m)] as never} loading={false} onReload={jest.fn()} />);
  }],
  ['the passport home', async (m) => {
    // The projection behind this page does not say whether the file is a photo or a video.
    const memoryView: Record<string, unknown> = entry(m);
    delete memoryView.mediaType;
    await render(<PassportHomePreviews userId="me" isOwner hookOverride={{ data: {
      userId: 'me', identity: { userId: 'me' }, restricted: false, recentStamps: [], memories: [memoryView], upcomingPlans: [], featuredJourney: null, actions: {}, sharedContext: null,
    } } as never} />);
  }],
  ['a destination of the passport', async (m) => {
    mockParams = { city: jest.requireActual('../../../src/utils/destinationGrouping.ts').encodeDestinationKey('cebu|') };
    jest.mocked(usePassport).mockReturnValue({
      memories: [entry(m)], stamps: [], postcards: [], loading: false, sectionLoading: { memories: false, stamps: false, postcards: false },
      memoriesUnreadable: false, postcardsUnreadable: false, stampsError: null, reload: jest.fn(),
    } as never);
    await render(<DestinationDetailScreen />);
  }],
  ['the story archive', async (m) => {
    jest.mocked(getStoryArchive).mockResolvedValue({ ok: true, stories: [{
      id: 's1', owner_id: 'me', media_url: m.mediaUrl, media_type: m.mediaType, caption: 'Beach day', state: 'expired', expires_at: null, deleted_at: null,
      saved_to_highlight_id: null, created_at: '2026-10-01T10:00:00Z',
      retention: { audienceEndedAt: null, engagementPurgeAt: null, purgeAt: null, recoverableUntil: null, recoverable: false, purgeImminent: false },
    }] });
    await render(<StoryArchive />);
  }],
  ['the memory suggestions', async (m) => {
    jest.mocked(listMemoryCandidates).mockResolvedValue({ ok: true, candidates: [{
      id: 'ep-1', startedAt: '2026-03-02T19:00:00.000Z', endedAt: null, city: 'Cebu', country: null, captureCount: 1, previewUrls: [m.mediaUrl],
    }] } as never);
    await render(<CandidateInbox access={access} />);
  }],
  ['a post of a recap', (m) => openRecap({ mediaUrl: m.mediaUrl, mediaType: m.mediaType, thumbnailUrl: null })],
  ['a post of a hashtag', async (m) => {
    // The feed names the files of a post, not what they are.
    mockParams = { slug: 'beach' };
    jest.mocked(getHashtag).mockResolvedValue({ ok: true, data: { id: 'h1', slug: 'beach', name: 'Beach', usageCount: 1, isFollowing: false, topCity: null, createdAt: '2026-10-01T10:00:00Z' } } as never);
    jest.mocked(getHashtagFeed).mockImplementation(async (_target, tab, scope) => ({ ok: true, data: { tab, scope, nextCursor: null, hasMore: false, items: [{
      id: 'post1', type: 'post', content: 'Beach day', mediaUrls: [m.mediaUrl], createdAt: '2026-10-01T10:00:00Z', likeCount: 0, commentCount: 0, author: null, tags: [], hashtagUsages: [],
    }] } }) as never);
    await render(<HashtagFeedScreen />);
  }],
  ['the archived highlights', (m) => openArchive({ mediaThumbnailUrl: null, ...m })],
  ['the highlights of the passport', (m) => openHighlights({ thumbnailUrl: null, ...m })],
];
async function openArchive(highlight: Record<string, unknown>) {
  jest.mocked(fetchArchivedHighlights).mockResolvedValue({ ok: true, data: [{ id: 'hl1', ownerId: 'me', caption: 'Beach day', createdAt: '2026-10-01T10:00:00Z', ...highlight }] } as never);
  await render(<ArchivedHighlightsScreen />);
}
async function openHighlights(highlight: Record<string, unknown>) {
  await render(<PassportHighlightsStrip highlights={[{ id: 'hl1', ...highlight }]} hasActive allViewed={false} />);
}
async function openRecap(payload: Record<string, unknown>) {
  mockParams = { id: 'r1' };
  jest.mocked(getPlaceRecap).mockResolvedValue({ error: null, data: {
    recap: { id: 'r1', place_id: 'pl1', status: 'published', created_at: '2026-10-01T10:00:00Z', current_version_id: 'v1' },
    version: { id: 'v1', version_number: 1, title: 'A day in Cebu', summary: '', status: 'published', place_snapshot: {} },
    chapters: [], snapshots: [{ source_id: 's1', snapshot_kind: 'post', payload: { caption: 'Beach day', ...payload } }],
  } } as never);
  await render(<RecapDetailScreen />);
}
/** A destination with one postcard. The postcard's picture is drawn twice: across the top of the page, and in its row. */
async function openPostcard(card: Record<string, unknown>) {
  mockParams = { city: jest.requireActual('../../../src/utils/destinationGrouping.ts').encodeDestinationKey('cebu|') };
  jest.mocked(usePassport).mockReturnValue({
    memories: [], stamps: [], loading: false, sectionLoading: { memories: false, stamps: false, postcards: false },
    memoriesUnreadable: false, postcardsUnreadable: false, stampsError: null, reload: jest.fn(),
    postcards: [{ id: 'c1', postId: 'post1', caption: 'Beach day', locationName: null, locationCity: 'Cebu', locationCountry: null, createdAt: '2026-05-01T00:00:00Z', ...card }],
  } as never);
  await render(<DestinationDetailScreen />);
}

/** The pictures of people. The photograph across the top of a hashtag is the app's own (cityPhotos.ts), not a cover. */
const covers = () => screen.queryAllByTestId('drawn-image').filter((node) => !uriOf(node)?.startsWith('https://images.unsplash.com/'));
const uriOf = (node: { props: unknown }) => (node.props as { source?: { uri?: string } }).source?.uri;
const drawn = () => covers().map(uriOf);
const signed = (ref: string) => `https://signed.test/${ref}?token=t`;
const videoMarks = () => screen.queryAllByTestId('icon-Play').length;
const settle = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = {};
  mockRefused.clear();
  setDiscoveryViewerFromSession('me');
  seedObservedOwnerSession('me', 'one');
});
afterEach(async () => { await cleanup(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); });

describe.each([...memoryLists, ...otherLists])('%s', (_name, open) => {
  it('draws a photo as it is, with no video mark', async () => {
    await open(photo);
    await waitFor(() => expect(drawn()).toEqual([signed(photo.mediaUrl)]));
    expect(videoMarks()).toBe(0);
  });

  it('draws the poster of a video and marks it, and never gives the video file to an image', async () => {
    await open(video);
    await waitFor(() => expect(drawn()).toEqual([signed(POSTER)]));
    expect(videoMarks()).toBe(1);
  });

  it('shows the marked video tile when the server has no poster to give', async () => {
    mockRefused.add(POSTER);
    await open(video);
    await waitFor(() => expect(videoMarks()).toBe(1));
    await settle();
    expect(drawn()).toEqual([]);
    expect(videoMarks()).toBe(1);
  });

  it('shows the marked video tile when the poster cannot be loaded', async () => {
    await open(video);
    await waitFor(() => expect(drawn()).toEqual([signed(POSTER)]));
    await act(async () => { fireEvent(covers()[0]!, 'error'); });
    expect(drawn()).toEqual([]);
    expect(videoMarks()).toBe(1);
  });
});

describe('where a memory opens from its card', () => {
  const passportHome = otherLists.find(([name]) => name === 'the passport home')![1];
  const passportMemories = otherLists.find(([name]) => name === 'the memories of the passport')![1];

  it('the passport home plays the video it opens, and still shows a photo as a photo', async () => {
    await passportHome(video);
    await act(async () => { fireEvent.press(screen.getByLabelText('Memory: Beach day')); });
    expect((screen.getByTestId('video-player').props as { uri?: string }).uri).toBe(VIDEO);
    expect(drawn()).not.toContain(signed(VIDEO));
    await cleanup();

    await passportHome(photo);
    await act(async () => { fireEvent.press(screen.getByLabelText('Memory: Beach day')); });
    await waitFor(() => expect(drawn()).toEqual([signed(photo.mediaUrl), signed(photo.mediaUrl)]));
    expect(screen.queryByTestId('video-player')).toBeNull();
  });

  it('the edit form asks for the stored photo the way every private photo is asked for', async () => {
    await passportMemories(photo);
    await act(async () => { fireEvent.press(screen.getByLabelText('Edit memory, Beach day')); });
    await waitFor(() => expect(drawn()).toEqual([signed(photo.mediaUrl), signed(photo.mediaUrl)]));
  });

  it('a photo put in place of a video is saved as a photo, and the card stops being a video', async () => {
    const replacement = 'post-media/me/new.jpg';
    jest.mocked(uploadMedia).mockResolvedValue({ ok: true, url: replacement, mediaType: 'image/jpeg' } as never);
    jest.mocked(updatePassportMemory).mockResolvedValue({ ok: true, data: undefined } as never);
    await passportMemories(video);
    await act(async () => { fireEvent.press(screen.getByLabelText('Edit memory, Beach day')); });
    await act(async () => { fireEvent.press(screen.getByText('Change')); });
    await act(async () => { fireEvent.press(screen.getByTestId('pick-photo')); });
    expect(videoMarks()).toBe(1); // the card behind the form; the form shows the picked photo
    await act(async () => { fireEvent.press(screen.getByText('Save')); });
    expect(updatePassportMemory).toHaveBeenCalledWith('p1', { photoUrl: replacement, mediaType: 'image' });
    await waitFor(() => expect(drawn()).toEqual([signed(replacement)]));
    expect(videoMarks()).toBe(0);
  });

  it('a memory whose video is taken away is no video any more', async () => {
    jest.mocked(updatePassportMemory).mockResolvedValue({ ok: true, data: undefined } as never);
    await passportMemories(video);
    await act(async () => { fireEvent.press(screen.getByLabelText('Edit memory, Beach day')); });
    await act(async () => { fireEvent.press(screen.getByLabelText('Remove memory photo')); });
    await act(async () => { fireEvent.press(screen.getByText('Save')); });
    expect(updatePassportMemory).toHaveBeenCalledWith('p1', { photoUrl: null, mediaType: null });
    await settle();
    expect(drawn()).toEqual([]);
    expect(videoMarks()).toBe(0);
  });

  it('the edit form of a video memory shows its poster, marked as a video', async () => {
    await passportMemories(video);
    await act(async () => { fireEvent.press(screen.getByLabelText('Edit memory, Beach day')); });
    await waitFor(() => expect(drawn()).toEqual([signed(POSTER), signed(POSTER)]));
    expect(videoMarks()).toBe(2);
  });
});

describe('where a small picture was recorded with the file', () => {
  const small = 'post-media/me/small.jpg';
  it.each<[string, () => Promise<unknown>, number]>([
    ['a photo of a recap', () => openRecap({ ...photo, thumbnailUrl: small }), 0],
    ['a video of a recap', () => openRecap({ ...video, thumbnailUrl: small }), 1],
    ['a photo highlight of the passport', () => openHighlights({ ...photo, thumbnailUrl: small }), 0],
    ['a video highlight of the passport', () => openHighlights({ ...video, thumbnailUrl: small }), 1],
    ['an archived video highlight', () => openArchive({ ...video, mediaThumbnailUrl: small }), 1],
  ])('%s: the small picture is drawn', async (_what, open, marks) => {
    await open();
    await waitFor(() => expect(drawn()).toEqual([signed(small)]));
    expect(videoMarks()).toBe(marks);
  });
});

describe('a postcard of a destination', () => {
  const item = (m: Media, thumbnail: string | null = null) => ({
    mediaUrl: m.mediaUrl, media: [{ id: 'i1', url: m.mediaUrl, media_type: m.mediaType.split('/')[0], thumbnail_url: thumbnail, processing_status: 'ready' }],
  });

  it('draws a photo as it is, with no video mark', async () => {
    await openPostcard(item(photo));
    await waitFor(() => expect(drawn()).toEqual([signed(photo.mediaUrl), signed(photo.mediaUrl)]));
    expect(videoMarks()).toBe(0);
  });

  it.each([
    ['the recorded poster', item(video, 'post-media/me/poster.jpg'), 'post-media/me/poster.jpg'],
    ['the poster stored beside it', item(video), POSTER],
    ['the poster stored beside it, when only the address came', { mediaUrl: VIDEO, media: [] }, POSTER],
  ])('a video draws %s and its row is marked as a video', async (_what, card, still) => {
    await openPostcard(card);
    await waitFor(() => expect(drawn()).toEqual([signed(still), signed(still)]));
    expect(videoMarks()).toBe(1);
  });
});

describe('the person behind an entry, without a shown name, is the @handle', () => {
  const person = { id: 'u1', handle: 'lab_ana', name: null, avatarUrl: null };
  it.each([
    ['the memories strip', async () => { await render(<MemoriesStrip />); }],
    ['the memories of a place', async () => { mockParams = { city: 'Cebu', country: 'PH', label: 'Cebu' }; await render(<PlaceFeedScreen />); }],
  ])('%s', async (_name, open) => {
    jest.mocked(getMemoryFeed).mockResolvedValue({ ok: true, memories: [{ ...memory(photo), owner: person }], nextCursor: null } as never);
    await open();
    expect(await screen.findByText('@lab_ana')).toBeTruthy();
  });

  it('a post of a hashtag, seen and spoken', async () => {
    mockParams = { slug: 'beach' };
    jest.mocked(getHashtag).mockResolvedValue({ ok: true, data: { id: 'h1', slug: 'beach', name: 'Beach', usageCount: 1, isFollowing: false, topCity: null, createdAt: '2026-10-01T10:00:00Z' } } as never);
    jest.mocked(getHashtagFeed).mockImplementation(async (_target, tab, scope) => ({ ok: true, data: { tab, scope, nextCursor: null, hasMore: false, items: [{
      id: 'post1', type: 'post', content: 'Beach day', mediaUrls: [], createdAt: '2026-10-01T10:00:00Z', likeCount: 0, commentCount: 0, author: person, tags: [], hashtagUsages: [],
    }] } }) as never);
    await render(<HashtagFeedScreen />);
    expect(await screen.findByText('@lab_ana')).toBeTruthy();
    expect(screen.queryByText('lab_ana')).toBeNull();
    expect(screen.getByLabelText('View author @lab_ana')).toBeTruthy();
    expect(screen.getByLabelText('Open post 1 by @lab_ana')).toBeTruthy();
  });
});

describe.each(memoryLists)('%s', (_name, open) => {
  it('a shared post keeps its own cover', async () => {
    await open(sharedPost);
    const cover = await screen.findByTestId('post-reference-cover');
    expect((cover.props as { uri?: string }).uri).toBe(sharedPost.mediaUrl);
    await settle();
    expect(drawn()).toEqual([]);
    expect(videoMarks()).toBe(0);
  });
});
