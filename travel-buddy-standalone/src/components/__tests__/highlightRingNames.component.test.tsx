/** A ring says whose highlights it opens, by the name that is shown beside it. (A person in a circle: app/__tests__/circle.blockFocus.) */
import React from 'react';
import { render, screen } from '@testing-library/react-native';
import { HiddenGemCard } from '../DiscoveryWall.tsx';
import { PulseFeedCard } from '../PulseFeedCard.tsx';

// NOTE: intentional stub — no account session or image network in this test.
jest.mock('../../lib/supabase.ts', () => ({ supabase: null, isSupabaseConfigured: false }));
// NOTE: intentional stub — render the fallback without issuing a media request.
jest.mock('../../services/mediaUrl.ts', () => ({ ...jest.requireActual('../../services/mediaUrl.ts'), useHydratedMedia: () => ({ resolved: {} }) }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
let mockActive = true;
jest.mock('../../hooks/useHighlightRingState.ts', () => ({
  ...jest.requireActual('../../hooks/useHighlightRingState.ts'), useHighlightRingState: () => ({ hasActive: mockActive, allViewed: false, highlights: [] }),
}));
// NOTE: intentionally exhaustive — the real provider needs navigation context.
jest.mock('../PlanPickerController.tsx', () => ({ usePlanPicker: () => ({ open: jest.fn(), isAdded: () => false }) }));

beforeEach(() => { mockActive = true; });

const gem = (displayName: string | null) => ({
  id: 'g', name: 'Falls', category: 'food', city: 'Cebu', blurb: '', source: 'traveler', status: 'provisional', verified: false, savedCount: 0,
  submittedBy: { id: 'u', avatarUrl: '', name: 'Rae Moss', displayName, handle: 'rae' },
}) as never;
const post = { id: 'p', type: 'post', city: 'Cebu', content: 'Hello', timeAgo: '2h', tags: [], author: { id: 'u', name: 'Rae Moss', username: 'rae', avatarUrl: null } } as never;

it('beside the byline of a hidden gem, and never with a name the byline withholds', async () => {
  const view = await render(<HiddenGemCard gem={gem('Rae Moss')} />);
  expect(screen.getByRole('button', { name: 'Open highlights for Rae Moss' })).toBeTruthy();
  await view.rerender(<HiddenGemCard gem={gem(null)} />);
  expect(screen.getByRole('button', { name: 'Open highlights for @rae' })).toBeTruthy();
});

it('on a post in the feed', async () => {
  await render(<PulseFeedCard item={post} />);
  expect(screen.getByRole('button', { name: 'Open highlights for Rae Moss' })).toBeTruthy();
});

it('without highlights it opens the profile, and says whose', async () => {
  mockActive = false;
  await render(<PulseFeedCard item={post} />);
  expect(screen.getByRole('button', { name: 'Open profile of Rae Moss' })).toBeTruthy();
});
