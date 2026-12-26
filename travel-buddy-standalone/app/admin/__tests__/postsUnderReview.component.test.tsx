/** The moderators' list of posts that nobody but their author sees until somebody decides: the real page and service against a stand-in for the server. */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import AdminMedia from '../media/index.tsx';

type Held = { id: string; content: string; heldBy: 'server' | 'moderator'; reason: string | null };
let mockHeld: Held[] = [];
const mockDecided: unknown[] = [];

// NOTE: intentionally exhaustive; the real router leaks its global state between test files.
jest.mock('expo-router', () => ({ useFocusEffect: jest.fn(), router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() } }));
// NOTE: intentionally exhaustive; insets are not under test.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentionally exhaustive; who may open an admin page has its own suites.
jest.mock('../../../src/hooks/useRequireAdmin', () => ({ useRequireAdmin: jest.fn() }));
// NOTE: intentionally exhaustive; the image layer is not under test.
jest.mock('../../../src/components/CachedImage', () => ({ CachedImage: () => null }));
jest.mock('../../../src/services/adminApi', () => ({
  ...jest.requireActual('../../../src/services/adminApi'),
  adminGet: async (path: string) => path.startsWith('/api/admin/media/posts-in-review')
    ? { ok: true, data: { items: mockHeld.map((post) => ({ created_at: '2026-01-02T03:04:05Z', primaryMedia: null, ...post })), pagination: {} } } : { ok: true, data: { items: [], pagination: {} } },
  adminPost: async (path: string, body: unknown) => {
    mockDecided.push([path, body]);
    mockHeld = mockHeld.filter((post) => !path.includes(`/${post.id}/`));
    return { ok: true, data: { ok: true } };
  },
}));

it('shows the words of each post and why it is held; a decision is about that post, and takes it off the list', async () => {
  mockHeld = [
    { id: 'p1', content: 'paper lantern tide', heldBy: 'moderator', reason: 'Asks for money' },
    { id: 'p2', content: '', heldBy: 'server', reason: null },
  ];
  await render(<AdminMedia />);
  await fireEvent.press(screen.getByText('Under review'));
  expect(await screen.findByText('paper lantern tide')).toBeTruthy();
  expect(screen.getByText('Asks for money')).toBeTruthy();
  expect(screen.getByText('No words, only photos or videos')).toBeTruthy();
  expect(screen.getByText('Held by the server: many posts at one place within a day')).toBeTruthy();

  await fireEvent.press(screen.getByText('paper lantern tide'));
  await act(async () => { await fireEvent.press(screen.getByText('Approve')); });
  expect(mockDecided).toEqual([['/api/admin/media/p1/moderate', { action: 'approve', target: 'post' }]]);
  expect(await screen.findByText('No words, only photos or videos')).toBeTruthy();
  expect(screen.queryByText('paper lantern tide')).toBeNull();
});
