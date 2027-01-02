/**
 * A private picture on a card is signed once and loaded once.
 *
 * The real cards, CachedImage, MediaCard, VideoThumbnail, hydration and signer
 * are mounted. The network and the native image view are the only doubles of the
 * picture path. The answer for the original arrives before the answer for the
 * sized picture: a card that asks for both then loads both.
 *
 * Run with: pnpm --dir travel-buddy-standalone run test:component
 */
import React from 'react';
import { act, render, screen } from '@testing-library/react-native';

const mockLoads: string[] = [];
const mockFail: { load?: () => void } = {};
// NOTE: native image double — one entry for each address the native view is given.
jest.mock('expo-image', () => ({
  Image: ({ source, onError, cachePolicy }: { source?: { uri: string }; onError?: () => void; cachePolicy?: string }) => {
    const R = require('react') as typeof import('react');
    const { View } = require('react-native');
    R.useEffect(() => { if (source) mockLoads.push(source.uri); }, [source?.uri]); // eslint-disable-line react-hooks/exhaustive-deps
    mockFail.load = onError;
    return <View testID="native-image" source={source} cachePolicy={cachePolicy} />;
  },
}));
// NOTE: intentionally exhaustive — expo-router needs a mounted navigation tree.
jest.mock('expo-router', () => ({
  router: { push: jest.fn() }, useRouter: () => ({ push: jest.fn() }), useLocalSearchParams: () => ({}),
  useFocusEffect: (effect: () => void | (() => void)) => { require('react').useEffect(effect, []); },
}));
// NOTE: intentionally exhaustive — SessionContext imports Supabase auth.
jest.mock('../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: 'viewer-1', isAuthed: true }) }));
// NOTE: intentionally exhaustive — subscribes to Supabase realtime.
jest.mock('../../context/BlockedIdsContext.tsx', () => ({
  useBlockedIds: () => ({ blockedIds: new Set(), blockerIds: new Set(), isLoading: false }),
}));
// NOTE: intentionally exhaustive — native insets.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('react-native-reanimated', () => {
  const Reanimated = require('react-native-reanimated/mock');
  Reanimated.useReducedMotion = () => false;
  return Reanimated;
});
// NOTE: intentionally exhaustive — native gradient module.
jest.mock('expo-linear-gradient', () => ({ LinearGradient: ({ children }: { children?: React.ReactNode }) => children ?? null }));

// NOTE: intentional stub — the travel scene that stands in for a picture that is gone. It is a stock picture of the
// app, never one of a person, so the loads below count only the picture of the card.
jest.mock('../ui/CityPhoto.tsx', () => ({ CityPhoto: ({ children }: { children?: React.ReactNode }) => children ?? null }));

// The rest of a card draws no post picture; what reads services or native sheets is left out.
// NOTE: intentional stub — needs a navigation context.
jest.mock('../PlanPickerController.tsx', () => ({ usePlanPicker: () => ({ open: jest.fn(), isAdded: () => false }) }));
// NOTE: intentional stub — reads highlight services.
jest.mock('../../hooks/useHighlightRingState.ts', () => ({ useHighlightRingState: () => null }));
// NOTE: intentional stub — native modal and player.
jest.mock('../HighlightViewer.tsx', () => ({ HighlightViewer: () => null }));
// NOTE: intentional stub — native bottom sheet.
jest.mock('../ReportSheet.tsx', () => ({ ReportSheet: () => null }));
// NOTE: intentional stub — reads bookmark services.
jest.mock('../SaveButton.tsx', () => ({ SaveButton: () => null }));
// NOTE: intentional stub — reads engagement services.
jest.mock('../PostEngagementBar.tsx', () => ({ PostEngagementBar: () => null }));
// NOTE: intentional stub — needs the Compass context.
jest.mock('../compass/CompassFeedbackMenu.tsx', () => ({ CompassFeedbackMenu: () => null }));
// NOTE: intentional stub — native bottom sheet.
jest.mock('../compass/CompassWhySheet.tsx', () => ({ CompassWhySheet: () => null }));
// NOTE: intentional stub — reads hidden choices from services.
jest.mock('../compass/HideCardMenu.tsx', () => ({ HideCardMenu: () => null }));
// NOTE: intentional stub — reads location context.
jest.mock('../LocationChip.tsx', () => ({ LocationChip: () => null }));
// NOTE: intentional stub — reads place services.
jest.mock('../PlaceQuickActions.tsx', () => ({ PlaceQuickActions: () => null }));
// NOTE: intentional stub — native bottom sheet.
jest.mock('../PostWrongPlaceSheet.tsx', () => ({ PostWrongPlaceSheet: () => null }));
// NOTE: intentional stub — the full-screen post loads its own media and comments.
jest.mock('../PostTakeover.tsx', () => ({ PostTakeover: () => null }));
// NOTE: intentional stub — makes real Supabase calls.
jest.mock('../../services/postEngagement.ts', () => ({ deletePost: jest.fn() }));
// NOTE: intentional stub — makes real Supabase calls.
jest.mock('../../services/posts.ts', () => ({ hidePost: jest.fn() }));

import { CachedImage } from '../CachedImage.tsx';
import { PulseFeedCard } from '../PulseFeedCard.tsx';
import { PostcardsTab } from '../PostcardsTab.tsx';
import { EventDiscoveryCard } from '../EventDiscoveryCard.tsx';
import { EventCard } from '../cards/EventCard.tsx';
import { PostcardList } from '../PassportSections.tsx';
import { _setTestSignTokenProvider } from '../../lib/batchSignMedia.ts';
import { notifyMediaCredentialsChanged } from '../../hooks/useMediaScopeKey.ts';
import { _setDiscoveryTokenSourceForTests, getCommunityPlaces } from '../../services/discovery.ts';
import { ANONYMOUS_VIEWER, currentDiscoveryScope, invalidateDiscoveryCaches, noteDiscoveryViewer, viewerKeyForToken } from '../../services/discoveryViewerScope.ts';

const REF = 'post-media/u-1/1.jpg';
/** A cover that is a video file, and the poster the server stores beside it. */
const CLIP = 'post-media/u-1/clip.mp4';
const POSTER = `${CLIP}.poster.jpg`;
const PUBLIC = 'https://project.supabase.co/storage/v1/object/public/covers/1.jpg';
const address = (width: number | 'original', viewer = 'one', turn = 1, ref = REF) =>
  `https://storage.example.test/signed/${viewer}/${turn}/${ref}?w=${width}`;

const event = (coverUrl: string, coverMediaType: 'image' | 'video') => ({
  id: 'evt-1', hostId: 'host-1', hostName: 'Jane', hostHandle: 'jane', hostAvatarUrl: null, title: 'Night market',
  startsAt: '2027-08-01T18:00:00Z', endsAt: null, coverUrl, coverMediaType, state: 'open', visibility: 'public',
  rsvpOptions: ['going'], goingCount: 4, waitlistCount: 0, category: 'Music', city: 'Cebu', isHost: false, myRsvp: null,
}) as unknown as React.ComponentProps<typeof EventDiscoveryCard>['event'];

const cards: [string, number | 'original', (uri: string) => React.ReactElement][] = [
  ['a feed post', 400, uri => <PulseFeedCard item={{
    id: 'post-1', type: 'post', city: 'Cebu', timeAgo: '2h ago', tags: [], caption: null, mediaUrl: uri,
    author: { id: 'a-1', name: 'Alice', username: 'alice', avatarUrl: null, verified: false, isOfficial: false },
  } as unknown as React.ComponentProps<typeof PulseFeedCard>['item']} />],
  // The first postcard is drawn across the page. At 400 pixels it was soft on every phone.
  ['a Passport postcard', 900, uri => <PostcardsTab isOwner={false} postcards={[{
    id: 'pc-1', postId: 'post-1', mediaUrl: uri, visibility: 'public', status: 'active', pinnedAt: null, createdAt: '2026-12-01T00:00:00Z',
  } as unknown as React.ComponentProps<typeof PostcardsTab>['postcards'][number]]} />],
  ['an event in Discovery', 600, uri => <EventDiscoveryCard event={event(uri, 'image')} onPress={() => {}} />],
  ['the video cover of an event in Discovery', 600, uri => <EventDiscoveryCard event={event(uri, 'video')} onPress={() => {}} />],
  ['an event card', 600, uri => <EventCard id="evt-1" title="Night market" startsAt={null} coverUrl={uri} goingCount={4} onPress={() => {}} />],
  ['a post in a Passport list', 'original', uri => <PostcardList posts={[{ id: 'post-1', media: [{ url: uri, kind: 'image' }], title: 'Bay' } as never]} />],
];

let token: string | null;
let requests: { urls: string[]; width: number | 'original' }[];
/** How the signer answers a size: an address, or a refusal. */
let refused: (width: number | 'original') => boolean;
/** The signer gives no answer: no connection, or this status for the whole request. */
let down: 'no connection' | number | null;
const originalFetch = globalThis.fetch;
const originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;

async function viewer(id: string | null) {
  token = id;
  await act(async () => { noteDiscoveryViewer(viewerKeyForToken(id)); });
}
/** In steps: one act draws only its last state and would hide a picture that came and went. */
const settle = async () => {
  for (let i = 0; i < 24; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
};
const shown = () => screen.queryAllByTestId('native-image').map(el => el.props.source?.uri);

beforeEach(async () => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.example.test';
  mockLoads.length = 0;
  requests = [];
  refused = () => false;
  down = null;
  _setTestSignTokenProvider(async () => token);
  _setDiscoveryTokenSourceForTests(async () => token);
  await viewer('one');
  globalThis.fetch = (async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as { urls: string[]; transform?: { width: number } };
    const width = body.transform?.width ?? 'original';
    requests.push({ urls: body.urls, width });
    const turn = requests.filter(request => request.width === width).length;
    const failure = down;
    const answer = (url: string) => refused(width) || ![REF, CLIP, POSTER].includes(url) ? null : address(width, String(token), turn, url);
    await new Promise(resolve => setTimeout(resolve, width === 'original' ? 10 : 40));
    if (failure === 'no connection') throw new TypeError('Network request failed');
    if (failure) return { ok: false, status: failure } as Response;
    return { ok: true, status: 200, json: async () => ({ signed: Object.fromEntries(body.urls.map(url => [url, answer(url)])), ttlSeconds: 3600 }) } as Response;
  }) as typeof fetch;
});
afterEach(async () => {
  await viewer(null);
  _setTestSignTokenProvider(null);
  _setDiscoveryTokenSourceForTests(null);
  globalThis.fetch = originalFetch;
  if (originalBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = originalBase;
});

describe.each(cards)('%s', (_name, width, card) => {
  it('asks for one signature and loads one address, also when it is drawn again', async () => {
    const view = await render(card(REF));
    expect(shown()).toEqual([]); // the placeholder, and never the bare reference
    await settle();
    expect({ requests, loads: mockLoads }).toEqual({ requests: [{ urls: [REF], width }], loads: [address(width)] });
    await view.rerender(card(REF));
    await settle();
    expect(requests).toHaveLength(1);
    expect(mockLoads).toHaveLength(1);
  });

  it('takes the picture away when the account signs out', async () => {
    await render(card(REF));
    await settle();
    expect(shown()).toEqual([address(width)]);
    await viewer(null);
    expect(shown()).toEqual([]);
    await settle();
    expect(shown()).toEqual([]);
    expect(mockLoads).toEqual([address(width)]);
  });

  it('loads a public picture once from its own address, without a signature', async () => {
    await render(card(PUBLIC));
    await settle();
    expect(requests).toEqual([]);
    expect(mockLoads).toHaveLength(1);
    expect(mockLoads[0].split('?')[0]).toBe(PUBLIC);
  });
});

describe.each(cards.filter(([, width]) => width !== 'original'))('%s, when its size fails', (_name, width, card) => {
  it('shows the original when the signature for the size is refused', async () => {
    refused = asked => asked !== 'original';
    await render(card(REF));
    await settle();
    expect(requests.map(request => request.width)).toEqual([width, 'original']);
    expect(mockLoads).toEqual([address('original')]);
    expect(shown()).toEqual([address('original')]);
  });

  it('signs the picture again when its address does not load, once', async () => {
    await render(card(REF));
    await settle();
    await act(async () => { mockFail.load?.(); });
    expect(shown()).toEqual([]);
    await settle();
    expect(requests.map(request => request.width)).toEqual([width, 'original']);
    expect(mockLoads).toEqual([address(width), address('original')]);
    await act(async () => { mockFail.load?.(); });
    await settle();
    expect(requests).toHaveLength(2);
    expect(shown()).toEqual([]);
  });
});

it.each([['a feed post', 400], ['a Passport postcard', 900], ['an event in Discovery', 600], ['an event card', 600]] as const)(
  'asks for a public picture of %s at %d pixels', async (name, width) => {
    await render(cards.find(([label]) => label === name)![2](PUBLIC));
    await settle();
    expect(mockLoads).toEqual([`${PUBLIC}?width=${width}&quality=80`]);
  });

describe.each([
  ['the video cover of an event in Discovery', (uri: string) => <EventDiscoveryCard event={event(uri, 'video')} onPress={() => {}} />],
  ['an event card with a video cover', (uri: string) => <EventCard id="evt-1" title="Night market" startsAt={null} coverUrl={uri} goingCount={4} onPress={() => {}} />],
] as const)('%s that is a video file', (_name, card) => {
  it('draws the poster stored beside the video, and never the video', async () => {
    await render(card(CLIP));
    await settle();
    expect(requests).toEqual([{ urls: [POSTER], width: 600 }]);
    expect(mockLoads).toEqual([address(600, 'one', 1, POSTER)]);
    expect(shown()).toEqual(mockLoads);
  });

  it('keeps the placeholder after one signature and one load when there is no poster', async () => {
    await render(card(CLIP));
    await settle();
    await act(async () => { mockFail.load?.(); });
    await settle();
    expect({ signatures: requests.length, loads: mockLoads.length, shown: shown() }).toEqual({ signatures: 1, loads: 1, shown: [] });
  });

  it('asks for nothing when a public video has no poster', async () => {
    await render(card('https://cdn.example.test/covers/clip.mp4?v=2'));
    await settle();
    expect({ requests, loads: mockLoads }).toEqual({ requests: [], loads: [] });
  });
});

const move = async () => { await act(async () => { invalidateDiscoveryCaches(); }); await settle(); };
const refresh = async () => { await act(async () => { notifyMediaCredentialsChanged(); }); await settle(); };

describe.each(cards)('%s, when the signer is away', (_name, _width, card) => {
  it.each(['no connection', 429, 503, 401] as const)('comes back with the next chance after: %s', async failure => {
    await render(card(REF));
    await settle();
    expect(shown()).toHaveLength(1);
    down = failure;
    await move();
    expect(shown()).toEqual([]);
    down = null;
    await move();
    expect(shown()).toHaveLength(1);
  });

  it('comes back with a credential refresh, also when it was never shown', async () => {
    down = 503;
    await render(card(REF));
    await settle();
    expect(shown()).toEqual([]);
    down = null;
    await refresh();
    expect(shown()).toHaveLength(1);
  });

  it('stays a placeholder when the signer refuses the picture itself', async () => {
    await render(card(REF));
    await settle();
    refused = () => true;
    await move();
    expect(shown()).toEqual([]);
    await move();
    await refresh();
    expect(shown()).toEqual([]);
  });

  it('does not come back after the account signed out', async () => {
    await render(card(REF));
    await settle();
    const before = mockLoads.length;
    down = 503;
    await move();
    await viewer(null);
    await settle();
    down = null;
    await move();
    await refresh();
    expect(shown()).toEqual([]);
    expect(mockLoads).toHaveLength(before);
  });

  it('comes back when the token of a signed-in viewer could not be refreshed for a moment', async () => {
    await render(card(REF));
    await settle();
    expect(shown()).toHaveLength(1);
    token = null;
    await act(async () => { await getCommunityPlaces('Cebu'); }); // the request is made for nobody, and so is the scope
    expect(currentDiscoveryScope().viewer).toBe(ANONYMOUS_VIEWER);
    await settle();
    await refresh();
    expect(shown()).toEqual([]);
    await viewer('one');
    await settle();
    expect(shown()).toEqual([expect.stringContaining('/signed/one/')]);
  });

  it('shows the next account only the address signed for it, after a sign-out', async () => {
    await render(card(REF));
    await settle();
    const before = mockLoads.length;
    await viewer(null);
    await settle();
    expect(shown()).toEqual([]);
    await viewer('two');
    await settle();
    expect(shown()).toEqual([expect.stringContaining('/signed/two/')]);
    expect(mockLoads.slice(before)).toEqual([expect.stringContaining('/signed/two/')]);
  });
});

it.each(cards)('%s is not signed or loaded again when the credentials of the account are refreshed', async (_name, width, card) => {
  await render(card(REF));
  await settle();
  await refresh();
  await refresh();
  expect(requests).toHaveLength(1);
  expect(mockLoads).toEqual([address(width)]);
  expect(shown()).toEqual([address(width)]);
  await viewer(null);
  expect(shown()).toEqual([]);
});

it.each([0, 1, 2])('gives the fallback for a public picture that does not load after %d credential refreshes, until the next one', async refreshes => {
  const gone = jest.fn();
  await render(<CachedImage source={{ uri: PUBLIC }} onError={gone} />);
  await settle();
  for (let i = 0; i < refreshes; i++) await refresh();
  expect(mockLoads).toEqual([PUBLIC]);
  await act(async () => { mockFail.load?.(); });
  await settle();
  expect(shown()).toEqual([]);
  expect(screen.getByText('Image unavailable')).toBeTruthy();
  expect(gone).toHaveBeenCalledTimes(1);
  await refresh();
  expect(shown()).toEqual([PUBLIC]);
  expect(mockLoads).toEqual([PUBLIC, PUBLIC]);
});

it.each(cards.filter(([name]) => !name.startsWith('the video cover')))('%s stays gone when its address does not load', async (_name, _width, card) => {
  await render(card(REF));
  await settle();
  for (let i = 0; i < 2; i++) { await act(async () => { mockFail.load?.(); }); await settle(); }
  const loads = mockLoads.length;
  await move();
  await refresh();
  expect(shown()).toEqual([]);
  expect(mockLoads).toHaveLength(loads);
});

it.each(cards.filter(([name]) => !name.startsWith('the video cover')))('%s shows another picture after one that is gone', async (_name, width, card) => {
  refused = () => true;
  const view = await render(card(REF));
  await settle();
  expect(shown()).toEqual([]);
  refused = () => false;
  await view.rerender(card(POSTER));
  await settle();
  expect(shown()).toEqual([expect.stringContaining(`${POSTER}?w=${width}`)]);
});
