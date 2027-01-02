/**
 * StoryViewer — operable without a timed gesture.
 *
 * Mounted through the real StoryViewer (media players, identity link and the
 * recording-stamp badge are stubbed: they sign URLs or decode native media).
 * This is a mocked renderer: it proves names, roles, states, tree order and
 * handler wiring. It does NOT prove what VoiceOver or TalkBack announce, where
 * their focus lands, or that a native video pauses. See the Story controls section of docs/qualification/claude-integration-review.md for the
 * device script that covers those.
 *
 *   - Named Previous, Next, Pause/Resume and Close controls, with the position.
 *   - First and last item, escape, Android back, overlays and focus order.
 *   - Tap zones split the MEASURED width (no 390-point assumption), at several
 *     widths and in landscape; the image follows the live window size.
 *   - A long-press release never resumes a story the person paused, and never
 *     advances it. An ordinary hold resumes from where it stopped.
 *   - Losing the current story moves on; losing every story closes once.
 *
 * Run with: node_modules/.bin/jest --runInBand --watchman=false --runTestsByPath src/components/__tests__/StoryViewer.controls.component.test.tsx
 */
import React from 'react';
import { Alert, Dimensions, StyleSheet } from 'react-native';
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
const mockImage = jest.fn();
// NOTE: intentionally exhaustive — media hydration signs URLs through the API.
jest.mock('../ui/DisplayMediaImage.tsx', () => ({ AvatarImage: () => null, DisplayMediaImage: (p: unknown) => { mockImage(p); return null; } }));
const mockVideo = jest.fn();
// NOTE: intentionally exhaustive — the shared player decodes native media; the stub records its props.
jest.mock('../ui/SharedVideoPlayer.tsx', () => ({ SharedVideoPlayer: (p: unknown) => { mockVideo(p); return null; } }));
// NOTE: intentionally exhaustive — the stamp badge verifies a capture through the API.
jest.mock('../../features/capture-stamps/RecordingStamp.tsx', () => ({ RecordingStampBadge: () => null }));

const mockViewers = jest.fn();
jest.mock('../../services/stories.ts', () => ({
  ...jest.requireActual('../../services/stories.ts'),
  reactToStory: jest.fn(async () => ({ ok: true })),
  saveToHighlight: jest.fn(async () => ({ ok: true, highlightId: 'h1' })),
  getViewers: (...a: unknown[]) => mockViewers(...a),
}));
jest.mock('../../services/storyReply.ts', () => ({
  ...jest.requireActual('../../services/storyReply.ts'),
  sendStoryReply: jest.fn(async () => ({ ok: true, threadId: 't1' })),
}));

import { StoryViewer } from '../StoryViewer.tsx';

const OWNER = 'owner';
const story = (id: string, over: Record<string, unknown> = {}) => ({
  id, owner_id: OWNER, media_url: `https://x/${id}.jpg`, media_type: 'image/jpeg', caption: `caption ${id}`, visibility: 'public',
  close_friends_only: false, trip_id: null, expires_at: '2999-01-01T00:00:00Z', state: 'active', hide_viewer_list: false,
  created_at: '2026-09-29T00:00:00Z', ...over,
});
const feedUser = (stories = [story('s1'), story('s2'), story('s3')]) =>
  ({ userId: OWNER, handle: 'olive', name: 'Olive', avatarUrl: null, stories, hasUnviewed: true });

const btn = (name: string) => screen.getByRole('button', { name });
const press = async (name: string) => { await fireEvent.press(btn(name)); };
const shown = (id: string) => expect(screen.getByText(`caption ${id}`)).toBeTruthy();
const media = () => screen.getByTestId('story-media', { includeHiddenElements: true });
const tap = async (x: number) => {
  await fireEvent(media(), 'pressIn', { nativeEvent: { pageX: x, locationX: x } });
  await fireEvent.press(media(), { nativeEvent: { pageX: x, locationX: x } });
  await fireEvent(media(), 'pressOut', { nativeEvent: { pageX: x, locationX: x } });
};
const layout = async (width: number, height = 800) => {
  await fireEvent(media(), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width, height } } });
};

const originalWindow = Dimensions.get('window');
const setWindow = async (width: number, height: number, fontScale = originalWindow.fontScale) => {
  await act(async () => { Dimensions.set({ window: { width, height, scale: 2, fontScale } }); });
};

beforeEach(() => {
  jest.useFakeTimers();
  mockUserId = 'viewer';
  mockViewers.mockReset();
  mockImage.mockClear();
  mockVideo.mockClear();
});
afterEach(async () => {
  await act(async () => { Dimensions.set({ window: originalWindow }); });
  jest.useRealTimers();
});

it('offers named Previous, Pause, Next and Close controls and says where you are', async () => {
  await render(<StoryViewer visible feedUser={feedUser() as never} onClose={() => {}} />);
  expect(btn('Close stories')).toBeTruthy();
  expect(btn('Previous story')).toBeDisabled();
  expect(btn('Pause story')).toBeEnabled();
  expect(btn('Next story')).toBeEnabled();
  expect(screen.getByLabelText('Story 1 of 3')).toBeTruthy();
});

it('Next and Previous move one story at a time; Previous is inert on the first story', async () => {
  const onClose = jest.fn();
  await render(<StoryViewer visible feedUser={feedUser() as never} onClose={onClose} />);
  await press('Next story');
  shown('s2');
  expect(screen.getByLabelText('Story 2 of 3')).toBeTruthy();
  expect(btn('Previous story')).toBeEnabled();
  await press('Previous story');
  shown('s1');
  await press('Previous story');
  shown('s1');
  expect(onClose).not.toHaveBeenCalled();
});

it('Next on the last story closes once however fast it is pressed; Close is always honoured', async () => {
  const onClose = jest.fn();
  await render(<StoryViewer visible feedUser={feedUser() as never} onClose={onClose} />);
  await press('Next story');
  await press('Next story');
  shown('s3');
  expect(btn('Next story').props.accessibilityHint).toBe('Last story. Closes the viewer.');
  await press('Next story');
  await press('Next story');
  await press('Next story');
  expect(onClose).toHaveBeenCalledTimes(1);
  await act(async () => { jest.advanceTimersByTime(60_000); });
  expect(onClose).toHaveBeenCalledTimes(1);
  await press('Close stories');
  expect(onClose).toHaveBeenCalledTimes(2);
});

it('Pause and Resume are one toggle whose name says what it will do', async () => {
  await render(<StoryViewer visible feedUser={feedUser() as never} onClose={() => {}} />);
  await press('Pause story');
  expect(screen.queryByRole('button', { name: 'Pause story' })).toBeNull();
  await act(async () => { jest.advanceTimersByTime(30_000); });
  shown('s1');
  await press('Resume story');
  await act(async () => { jest.advanceTimersByTime(5_000); });
  shown('s2');
});

it('Close, Android back (onRequestClose) and the accessibility escape each close the viewer', async () => {
  const onClose = jest.fn();
  await render(<StoryViewer visible feedUser={feedUser() as never} onClose={onClose} />);
  await press('Close stories');
  expect(onClose).toHaveBeenCalledTimes(1);
  await fireEvent(screen.getByTestId('story-viewer'), 'accessibilityEscape');
  expect(onClose).toHaveBeenCalledTimes(2);
  await fireEvent(screen.getByTestId('story-viewer-modal'), 'requestClose');
  expect(onClose).toHaveBeenCalledTimes(3);
});

it.each([
  ['Close', () => press('Close stories')],
  ['Android back', async () => { await fireEvent(screen.getByTestId('story-viewer-modal'), 'requestClose'); }],
  ['the accessibility escape', async () => { await fireEvent(screen.getByTestId('story-viewer'), 'accessibilityEscape'); }],
])('%s asks before a reply that was not sent is dropped', async (_name, leave) => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const onClose = jest.fn();
  await render(<StoryViewer visible feedUser={feedUser() as never} onClose={onClose} />);
  await fireEvent.changeText(screen.getByLabelText('Reply to this story'), 'Lovely!');
  await leave();
  expect(alert.mock.calls.map(([title]) => title)).toEqual(['Stop writing?']);
  expect(onClose).not.toHaveBeenCalled();
  alert.mockRestore();
});

describe.each([
  ['Next', () => press('Next story')],
  ['a tap on the right half', () => tap(700)],
])('%s after the last story', (_name, goOn) => {
  it.each([['of this story', 1], ['of an earlier story', 0]])('asks before a reply %s that was not sent is dropped', async (_which, writtenAt) => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const answer = async (text: string) => { await act(async () => { alert.mock.calls.at(-1)![2]!.find((b) => b.text === text)!.onPress!(); }); };
    const onClose = jest.fn();
    await render(<StoryViewer visible feedUser={feedUser([story('s1'), story('s2')]) as never} onClose={onClose} />);
    if (writtenAt === 0) await fireEvent.changeText(screen.getByLabelText('Reply to this story'), 'Lovely!');
    await press('Next story');
    if (writtenAt === 1) await fireEvent.changeText(screen.getByLabelText('Reply to this story'), 'Lovely!');
    shown('s2');
    await goOn();
    expect(alert.mock.calls.map(([title]) => title)).toEqual(['Stop writing?']);
    await answer('Keep writing');
    expect(onClose).not.toHaveBeenCalled();
    shown('s2');
    expect(btn('Pause story')).toBeTruthy(); // the press asked, it did not pause
    await goOn();
    await answer('Stop');
    expect(onClose).toHaveBeenCalledTimes(1);
    alert.mockRestore();
  });
});

it('escape and back close the viewer list first, never the stories underneath', async () => {
  mockUserId = OWNER;
  mockViewers.mockResolvedValue({ ok: true, viewers: [], hidden: false });
  const onClose = jest.fn();
  await render(<StoryViewer visible feedUser={feedUser() as never} onClose={onClose} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Viewers' }));
  expect(await screen.findByText('No viewers yet')).toBeTruthy();
  await fireEvent(screen.getByTestId('story-viewers-sheet'), 'accessibilityEscape');
  expect(screen.queryByText('No viewers yet')).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Viewers' }));
  expect(await screen.findByText('No viewers yet')).toBeTruthy();
  await fireEvent(screen.getByTestId('story-viewer-modal'), 'requestClose');
  expect(screen.queryByText('No viewers yet')).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
});

it('while the viewer list is open the story controls are hidden from assistive tech and inert', async () => {
  mockUserId = OWNER;
  mockViewers.mockResolvedValue({ ok: true, viewers: [], hidden: false });
  await render(<StoryViewer visible feedUser={feedUser() as never} onClose={() => {}} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Viewers' }));
  expect(await screen.findByText('No viewers yet')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Next story' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Close viewer list' })).toBeTruthy();
  // A press that still reaches the covered control (a stale tree) does nothing.
  await fireEvent.press(screen.getByRole('button', { name: 'Next story', hidden: true }));
  await tap(700);
  await fireEvent.press(screen.getByRole('button', { name: 'Close viewer list' }));
  expect(screen.getByLabelText('Story 1 of 3')).toBeTruthy();
  expect(btn('Next story')).toBeTruthy();
});

it('focus order: author and Close, then playback controls, then reactions and reply', async () => {
  await render(<StoryViewer visible feedUser={feedUser() as never} onClose={() => {}} />);
  const names = screen.getAllByRole('button').map((b) => b.props.accessibilityLabel as string);
  const at = (n: string) => names.indexOf(n);
  expect(at('Close stories')).toBeGreaterThanOrEqual(0);
  expect(at('Close stories')).toBeLessThan(at('Previous story'));
  expect(at('Previous story')).toBeLessThan(at('Pause story'));
  expect(at('Pause story')).toBeLessThan(at('Next story'));
  expect(at('Next story')).toBeLessThan(at('React ❤️'));
  expect(at('React ❤️')).toBeLessThan(at('Send reply'));
});

it('large text: controls keep their names, scale with the font and wrap instead of clipping', async () => {
  await setWindow(390, 844, 3);
  await render(<StoryViewer visible feedUser={feedUser() as never} onClose={() => {}} />);
  for (const name of ['Close stories', 'Previous story', 'Pause story', 'Next story']) {
    const b = btn(name);
    expect(StyleSheet.flatten(b.props.style)?.minHeight ?? 0).toBeGreaterThanOrEqual(44);
  }
  const row = screen.getByTestId('story-controls');
  expect(StyleSheet.flatten(row.props.style).flexWrap).toBe('wrap');
  for (const label of ['Previous', 'Pause', 'Next']) {
    const text = screen.getByText(label);
    expect(text.props.allowFontScaling).not.toBe(false);
    expect(text.props.numberOfLines).toBeUndefined();
  }
});

describe.each([
  ['narrow phone', 320, 568],
  ['390-point phone', 390, 844],
  ['tablet', 768, 1024],
  ['landscape phone', 844, 390],
])('tap zones on a %s (%i × %i)', (_label, width, height) => {
  it('split at the middle of the measured width', async () => {
    await setWindow(width, height);
    await render(<StoryViewer visible feedUser={feedUser() as never} onClose={() => {}} />);
    await layout(width, height);
    const mid = width / 2;
    await tap(mid + 10);
    shown('s2');
    await tap(mid - 10);
    shown('s1');
    await tap(width - 5);
    shown('s2');
    await tap(5);
    shown('s1');
    // The image is sized from the live window, not a value read at import.
    const lastImage = mockImage.mock.calls.at(-1)?.[0] as { width: number; height: number };
    expect(lastImage).toEqual(expect.objectContaining({ width, height }));
  });
});

it('a long-press release does not resume a story the person paused, and does not advance it', async () => {
  await render(<StoryViewer visible feedUser={feedUser() as never} onClose={() => {}} />);
  await layout(390);
  await press('Pause story');
  await fireEvent(media(), 'pressIn', { nativeEvent: { pageX: 300 } });
  await fireEvent(media(), 'longPress', { nativeEvent: { pageX: 300 } });
  await fireEvent(media(), 'pressOut', { nativeEvent: { pageX: 300 } });
  // Some platforms still deliver press after a long press: it must not navigate.
  await fireEvent.press(media(), { nativeEvent: { pageX: 300 } });
  shown('s1');
  expect(btn('Resume story')).toBeTruthy();
  await act(async () => { jest.advanceTimersByTime(30_000); });
  shown('s1');
});

it('an ordinary hold pauses, and its release resumes from where the story was', async () => {
  await render(<StoryViewer visible feedUser={feedUser() as never} onClose={() => {}} />);
  await layout(390);
  await act(async () => { jest.advanceTimersByTime(2_000); });
  await fireEvent(media(), 'pressIn', { nativeEvent: { pageX: 300 } });
  await fireEvent(media(), 'longPress', { nativeEvent: { pageX: 300 } });
  await act(async () => { jest.advanceTimersByTime(10_000); });
  shown('s1');
  await fireEvent(media(), 'pressOut', { nativeEvent: { pageX: 300 } });
  await fireEvent.press(media(), { nativeEvent: { pageX: 300 } });
  expect(btn('Pause story')).toBeTruthy();
  await act(async () => { jest.advanceTimersByTime(2_999); });
  shown('s1');
  await act(async () => { jest.advanceTimersByTime(1); });
  shown('s2');
});

it('losing the current story moves to the one now in its place; losing every story closes once', async () => {
  const onClose = jest.fn();
  await render(<StoryViewer visible feedUser={feedUser() as never} onClose={onClose} />);
  await press('Next story');
  shown('s2');
  await screen.rerender(<StoryViewer visible feedUser={feedUser([story('s1'), story('s3')]) as never} onClose={onClose} />);
  shown('s3');
  expect(screen.getByLabelText('Story 2 of 2')).toBeTruthy();
  await screen.rerender(<StoryViewer visible feedUser={feedUser([]) as never} onClose={onClose} />);
  expect(screen.queryByTestId('story-viewer')).toBeNull();
  expect(onClose).toHaveBeenCalledTimes(1);
  await act(async () => { jest.advanceTimersByTime(60_000); });
  expect(onClose).toHaveBeenCalledTimes(1);
});
