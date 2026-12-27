/**
 * Shared pieces that name a person, for somebody who does not show a real name
 * (name null, handle sent): "@handle" once, never a bare "lab_ana" and never the
 * handle a second time underneath.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

// NOTE: intentionally exhaustive — useFocusEffect runs the load once on mount; router is a stub.
jest.mock('expo-router', () => {
  const R = jest.requireActual('react');
  return { useFocusEffect: (cb: () => void) => { R.useEffect(cb, []); }, usePathname: () => '/', router: { push: jest.fn(), back: jest.fn() } };
});
const mockPerson: { name: string | null } = { name: null };
// NOTE: intentionally exhaustive — the people search is the only follow read here.
jest.mock('../../services/follows.ts', () => ({
  searchUsers: async () => ({ ok: true, data: [{ id: 'u-1', username: 'lab_ana', displayName: mockPerson.name, avatarUrl: null }] }),
}));
// NOTE: intentionally exhaustive — no chats, nothing is sent.
jest.mock('../../services/messaging.ts', () => ({
  getMyThreads: async () => ({ ok: true, data: { threads: [] } }), sendMessage: jest.fn(), openDirectThread: jest.fn(),
}));
// NOTE: intentionally exhaustive — one person with a story.
jest.mock('../../services/stories.ts', () => ({
  getStoriesFeed: async () => ({ ok: true, users: [{ userId: 'u-1', handle: 'lab_ana', name: mockPerson.name, avatarUrl: null, hasUnseenStories: true, stories: [] }] }),
}));
// NOTE: only the preview read is replaced; it does an authed fetch.
jest.mock('../../services/posts.ts', () => ({ getPostById: async () => ({ ok: false }), capturePostShare: () => ({ check: async () => true, isCurrent: () => true }) }));
jest.mock('../../services/reviews.ts', () => ({
  ...jest.requireActual('../../services/reviews.ts'),
  getMyReview: async () => ({ exists: false }),
  getPlaceReviews: async () => ({
    total: 1, avgRating: 5, page: 1,
    reviews: [{ id: 'r-1', rating: 5, body: 'Fine', tags: [], anonymous: false, createdAt: '2026-09-01T00:00:00Z', state: 'published', reviewer: { id: 'u-1', handle: 'lab_ana', displayName: mockPerson.name, avatarUrl: null, identityBadge: null } }],
  }),
}));
// NOTE: intentionally exhaustive — nobody is blocked.
jest.mock('../../context/BlockedIdsContext.tsx', () => ({ useBlockedIds: () => ({ blockedIds: new Set(), blockerIds: new Set(), isLoading: false, isBlocked: () => false }) }));
// NOTE: only the session read is replaced.
jest.mock('../../context/SessionContext.tsx', () => ({ ...jest.requireActual('../../context/SessionContext.tsx'), useSession: () => ({ isAuthed: true, userId: 'u-me' }) }));
// NOTE: intentionally exhaustive — the relationship is read from the API; none is known.
jest.mock('../../hooks/useUserInteractionContext.ts', () => ({ useUserInteractionContext: () => ({ context: null, refresh: jest.fn() }) }));
// NOTE: intentional stub — the menu is not under test.
jest.mock('../interaction/UserOverflowMenu.tsx', () => ({ UserOverflowMenu: () => null }));
// NOTE: keyboard handling is native; the content is what counts here.
jest.mock('../ui/KeyboardSafeView.tsx', () => {
  const R = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return { KeyboardSafeScrollView: ({ children }: { children: React.ReactNode }) => R.createElement(View, null, children) };
});
// NOTE: intentionally exhaustive — native insets.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

import { AvailabilityGrid } from '../AvailabilityGrid.tsx';
import { DiscoveryShareSheet } from '../DiscoveryShareSheet.tsx';
import { ReviewsSection } from '../ReviewsSection.tsx';
import { ShareSheet } from '../ShareSheet.tsx';
import { StoriesStrip } from '../StoriesStrip.tsx';
import { UserMiniProfileCard } from '../interaction/UserMiniProfileCard.tsx';

const DAY = '2027-01-04';
const availability = () => (
  <AvailabilityGrid
    members={[{ userId: 'u-1', handle: 'lab_ana', name: mockPerson.name, avatarUrl: null, weeklyDays: {}, openToMeet: false, quickStatus: null, openDays: { [DAY]: ['morning'] } } as never]}
    days={[DAY]} currentUserId="u-me" mode="trip"
  />
);
const search = async () => {
  await act(async () => { fireEvent.changeText(screen.getByPlaceholderText('Search chats or find someone…'), 'ana'); });
  await act(async () => { await new Promise(r => setTimeout(r, 450)); });
};

const PARTS: Array<[string, () => Promise<void>, boolean]> = [
  ['the stories row', async () => { await render(<StoriesStrip onTapUser={jest.fn()} onTapSelf={jest.fn()} />); }, false],
  ['a review', async () => { await render(<ReviewsSection entityType="place" entityId="p-1" entityName="Spot" canReview={false} />); }, false],
  ['the availability grid', async () => { await render(availability()); }, false],
  ['the small profile card', async () => { await render(<UserMiniProfileCard userId="u-1" handle="lab_ana" displayName={mockPerson.name} />); }, true],
  ['sharing a post: people', async () => {
    await render(<ShareSheet visible postId="post" onClose={jest.fn()} />);
    await act(async () => { fireEvent.press(screen.getByText('Send in a chat')); });
    await search();
  }, true],
  ['sharing a discovery: people', async () => {
    await render(<DiscoveryShareSheet visible item={{ sourceId: 's', sourceType: 'place', title: 'Bar', category: 'Bar', city: 'Lisbon' }} onClose={jest.fn()} />);
    await search();
  }, true],
];

it.each(PARTS)('%s: a person without a shown name is the @handle, once', async (_n, open) => {
  mockPerson.name = null;
  await open();
  expect(await screen.findAllByText('@lab_ana')).toHaveLength(1);
  expect(screen.queryByText('lab_ana')).toBeNull();
  expect(screen.queryByText('@')).toBeNull(); // the letter of an empty avatar
});

it.each(PARTS)('%s: a shown name stays', async (_n, open, besideIt) => {
  mockPerson.name = 'Ana Reyes';
  await open();
  expect(await screen.findByText('Ana Reyes')).toBeTruthy();
  expect(screen.queryAllByText('@lab_ana')).toHaveLength(besideIt ? 1 : 0);
});
