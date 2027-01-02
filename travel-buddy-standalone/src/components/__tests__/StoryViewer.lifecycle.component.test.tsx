/**
 * StoryViewer — playback lifecycle under a deterministic clock.
 *
 * Jest modern fake timers drive both setTimeout and Date.now, so every
 * deadline below is exact. The real StoryViewer is mounted; the shared video
 * player and the stamp badge are stubs that record their props, so a stale
 * onEnd or an inspect change can be fired on purpose. Nothing here proves
 * native playback: see the device script in the Story controls section of docs/qualification/claude-integration-review.md.
 *
 *   - An image story advances at exactly 5 s; pause keeps the remaining time.
 *   - Holds: reply focus, the viewer list, an explicit pause, background, the
 *     stamp inspector, a long press. Each releases only itself.
 *   - Rapid navigation, replacement of the current item, a stale timer, a
 *     stale or doubled video end, end of stream and unmount: no double
 *     advance, no late action, no duplicate view impression.
 *   - Late results (reaction, highlight save, viewer list) never speak for a
 *     story that is no longer on screen; receipts still appear for the right one.
 *   - An expired story, or another person's index, is never displayed.
 *
 * Run with: node_modules/.bin/jest --runInBand --watchman=false --runTestsByPath src/components/__tests__/StoryViewer.lifecycle.component.test.tsx
 */
import React from 'react';
import { AppState } from 'react-native';
import { render, screen, fireEvent, act } from '@testing-library/react-native';

let mockUserId = 'viewer';
// NOTE: intentionally exhaustive — the real SessionContext starts auth work.
jest.mock('../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: mockUserId }) }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — the identity link navigates through expo-router.
jest.mock('../interaction/UserIdentityLink.tsx', () => ({ UserIdentityLink: ({ children }: { children: React.ReactNode }) => children }));
// NOTE: intentionally exhaustive — media hydration signs URLs through the API.
jest.mock('../ui/DisplayMediaImage.tsx', () => ({
  AvatarImage: () => null,
  DisplayMediaImage: ({ onLoad, alt }: { onLoad: () => void; alt?: string }) => {
    require('react').useEffect(() => { onLoad(); }, [onLoad]);
    return require('react').createElement(require('react-native').View, {
      accessible: !!alt, accessibilityRole: 'image', accessibilityLabel: alt,
    });
  },
}));
const mockVideo = jest.fn();
// NOTE: intentionally exhaustive — the shared player decodes native media; the stub records its props.
jest.mock('../ui/SharedVideoPlayer.tsx', () => ({ SharedVideoPlayer: (p: unknown) => { mockVideo(p); return null; } }));
const mockBadge = jest.fn();
// NOTE: intentionally exhaustive — the stamp badge verifies a capture through the API.
jest.mock('../../features/capture-stamps/RecordingStamp.tsx', () => ({ RecordingStampBadge: (p: unknown) => { mockBadge(p); return null; } }));

const mockReact = jest.fn();
const mockSave = jest.fn();
const mockViewers = jest.fn();
const mockReply = jest.fn();
jest.mock('../../services/stories.ts', () => ({
  ...jest.requireActual('../../services/stories.ts'),
  reactToStory: (...a: unknown[]) => mockReact(...a),
  saveToHighlight: (...a: unknown[]) => mockSave(...a),
  getViewers: (...a: unknown[]) => mockViewers(...a),
}));
jest.mock('../../services/storyReply.ts', () => ({
  ...jest.requireActual('../../services/storyReply.ts'),
  sendStoryReply: (...a: unknown[]) => mockReply(...a),
}));

import { StoryViewer } from '../StoryViewer.tsx';

const OWNER = 'owner';
const T0 = Date.parse('2026-12-16T12:00:00Z');
const story = (id: string, over: Record<string, unknown> = {}) => ({
  id, owner_id: OWNER, media_url: `https://x/${id}.jpg`, media_type: 'image/jpeg', caption: `caption ${id}`, visibility: 'public',
  close_friends_only: false, trip_id: null, expires_at: '2999-01-01T00:00:00Z', state: 'active', hide_viewer_list: false,
  created_at: '2026-09-29T00:00:00Z', ...over,
});
const video = (id: string) => story(id, { media_type: 'video/mp4', media_url: `https://x/${id}.mp4` });
const feedUser = (stories = [story('s1'), story('s2'), story('s3')], userId = OWNER) =>
  ({ userId, handle: userId, name: userId, avatarUrl: null, stories: stories.map((s) => ({ ...s, owner_id: userId })), hasUnviewed: true });

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

const btn = (name: string) => screen.getByRole('button', { name });
const press = async (name: string) => { await fireEvent.press(btn(name)); };
// RNTL resolves fireEvent with the handler's own promise: a press whose request
// is deliberately left pending is started inside act and not awaited further.
const start = async (el: Parameters<typeof fireEvent.press>[0]) => { await act(async () => { void fireEvent.press(el); }); };
const shown = (id: string) => expect(screen.getByText(`caption ${id}`)).toBeTruthy();
const tick = async (ms: number) => { await act(async () => { jest.advanceTimersByTime(ms); }); };
const lastVideo = () => mockVideo.mock.calls.at(-1)?.[0] as { uri: string; autoplay: boolean; onEnd: () => void };
const appState = (next: string) => {
  const calls = (AppState.addEventListener as jest.Mock).mock.calls.filter((c) => c[0] === 'change');
  const handler = calls.at(-1)?.[1] as ((s: string) => void) | undefined;
  if (!handler) throw new Error('StoryViewer did not subscribe to AppState');
  return act(async () => { handler(next); });
};

beforeEach(() => {
  jest.useFakeTimers({ now: T0 });
  mockUserId = 'viewer';
  for (const m of [mockReact, mockSave, mockViewers, mockReply, mockVideo, mockBadge]) m.mockReset();
  (AppState.addEventListener as jest.Mock).mockClear();
});
afterEach(() => { jest.useRealTimers(); });

it('an image story advances at exactly 5 s, and each story is impressed once', async () => {
  const onStoryViewed = jest.fn();
  await render(<StoryViewer visible feedUser={feedUser() as never} onClose={() => {}} onStoryViewed={onStoryViewed} />);
  await fireEvent(screen.getByTestId('story-viewer-modal'), 'show');
  expect(onStoryViewed.mock.calls.map((c) => c[0])).toEqual(['s1']);
  await tick(4_999);
  shown('s1');
  await tick(1);
  shown('s2');
  expect(onStoryViewed.mock.calls.map((c) => c[0])).toEqual(['s1', 's2']);
});

it('reply focus holds playback; blur resumes with the time that was left', async () => {
  await render(<StoryViewer visible feedUser={feedUser() as never} onClose={() => {}} />);
  await tick(1_000);
  await fireEvent(screen.getByTestId('story-reply-input'), 'focus');
  await tick(20_000);
  shown('s1');
  await fireEvent(screen.getByTestId('story-reply-input'), 'blur');
  await tick(3_999);
  shown('s1');
  await tick(1);
  shown('s2');
});

it('a delivered reply keeps its receipt and does not cancel an explicit pause', async () => {
  mockReply.mockResolvedValue({ ok: true, threadId: 't1' });
  await render(<StoryViewer visible feedUser={feedUser() as never} onClose={() => {}} />);
  await press('Pause story');
  await fireEvent(screen.getByTestId('story-reply-input'), 'focus');
  await fireEvent.changeText(screen.getByTestId('story-reply-input'), 'Looks amazing');
  await press('Send reply');
  expect(mockReply).toHaveBeenCalledWith({ storyId: 's1', ownerId: OWNER, text: 'Looks amazing' });
  expect(await screen.findByText('Reply sent to their chat')).toBeTruthy();
  await fireEvent(screen.getByTestId('story-reply-input'), 'blur');
  expect(btn('Resume story')).toBeTruthy();
  await tick(30_000);
  shown('s1');
});

it('the viewer list holds playback while open and resumes when it closes', async () => {
  mockUserId = OWNER;
  mockViewers.mockResolvedValue({ ok: true, viewers: [], hidden: false });
  await render(<StoryViewer visible feedUser={feedUser() as never} onClose={() => {}} />);
  await tick(1_000);
  await fireEvent.press(screen.getByRole('button', { name: 'Viewers' }));
  expect(await screen.findByText('No viewers yet')).toBeTruthy();
  await tick(20_000);
  expect(screen.getByLabelText('Story 1 of 3', { includeHiddenElements: true })).toBeTruthy();
  await press('Close viewer list');
  await tick(3_999);
  shown('s1');
  await tick(1);
  shown('s2');
});

it('background holds; foreground resumes only what the app paused, never an explicit pause', async () => {
  await render(<StoryViewer visible feedUser={feedUser() as never} onClose={() => {}} />);
  await tick(1_000);
  await appState('background');
  await tick(60_000);
  shown('s1');
  await appState('active');
  await tick(3_999);
  shown('s1');
  await tick(1);
  shown('s2');
  await press('Pause story');
  await appState('inactive');
  await appState('active');
  expect(btn('Resume story')).toBeTruthy();
  await tick(60_000);
  shown('s2');
});

it('the stamp inspector holds a video story and its close does not cancel an explicit pause', async () => {
  await render(<StoryViewer visible feedUser={feedUser([video('v1'), story('s2')]) as never} onClose={() => {}} />);
  expect(lastVideo().autoplay).toBe(true);
  const inspect = (mockBadge.mock.calls.at(-1)?.[0] as { onInspectChange: (open: boolean) => void }).onInspectChange;
  await act(async () => { inspect(true); });
  expect(lastVideo().autoplay).toBe(false);
  await press('Pause story');
  await act(async () => { inspect(false); });
  expect(lastVideo().autoplay).toBe(false);
  expect(btn('Resume story')).toBeTruthy();
  await press('Resume story');
  expect(lastVideo().autoplay).toBe(true);
});

it('rapid navigation moves once per press and impresses each story once', async () => {
  const onStoryViewed = jest.fn();
  const onClose = jest.fn();
  await render(<StoryViewer visible feedUser={feedUser() as never} onClose={onClose} onStoryViewed={onStoryViewed} />);
  await fireEvent(screen.getByTestId('story-viewer-modal'), 'show');
  await press('Next story');
  await press('Next story');
  shown('s3');
  await press('Previous story');
  await press('Previous story');
  await press('Next story');
  shown('s2');
  expect(onStoryViewed.mock.calls.map((c) => c[0])).toEqual(['s1', 's2', 's3']);
  expect(onClose).not.toHaveBeenCalled();
});

it('replacing the current item restarts it and ignores the old item’s deadline', async () => {
  const onStoryViewed = jest.fn();
  const onClose = jest.fn();
  const first = feedUser();
  await render(<StoryViewer visible feedUser={first as never} onClose={onClose} onStoryViewed={onStoryViewed} />);
  await fireEvent(screen.getByTestId('story-viewer-modal'), 'show');
  await tick(3_000);
  const replaced = { ...first, stories: [story('s1b'), ...first.stories.slice(1)] };
  await screen.rerender(<StoryViewer visible feedUser={replaced as never} onClose={onClose} onStoryViewed={onStoryViewed} />);
  shown('s1b');
  await tick(2_000); // the old item's deadline
  shown('s1b');
  await tick(3_000);
  shown('s2');
  // A refresh that hands back the SAME items as new objects is not a replacement.
  await tick(1_000);
  const refreshed = { ...replaced, stories: replaced.stories.map((s) => ({ ...s })) };
  await screen.rerender(<StoryViewer visible feedUser={refreshed as never} onClose={onClose} onStoryViewed={onStoryViewed} />);
  await tick(3_999);
  shown('s2');
  await tick(1);
  shown('s3');
  expect(onStoryViewed.mock.calls.map((c) => c[0])).toEqual(['s1', 's1b', 's2', 's3']);
});

it('a stale video end from a story already left is ignored', async () => {
  await render(<StoryViewer visible feedUser={feedUser([video('v1'), story('s2'), story('s3')]) as never} onClose={() => {}} />);
  const staleEnd = lastVideo().onEnd;
  await press('Next story');
  shown('s2');
  await act(async () => { staleEnd(); });
  shown('s2');
});

it('two end signals for one video advance once', async () => {
  await render(<StoryViewer visible feedUser={feedUser([video('v1'), story('s2'), story('s3')]) as never} onClose={() => {}} />);
  const end = lastVideo().onEnd;
  await act(async () => { end(); end(); });
  shown('s2');
  await tick(4_999);
  shown('s2');
});

it('a video that ends while held advances when released, not before', async () => {
  await render(<StoryViewer visible feedUser={feedUser([video('v1'), story('s2')]) as never} onClose={() => {}} />);
  await press('Pause story');
  expect(lastVideo().autoplay).toBe(false);
  await act(async () => { lastVideo().onEnd(); });
  expect(lastVideo().uri).toBe('https://x/v1.mp4');
  await press('Resume story');
  shown('s2');
});

it('a video story is not timed by the image clock', async () => {
  await render(<StoryViewer visible feedUser={feedUser([video('v1'), story('s2')]) as never} onClose={() => {}} />);
  await tick(60_000);
  expect(lastVideo().uri).toBe('https://x/v1.mp4');
});

it('end of stream closes once; later timers and end signals do nothing', async () => {
  const onClose = jest.fn();
  await render(<StoryViewer visible feedUser={feedUser([story('s1'), video('v2')]) as never} onClose={onClose} />);
  await tick(5_000);
  const end = lastVideo().onEnd;
  await act(async () => { end(); end(); });
  expect(onClose).toHaveBeenCalledTimes(1);
  await tick(60_000);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('unmount stops the clock and removes the app-state subscription', async () => {
  const onClose = jest.fn();
  const onStoryViewed = jest.fn();
  await render(<StoryViewer visible feedUser={feedUser() as never} onClose={onClose} onStoryViewed={onStoryViewed} />);
  await fireEvent(screen.getByTestId('story-viewer-modal'), 'show');
  const sub = (AppState.addEventListener as jest.Mock).mock.results.at(-1)?.value as { remove: jest.Mock } | undefined;
  expect(sub).toBeDefined();
  await tick(1_000);
  await screen.unmount();
  expect(sub?.remove).toHaveBeenCalled();
  await tick(60_000);
  expect(onClose).not.toHaveBeenCalled();
  expect(onStoryViewed).toHaveBeenCalledTimes(1);
});

it('a reaction that lands after the person moved on is not announced on the next story', async () => {
  const late = deferred<{ ok: boolean }>();
  mockReact.mockReturnValueOnce(late.promise).mockResolvedValue({ ok: true });
  await render(<StoryViewer visible feedUser={feedUser() as never} onClose={() => {}} />);
  await start(screen.getByTestId('story-react-🔥'));
  expect(mockReact).toHaveBeenCalledWith('s1', '🔥');
  await press('Next story');
  await act(async () => { late.resolve({ ok: true }); });
  shown('s2');
  expect(screen.queryByText('Reaction sent')).toBeNull();
  await fireEvent.press(screen.getByTestId('story-react-❤️'));
  expect(mockReact).toHaveBeenLastCalledWith('s2', '❤️');
  expect(await screen.findByText('Reaction sent')).toBeTruthy();
});

it('a highlight save that lands after moving on marks its own story only', async () => {
  mockUserId = OWNER;
  const late = deferred<{ ok: true; highlightId: string }>();
  mockSave.mockReturnValueOnce(late.promise);
  await render(<StoryViewer visible feedUser={feedUser() as never} onClose={() => {}} />);
  await start(screen.getByTestId('story-save-highlight'));
  expect(mockSave).toHaveBeenCalledWith('s1');
  await press('Next story');
  expect(screen.getByTestId('story-save-highlight')).toBeEnabled();
  await act(async () => { late.resolve({ ok: true, highlightId: 'h1' }); });
  expect(screen.queryByText('Saved to your highlights')).toBeNull();
  expect(screen.getByTestId('story-save-highlight')).toBeTruthy();
  await press('Previous story');
  expect(screen.getByText('In your highlights')).toBeTruthy();
});

it('a viewer list that lands after reopening for another story shows only that story’s answer', async () => {
  mockUserId = OWNER;
  const first = deferred<unknown>();
  const second = deferred<unknown>();
  mockViewers.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  await render(<StoryViewer visible feedUser={feedUser() as never} onClose={() => {}} />);
  await start(screen.getByRole('button', { name: 'Viewers' }));
  await press('Close viewer list');
  await press('Next story');
  await start(screen.getByRole('button', { name: 'Viewers' }));
  expect(mockViewers.mock.calls.map((c) => c[0])).toEqual(['s1', 's2']);
  await act(async () => {
    first.resolve({ ok: true, hidden: false, viewers: [{ userId: 'ann', handle: 'ann', name: 'Ann', verified: false, viewedAt: '2026-12-16T11:00:00Z' }] });
  });
  expect(screen.queryByText('Ann')).toBeNull();
  await act(async () => { second.resolve({ ok: true, hidden: true, viewers: [] }); });
  expect(screen.getByText('Viewer list is hidden')).toBeTruthy();
  expect(screen.queryByText('Ann')).toBeNull();
});

it('an expired story is never displayed, including one that expires while paused', async () => {
  const onClose = jest.fn();
  const iso = (ms: number) => new Date(T0 + ms).toISOString();
  const stories = [story('s1', { expires_at: iso(30_000) }), story('s2', { expires_at: iso(2_000) }), story('s3')];
  await render(<StoryViewer visible feedUser={feedUser(stories) as never} onClose={onClose} />);
  await press('Pause story');
  await tick(5_000);
  // s2 expired at +2 s: it was dropped, not shown later.
  expect(screen.getByLabelText('Story 1 of 2')).toBeTruthy();
  await tick(25_000);
  // s1 expired at +30 s while paused: the viewer moves to what is still live.
  expect(screen.queryByText('caption s1')).toBeNull();
  shown('s3');
  expect(onClose).not.toHaveBeenCalled();
});

it('a person whose stories have all expired is not shown at all', async () => {
  const onClose = jest.fn();
  const gone = new Date(T0 - 1).toISOString();
  await render(<StoryViewer visible feedUser={feedUser([story('s1', { expires_at: gone })]) as never} onClose={onClose} />);
  expect(screen.queryByText('caption s1')).toBeNull();
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('switching to another person starts at their first story, never at the previous index', async () => {
  const onStoryViewed = jest.fn();
  await render(<StoryViewer visible feedUser={feedUser() as never} onClose={() => {}} onStoryViewed={onStoryViewed} />);
  await fireEvent(screen.getByTestId('story-viewer-modal'), 'show');
  await press('Next story');
  await press('Next story');
  shown('s3');
  const other = feedUser([story('b1'), story('b2'), story('b3')], 'bea');
  await screen.rerender(<StoryViewer visible feedUser={other as never} onClose={() => {}} onStoryViewed={onStoryViewed} />);
  await fireEvent(screen.getByTestId('story-viewer-modal'), 'show');
  shown('b1');
  expect(screen.getByLabelText('Story 1 of 3')).toBeTruthy();
  expect(onStoryViewed.mock.calls.map((c) => c[0])).toEqual(['s1', 's2', 's3', 'b1']);
});

it('the owner’s own story is not reported as a view', async () => {
  mockUserId = OWNER;
  const onStoryViewed = jest.fn();
  await render(<StoryViewer visible feedUser={feedUser() as never} onClose={() => {}} onStoryViewed={onStoryViewed} />);
  await fireEvent(screen.getByTestId('story-viewer-modal'), 'show');
  await tick(5_000);
  expect(onStoryViewed).not.toHaveBeenCalled();
});

it('retires a covered viewer list when its story expires and ignores the late response', async () => {
  mockUserId = OWNER;
  const first = deferred<unknown>();
  mockViewers.mockReturnValueOnce(first.promise);
  const stories = [story('s1', { expires_at: new Date(T0 + 1500).toISOString() }), story('s2')];
  await render(<StoryViewer visible feedUser={feedUser(stories) as never} onClose={jest.fn()} />);
  await start(btn('Viewers'));
  await tick(1500);
  await act(async () => { first.resolve({ ok:true, hidden:false, viewers:[
    {userId:'ann',handle:'ann',name:'Ann',verified:false,viewedAt:'2026-12-16T11:00:00Z'},
  ] }); });
  expect(screen.queryByText('Ann')).toBeNull();
  expect(screen.queryByTestId('story-viewers-sheet')).toBeNull();
  shown('s2');
});

it('keeps drafts with their own story, including when a previous send finishes', async () => {
  const late = deferred<unknown>();
  mockReply.mockReturnValueOnce(late.promise);
  await render(<StoryViewer visible feedUser={feedUser() as never} onClose={jest.fn()} />);
  const input = () => screen.getByTestId('story-reply-input');
  await fireEvent.changeText(input(), 'For the first story');
  await press('Next story');
  expect(input().props.value).toBe('');
  await press('Previous story');
  expect(input().props.value).toBe('For the first story');
  await start(btn('Send reply'));
  await press('Next story');
  await fireEvent(input(), 'focus');
  await fireEvent.changeText(input(), 'For the first story');
  await act(async () => { late.resolve({ ok:true, threadId:'t1' }); });
  expect(input().props.value).toBe('For the first story');
  await tick(6000);
  shown('s2');
  await press('Previous story');
  expect(input().props.value).toBe('');
});

it('discards an expired draft before the next story can accept a reply', async () => {
  const stories = [story('s1', { expires_at: new Date(T0 + 1000).toISOString() }), story('s2')];
  await render(<StoryViewer visible feedUser={feedUser(stories) as never} onClose={jest.fn()} />);
  await fireEvent.changeText(screen.getByTestId('story-reply-input'), 'Private draft');
  await tick(1000);
  shown('s2');
  expect(screen.getByTestId('story-reply-input').props.value).toBe('');
  expect(btn('Send reply')).toBeDisabled();
});

it('tracks concurrent highlight saves separately when returning to a pending item', async () => {
  mockUserId = OWNER;
  const first = deferred<unknown>(), second = deferred<unknown>();
  mockSave.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  await render(<StoryViewer visible feedUser={feedUser() as never} onClose={jest.fn()} />);
  const save = () => screen.getByTestId('story-save-highlight');
  await start(save());
  await press('Next story');
  await start(save());
  await press('Previous story');
  expect(save()).toBeDisabled();
  await act(async () => { second.resolve({ok:true,highlightId:'h2'}); });
  expect(save()).toBeDisabled();
  await act(async () => { first.resolve({ok:true,highlightId:'h1'}); });
  expect(screen.getByText('In your highlights')).toBeTruthy();
  expect(mockSave.mock.calls).toEqual([['s1'],['s2']]);
});

it('withholds a withdrawn, wrong-owner or unverified story before exposing media and callbacks', async () => {
  const seen = jest.fn();
  const user = feedUser([story('withdrawn',{state:'removed'}),story('unknown',{expires_at:'bad'}),
    story('other'),story('s4')]);
  user.stories[2].owner_id = 'different';
  await render(<StoryViewer visible feedUser={user as never} onClose={jest.fn()} onStoryViewed={seen} />);
  await fireEvent(screen.getByTestId('story-viewer-modal'), 'show');
  shown('s4');
  expect(seen.mock.calls).toEqual([['s4']]);
  expect(screen.getByLabelText('Story 1 of 1')).toBeTruthy();
});

it('ignores a previous inspector dismissal while the next video has its own inspection', async () => {
  await render(<StoryViewer visible feedUser={feedUser([video('v1'), video('v2')]) as never} onClose={jest.fn()} />);
  const inspector = () => mockBadge.mock.calls.at(-1)![0].onInspectChange as (open:boolean) => void;
  const first = inspector();
  await act(async () => { first(true); });
  await press('Next story');
  const second = inspector();
  await act(async () => { second(true); });
  await act(async () => { first(false); });
  expect(lastVideo().autoplay).toBe(false);
  await act(async () => { second(false); });
  expect(lastVideo().autoplay).toBe(true);
});

it('recognizes a created highlight with a failed link and does not offer to create another', async () => {
  mockUserId = OWNER;
  mockSave.mockResolvedValueOnce({ok:true,highlightId:'h1',linked:false});
  await render(<StoryViewer visible feedUser={feedUser() as never} onClose={jest.fn()} />);
  await fireEvent.press(screen.getByTestId('story-save-highlight'));
  expect(screen.getByText(/story link could not be saved/)).toBeTruthy();
  expect(screen.queryByTestId('story-save-highlight')).toBeNull();
});

it('gives each photo its own accessible description and leaves the video caption readable', async () => {
  const stories = [story('first', { caption: '  On the pier  ' }), story('blank', { caption: '   ' }), story('none', { caption: null }), video('clip')];
  await render(<StoryViewer visible feedUser={feedUser(stories) as never} onClose={() => {}} />);
  expect(screen.getByRole('image', { name: 'On the pier' })).toBeTruthy();
  expect(screen.getByText('On the pier').props.accessible).toBe(false);
  for (const _ of [1, 2]) {
    await press('Next story');
    expect(screen.getByRole('image', { name: 'Photo story' })).toBeTruthy();
    expect(screen.queryByRole('image', { name: 'On the pier' })).toBeNull();
  }
  await press('Next story');
  expect(screen.queryByRole('image', { name: 'Photo story' })).toBeNull();
  expect(screen.getByText('caption clip').props.accessible).not.toBe(false);
});
