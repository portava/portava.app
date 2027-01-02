/** The real Stories route, player and detail client. Only native media, feed and transport are fixtures. */
import React from 'react';
import { AppState } from 'react-native';
import { render, screen, fireEvent, act } from '@testing-library/react-native';
import { setDiscoveryViewerFromSession } from '../../src/services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession, observedOwnerAccessToken } from '../../src/services/__tests__/observedOwnerSessionFixture.ts';
import StoriesRoute from '../stories.tsx';

jest.mock('../../src/lib/supabase.ts', () => require('../../src/services/__tests__/observedAuthStub.ts'));
jest.mock('../../src/services/apiToken.ts', () => ({
  ...jest.requireActual('../../src/services/apiToken.ts'), freshToken: async () => mockToken,
}));
// NOTE: intentionally exhaustive — the route is mounted without a native navigator.
jest.mock('expo-router', () => ({ router: { back: jest.fn() } }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — use the observed test session.
jest.mock('../../src/context/SessionContext.tsx', () => ({ useSession: () => ({ userId: 'viewer' }) }));
// NOTE: intentionally exhaustive — no composer or account links needed during playback.
jest.mock('../../src/components/StoryComposer.tsx', () => ({ StoryComposer: () => null }));
// NOTE: intentionally exhaustive — no native identity navigation.
jest.mock('../../src/components/interaction/UserIdentityLink.tsx', () => ({ UserIdentityLink: ({ children }: { children: React.ReactNode }) => children }));
// NOTE: intentionally exhaustive — no device signing.
jest.mock('../../src/features/capture-stamps/RecordingStamp.tsx', () => ({ RecordingStampBadge: () => null }));
// NOTE: intentionally exhaustive — the test controls actual media readiness.
jest.mock('../../src/components/ui/DisplayMediaImage.tsx', () => ({
  AvatarImage: () => null, DisplayMediaImage: (props: unknown) => { mockImage(props); return null; },
}));
// NOTE: intentionally exhaustive — native video status is driven by the test.
jest.mock('../../src/components/ui/SharedVideoPlayer.tsx', () => ({
  SharedVideoPlayer: (props: unknown) => { mockVideo(props); return null; },
}));
jest.mock('../../src/services/stories.ts', () => ({
  ...jest.requireActual('../../src/services/stories.ts'),
  getMyStories: async () => ({ ok: true, user: mockUser('viewer', [{ ...mockPhoto, owner_id: 'viewer' }]) }),
  getStoriesFeed: async () => ({ ok: true, users: [mockUser('bea', mockStories)] }),
}));
jest.mock('../../src/services/storyReply.ts', () => ({
  ...jest.requireActual('../../src/services/storyReply.ts'), sendStoryReply: jest.fn(),
}));

const mockImage = jest.fn();
const mockVideo = jest.fn();
const mockToken = observedOwnerAccessToken('viewer', 'fixture-session');
const request = jest.fn();
const mockPhoto = {
  id: '53000000-0000-4000-8000-000000000001', owner_id: 'bea',
  media_url: 'post-media/bea/photo.jpg', media_type: 'image/jpeg', state: 'active',
  expires_at: '2999-01-01T00:00:00Z', created_at: '2026-10-11T00:00:00Z', viewedByMe: false,
};
const video = { ...mockPhoto, id: '53000000-0000-4000-8000-000000000002', media_type: 'video/mp4', media_url: 'post-media/bea/v.mp4' };
let mockStories = [mockPhoto];
function mockUser(userId: string, stories: typeof mockStories) {
  return { userId, name: userId, stories, hasUnviewed: stories.some(s => !s.viewedByMe) };
}
const originalOrigin = process.env.EXPO_PUBLIC_API_BASE_URL;
const originalFetch = global.fetch;
const originalAppState = AppState.currentState;
const answer = (story = mockPhoto) => ({ ok: true, status: 200, json: async () => ({ ...story, viewedByMe: true }) });
const press = (id: string) => fireEvent.press(screen.getByTestId(id));
const shown = () => fireEvent(screen.getByTestId('story-viewer-modal'), 'show');
const load = () => mockImage.mock.calls.at(-1)![0].onLoad as () => void;
const progress = (ms: number) => act(async () => { mockVideo.mock.calls.at(-1)![0].onPositionChange?.(ms); });
const foreground = (state: 'active' | 'background') => act(async () => {
  AppState.currentState = state;
  for (const [kind, listener] of (AppState.addEventListener as jest.Mock).mock.calls) if (kind === 'change') listener(state);
});
async function open() {
  await press('stories-user-bea');
  await shown();
  await act(async () => { load()?.(); });
}
beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  AppState.currentState = 'active';
  (AppState.addEventListener as jest.Mock).mockClear();
  setDiscoveryViewerFromSession('viewer');
  seedObservedOwnerSession('viewer', 'fixture-session');
  mockStories = [mockPhoto];
  mockImage.mockReset(); mockVideo.mockReset();
  global.fetch = request.mockReset().mockResolvedValue(answer());
});
afterEach(() => {
  disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null);
  AppState.currentState = originalAppState;
  global.fetch = originalFetch;
  if (originalOrigin === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = originalOrigin;
});

it('discloses the viewer list before opening, waits for both image and modal, then reconciles once', async () => {
  await render(<StoriesRoute />);
  expect(await screen.findByTestId('stories-user-bea')).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
  expect(screen.getByText(/author can see/)).toBeTruthy();
  await press('stories-user-bea');
  await act(async () => { load()?.(); });
  expect(request).not.toHaveBeenCalled();
  await shown();
  await act(async () => { load()?.(); });
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith('https://api.test/api/stories/' + mockPhoto.id,
    expect.objectContaining({ method: 'GET', cache: 'no-store', headers: { Authorization: 'Bearer ' + mockToken } }));
  await press('story-close');
  expect(screen.getByTestId('stories-user-bea').props.accessibilityLabel).toMatch(/all seen/i);
  await open();
  expect(request).toHaveBeenCalledTimes(1);
});

it('ignores a late photo load after Next, zero video progress and playback in the background', async () => {
  mockStories = [mockPhoto, video];
  request.mockResolvedValue(answer(video));
  await render(<StoriesRoute />);
  await press('stories-user-bea');
  await shown();
  const late = load();
  await press('story-next');
  await act(async () => { late?.(); });
  await progress(0);
  expect(request).not.toHaveBeenCalled();
  await foreground('background');
  await progress(20);
  expect(request).not.toHaveBeenCalled();
  await foreground('active');
  await progress(200);
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][0]).toBe('https://api.test/api/stories/' + video.id);
  await press('story-close');
  expect(screen.getByTestId('stories-user-bea').props.accessibilityLabel).toMatch(/unseen/i);
});

it('does not record own, already viewed, or closed and unloaded photos', async () => {
  mockStories = [{ ...mockPhoto, viewedByMe: true }, video];
  await render(<StoriesRoute />);
  await press('stories-mine');
  await shown();
  await act(async () => { load()?.(); });
  await press('story-close');
  await open();
  await press('story-next');
  const retired = mockVideo.mock.calls.at(-1)![0];
  await press('story-close');
  await act(async () => { retired.onPositionChange?.(100); });
  expect(request).not.toHaveBeenCalled();
});

it.each([
  ['no receipt', { ...mockPhoto, viewedByMe: false }],
  ['wrong item', { ...video, viewedByMe: true }],
  ['wrong author', { ...mockPhoto, owner_id: 'other', viewedByMe: true }],
  ['expired', { ...mockPhoto, expires_at: '2000-01-01', viewedByMe: true }],
  ['inactive', { ...mockPhoto, state: 'deleted', viewedByMe: true }],
] as const)('leaves the ring unseen with %s and retries only on a new presentation', async (_, body) => {
  request.mockResolvedValueOnce({ ok: true, status: 200, json: async () => body });
  await render(<StoriesRoute />);
  await open();
  await act(async () => { load()?.(); });
  expect(request).toHaveBeenCalledTimes(1);
  await press('story-close');
  expect(screen.getByTestId('stories-user-bea').props.accessibilityLabel).toMatch(/unseen/i);
  await open();
  expect(request).toHaveBeenCalledTimes(2);
  await press('story-close');
  expect(screen.getByTestId('stories-user-bea').props.accessibilityLabel).toMatch(/all seen/i);
});

it.each([404, 403])('removes an unavailable story after a %i without retaining the playback or audience row', async status => {
  request.mockResolvedValue({ ok: false, status });
  await render(<StoriesRoute />);
  await open();
  expect(request).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId('story-viewer')).toBeNull();
  expect(screen.queryByTestId('stories-user-bea')).toBeNull();
});

it('a retired account cannot send a stale native view to a new account', async () => {
  await render(<StoriesRoute />);
  await press('stories-user-bea');
  await shown();
  const late = load();
  await act(async () => { setDiscoveryViewerFromSession('different'); });
  await act(async () => { late?.(); });
  expect(request).not.toHaveBeenCalled();
});

it('does not retry a lost acknowledgement just because the app returned to the foreground', async () => {
  request.mockRejectedValueOnce(new Error('lost response'));
  await render(<StoriesRoute />);
  await open();
  await foreground('background');
  await foreground('active');
  expect(request).toHaveBeenCalledTimes(1);
  await press('story-close');
  expect(screen.getByTestId('stories-user-bea').props.accessibilityLabel).toMatch(/unseen/i);
  await open();
  expect(request).toHaveBeenCalledTimes(2);
});

it('does not count photo loading while covered until the app is active', async () => {
  await render(<StoriesRoute />);
  await press('stories-user-bea');
  await shown();
  await foreground('background');
  await act(async () => { load()(); });
  expect(request).not.toHaveBeenCalled();
  await foreground('active');
  expect(request).toHaveBeenCalledTimes(1);
});
