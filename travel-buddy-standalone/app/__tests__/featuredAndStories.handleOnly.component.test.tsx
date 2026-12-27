/**
 * The authors of the featured posts and the people of the stories page.
 *
 * Somebody who shows no name is "@handle" once, and what is read out is what is
 * seen. The circle of a person without a picture holds their letters, not "?".
 */
import React from 'react';
import { render, screen } from '@testing-library/react-native';

// NOTE: intentionally exhaustive — the router needs a mounted navigation tree.
jest.mock('expo-router', () => ({
  router: { back: jest.fn(), push: jest.fn() },
  useFocusEffect: (effect: () => void | (() => void)) => { const React = require('react'); React.useEffect(effect, []); },
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — the real SessionContext starts auth work.
jest.mock('../../src/context/SessionContext.tsx', () => ({ useSession: () => ({ userId: 'me' }) }));
// NOTE: intentionally exhaustive — the player has its own tests.
jest.mock('../../src/components/StoryViewer.tsx', () => ({ StoryViewer: () => null }));
// NOTE: intentionally exhaustive — the composer reaches the camera.
jest.mock('../../src/components/StoryComposer.tsx', () => ({ StoryComposer: () => null }));
// NOTE: intentionally exhaustive — signs private pictures; nobody here has one. The real AvatarImage draws the circle.
jest.mock('../../src/services/mediaUrl.ts', () => ({ PRIVATE_BUCKETS: [], hydrateMediaUrls: async () => ({}), useHydratedMedia: () => ({ resolved: {}, sources: {}, loading: false }) }));
const mockHub = jest.fn();
// NOTE: intentionally exhaustive — the only call of the service that the page makes.
jest.mock('../../src/services/featured.ts', () => ({ getFeaturedHub: () => mockHub() }));
const mockFeed = jest.fn(), mockMine = jest.fn();
jest.mock('../../src/services/stories.ts', () => ({
  ...jest.requireActual('../../src/services/stories.ts'), getStoriesFeed: () => mockFeed(), getMyStories: () => mockMine(),
}));

import FeaturedHubScreen from '../featured.tsx';
import StoriesRoute from '../stories.tsx';

const STAND_IN = `deleted_${'0a'.repeat(16)}`;

describe('featured posts', () => {
  const hub = (author: { username: string; displayName: string }) => {
    const post = (id: string) => ({ id, postId: id, category: 'best_photo', categoryLabel: 'Best Photo', featuredAt: '2026-07-01T00:00:00Z', caption: null, thumbnailUrl: null, mediaType: 'image', author: { id: 'u', avatarUrl: null, ...author }, locationCity: 'Lisbon', locationCountry: null });
    mockHub.mockResolvedValue({ ok: true, data: { groups: [{ category: 'best_photo', categoryLabel: 'Best Photo', posts: [post('p1')] }], thisWeeksWinners: [post('w1')], total: 1, isFallback: false } });
  };
  it.each([
    ['the server repeats the handle of somebody who shows no name', { username: 'lab_ana', displayName: 'lab_ana' }, '@lab_ana'],
    ['a name is shown', { username: 'lab_ana', displayName: 'Ana Real' }, 'Ana Real'],
    ['a deleted account', { username: STAND_IN, displayName: STAND_IN }, 'Traveler'],
  ])('%s: the same words, seen and spoken, on both cards', async (_what, author, said) => {
    hub(author);
    await render(<FeaturedHubScreen />);
    const winner = await screen.findByRole('button', { name: `Featured post by ${said}` });
    const card = screen.getByRole('button', { name: `Post by ${said}` });
    expect(screen.getAllByText(said)).toHaveLength(2);
    expect([winner, card].map((button) => button.props.accessibilityValue.text)).toEqual(['Best Photo, Lisbon', 'Lisbon']);
  });
});

describe('the stories page', () => {
  const story = { id: 's', owner_id: 'x', media_url: 'u', media_type: 'image/jpeg', expires_at: '2999-01-01T00:00:00Z', state: 'active', created_at: '2026-09-29T00:00:00Z' };
  const person = (userId: string, handle: string, name: string | null) => ({ userId, handle, name, avatarUrl: null, hasUnviewed: true, stories: [story] });
  it('your circle and theirs hold the letters of the handle, not a question mark', async () => {
    mockMine.mockResolvedValue({ ok: true, user: { ...person('me', 'mira_o', null), stories: [] } });
    mockFeed.mockResolvedValue({ ok: true, users: [person('a', 'lab_ana', null), person('b', 'bea', 'Bea Real')] });
    await render(<StoriesRoute />);
    expect(await screen.findByText('@lab_ana')).toBeTruthy();
    for (const letters of ['MI', 'LA', 'BR']) expect(screen.getByText(letters)).toBeTruthy();
    expect(screen.queryByText('?')).toBeNull();
  });
});
