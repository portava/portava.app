/**
 * HighlightViewer — reacting to a friend's Highlight says what really happened.
 *
 * WHAT WAS WRONG (lane highlights, 2026-10-03):
 *   - LIKE. The server answers `likeCount: null` when the like landed but the
 *     count could not be read; the viewer wrote that null over the count and
 *     the number vanished from the screen.
 *
 * Reporting a highlight has a suite of its own: HighlightViewer.report.component.test.tsx.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { expectSeparateAction } from '../../__fixtures__/accessibilityGroup.ts';
import { POST_REFERENCE_MEDIA_TYPE } from '../../constants/postReference.ts';

// NOTE: intentionally exhaustive — react-native-safe-area-context needs a
// native SafeAreaProvider jest-expo does not supply.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// NOTE: intentionally exhaustive — expo-av's <Video> needs native AV modules.
jest.mock('expo-av', () => {
  const R = jest.requireActual('react') as typeof import('react');
  const { View } = jest.requireActual('react-native') as typeof import('react-native');
  return {
    Video: (props: Record<string, unknown>) =>
      R.createElement(View as React.ComponentType<Record<string, unknown>>, { testID: 'expo-av-video', ...props }),
    ResizeMode: { CONTAIN: 'contain', COVER: 'cover', STRETCH: 'stretch', NONE: 'none' },
  };
});

// NOTE: intentionally exhaustive — expo-linear-gradient is a native view.
jest.mock('expo-linear-gradient', () => {
  const R = jest.requireActual('react') as typeof import('react');
  const { View } = jest.requireActual('react-native') as typeof import('react-native');
  return {
    LinearGradient: ({ children, ...p }: Record<string, unknown> & { children?: unknown }) =>
      R.createElement(View as React.ComponentType<Record<string, unknown>>, p, children as React.ReactNode),
  };
});

// NOTE: intentionally exhaustive — expo-sharing reaches a native share sheet.
jest.mock('expo-sharing', () => ({ isAvailableAsync: async () => false, shareAsync: async () => {} }));

// NOTE: intentionally exhaustive — mediaUrl signs private-bucket URLs over the
// network.
jest.mock('../../services/mediaUrl.ts', () => ({
  useHydratedMedia: () => ({ resolved: {}, loading: false }),
  hydrateMediaUrl: async (u: string) => u,
}));

// NOTE: intentionally exhaustive — DisplayMediaImage/AvatarImage pull expo-image.
jest.mock('../ui/DisplayMediaImage.tsx', () => ({
  DisplayMediaImage: ({ onLoad }: { onLoad?: () => void }) => { require('react').useEffect(() => { onLoad?.(); }, []); return null; },
  AvatarImage: () => null,
}));

// NOTE: intentionally exhaustive — SaveButton imports the saves service graph.
jest.mock('../SaveButton.tsx', () => ({ SaveButton: () => null }));

// NOTE: intentionally exhaustive — these sheets each pull their own service
// graph and none is the subject of this suite.
jest.mock('../HighlightViewersSheet.tsx', () => ({ HighlightViewersSheet: () => null }));
jest.mock('../EngagementUserListSheet.tsx', () => {
  const R = jest.requireActual('react') as typeof import('react');
  const { View } = jest.requireActual('react-native') as typeof import('react-native');
  return {
    EngagementUserListSheet: ({ targetId }: { targetId: string }) =>
      R.createElement(View as React.ComponentType<Record<string, unknown>>, { testID: `liked-by-${targetId}` }),
  };
});
// NOTE: intentionally exhaustive — the referenced post is read over the network and is not under test.
jest.mock('../PostReferenceCard.tsx', () => ({ PostReferenceCard: () => null }));
jest.mock('../../features/highlights/HighlightPrivacySheet.tsx', () => ({
  HighlightPrivacySheet: () => null,
}));

// NOTE: intentionally exhaustive — UserIdentityLink navigates through the
// router graph.
jest.mock('../interaction/UserIdentityLink.tsx', () => {
  const R = jest.requireActual('react') as typeof import('react');
  const { View } = jest.requireActual('react-native') as typeof import('react-native');
  return {
    UserIdentityLink: ({ children }: { children?: unknown }) =>
      R.createElement(View as React.ComponentType, null, children as React.ReactNode),
  };
});

// NOTE: intentionally exhaustive — KeyboardSafeScrollView wraps native keyboard
// metrics that crash the jest-expo runner.
jest.mock('../ui/KeyboardSafeView.tsx', () => {
  const R = jest.requireActual('react') as typeof import('react');
  const { ScrollView } = jest.requireActual('react-native') as typeof import('react-native');
  return {
    KeyboardSafeScrollView: ({ children, ...p }: Record<string, unknown> & { children?: unknown }) =>
      R.createElement(ScrollView as React.ComponentType, p, children as React.ReactNode),
    KeyboardSafeView: ({ children }: { children?: unknown }) =>
      R.createElement(ScrollView as React.ComponentType, null, children as React.ReactNode),
  };
});

const mockLike = jest.fn();
const mockReply = jest.fn(async (..._a: unknown[]): Promise<unknown> => ({ ok: false, data: null }));
jest.mock('../../services/highlights.ts', () => ({
  ...jest.requireActual('../../services/highlights.ts'),
  markHighlightViewed: async () => {},
  toggleHighlightLike: (...a: unknown[]) => mockLike(...a),
  replyToHighlight: (...a: unknown[]) => mockReply(...a),
  deleteHighlight: async () => ({ ok: false, data: null }),
  archiveHighlight: async () => ({ ok: false, data: null }),
}));

jest.mock('../../services/messaging.ts', () => ({
  ...jest.requireActual('../../services/messaging.ts'),
  markHighlightsViewed: async () => {},
  getMyThreads: async () => ({ ok: true, data: { threads: [] } }),
}));

jest.mock('../../hooks/useHighlightRingState.ts', () => ({
  ...jest.requireActual('../../hooks/useHighlightRingState.ts'),
  markViewed: () => {},
  invalidateHighlightCache: () => {},
}));

jest.mock('../../features/highlights/lifetimeApi.ts', () => ({
  ...jest.requireActual('../../features/highlights/lifetimeApi.ts'),
  pinHighlight: async () => ({ ok: false, kind: 'unavailable', detail: 'x' }),
  unpinHighlight: async () => ({ ok: false, kind: 'unavailable', detail: 'x' }),
}));

import { HighlightViewer } from '../HighlightViewer.tsx';
import type { Highlight } from '../../services/highlights.ts';

const OWNER = '11111111-1111-4111-8111-111111111111';
const OTHER = '99999999-9999-4999-8999-999999999999';
const HID = '22222222-2222-4222-8222-222222222222';

function highlight(): Highlight {
  return {
    id: HID,
    ownerId: OWNER,
    mediaUrl: 'https://example.test/h.jpg',
    mediaType: 'image/jpeg',
    videoDurationSeconds: null,
    caption: null,
    locationName: null,
    locationCity: null,
    locationCountry: null,
    visibility: 'public',
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    createdAt: new Date(Date.now() - 3_600_000).toISOString(),
    deletedAt: null,
    author: null,
    viewCount: 0,
    likeCount: 0,
    viewedByMe: false,
    likedByMe: false,
    filterId: 'original',
    filterIntensity: 100,
    pinnedAt: null,
    archivedAt: null,
  };
}

describe('HighlightViewer — honest engagement', () => {
  let alertSpy: jest.SpyInstance;
  beforeEach(() => {
    mockLike.mockReset();
    alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  });
  afterEach(() => { alertSpy.mockRestore(); });

  async function reply(text: string) {
    if (!screen.queryByPlaceholderText('Send a reply…')) await fireEvent.press(await screen.findByRole('button', { name: 'Reply to this highlight' }));
    await fireEvent.changeText(screen.getByPlaceholderText('Send a reply…'), text);
    await fireEvent(screen.getByPlaceholderText('Send a reply…'), 'submitEditing');
  }

  it('a reply whose answer was lost is not called a failure, and stays in the field', async () => {
    const onClose = jest.fn();
    mockReply.mockResolvedValueOnce({ ok: false, data: null, errorKind: 'network_unreachable', unconfirmed: true });
    await render(<HighlightViewer visible highlights={[highlight()]} currentUserId={OTHER} onClose={onClose} />);
    await reply('Where is this?');
    await waitFor(() => expect(alertSpy.mock.calls.map((call) => call.slice(0, 2))).toEqual([['Not confirmed', 'We could not confirm it. Look in the chat before sending again.']]));
    expect(screen.getByPlaceholderText('Send a reply…').props.value).toBe('Where is this?');
    expect(onClose).not.toHaveBeenCalled();
    mockReply.mockResolvedValueOnce({ ok: true, data: { threadId: 'chat' } });
    await reply('Where is this?');
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(mockReply.mock.calls[1]).toEqual(mockReply.mock.calls[0]);
    expect(mockReply.mock.calls[0]).toEqual([HID, 'Where is this?', expect.stringMatching(/^[A-Za-z0-9._:-]{8,64}$/)]);
  });

  it('a like that landed with an unreadable count keeps the count on screen', async () => {
    mockLike.mockResolvedValue({ ok: true, data: { likedByMe: true, likeCount: null } });
    const h = { ...highlight(), likeCount: 3 };
    await render(<HighlightViewer visible highlights={[h]} currentUserId={OTHER} onClose={() => {}} />);
    expect(await screen.findByText('3')).toBeTruthy();
    fireEvent.press(screen.getByTestId('highlight-like'));
    await waitFor(() => expect(mockLike).toHaveBeenCalledWith(HID, false));
    await waitFor(() => expect(screen.getByText('4')).toBeTruthy());
  });

  // Audit A0 (2027-01-02): the like had no guard of its own. A second press while the first request was still on its
  // way sent the opposite request beside it (like, then unlike), and whichever answer came back last was shown.
  it('a second press while the like is on its way sends nothing more, and the button works again after the answer', async () => {
    const answers: Array<(v: unknown) => void> = [];
    mockLike.mockImplementation(() => new Promise((r) => { answers.push(r); }));
    const h = { ...highlight(), likeCount: 3 };
    await render(<HighlightViewer visible highlights={[h]} currentUserId={OTHER} onClose={() => {}} />);
    const first = fireEvent.press(await screen.findByTestId('highlight-like')); // awaited below: the request it starts is still open
    await waitFor(() => expect(screen.getByText('4')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('highlight-like')); // returns at once: nothing is started
    expect(mockLike.mock.calls).toEqual([[HID, false]]);
    expect(screen.getByText('4')).toBeTruthy();
    await act(async () => { answers[0]({ ok: true, data: { likedByMe: true, likeCount: 4 } }); });
    await first;
    expect(screen.getByText('4')).toBeTruthy();
    const third = fireEvent.press(screen.getByTestId('highlight-like'));
    await waitFor(() => expect(mockLike.mock.calls).toEqual([[HID, false], [HID, true]]));
    await waitFor(() => expect(screen.getByText('3')).toBeTruthy());
    await act(async () => { answers[1]({ ok: true, data: { likedByMe: false, likeCount: 3 } }); });
    await third;
    expect(screen.getByText('3')).toBeTruthy();
  });

  it('a refused like goes back to what it was', async () => {
    mockLike.mockResolvedValue({ ok: false, data: null, errorKind: 'db_error' });
    const h = { ...highlight(), likeCount: 3 };
    await render(<HighlightViewer visible highlights={[h]} currentUserId={OTHER} onClose={() => {}} />);
    fireEvent.press(await screen.findByTestId('highlight-like'));
    await waitFor(() => expect(mockLike).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByText('3')).toBeTruthy());
  });
});

// ── Every viewer control is its own named action ────────────────────────────────────────────────────
// Add, Close, the two tap areas, Like and Reply were icon-only or empty press targets with no role and no name, so a
// screen reader reached six unlabelled stops. These ask for each control the way assistive technology does: by role
// and name, with its state. A testID finds a control that cannot be announced, so none is used to find one here.
describe('HighlightViewer — named controls', () => {
  beforeEach(() => { mockLike.mockReset(); });

  const three = (over: Partial<Highlight> = {}): Highlight[] => ['a', 'b', 'c'].map((id) => ({ ...highlight(), id, ...over }));
  const button = (name: string) => screen.getByRole('button', { name });
  const mount = (props: Partial<React.ComponentProps<typeof HighlightViewer>> = {}) =>
    render(<HighlightViewer visible highlights={three()} currentUserId={OTHER} onClose={() => {}} {...props} />);

  it('gives the owner separate Add and Close actions', async () => {
    const onClose = jest.fn(); const onAddHighlight = jest.fn();
    await mount({ currentUserId: OWNER, onClose, onAddHighlight });
    expectSeparateAction(button('Add a highlight'));
    expectSeparateAction(button('Close highlights'));
    await fireEvent.press(button('Add a highlight'));
    expect(onAddHighlight).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    await fireEvent.press(button('Close highlights'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onAddHighlight).toHaveBeenCalledTimes(1);
  });

  it('offers Add only to the owner, and only where the caller can add', async () => {
    const view = await mount({ onAddHighlight: jest.fn() });
    expect(button('Close highlights')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add a highlight' })).toBeNull();
    await view.rerender(<HighlightViewer visible highlights={three()} currentUserId={OWNER} onClose={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Add a highlight' })).toBeNull();
  });

  it('keeps Like and Reply away from the owner', async () => {
    await mount({ currentUserId: OWNER });
    expect(screen.queryByRole('button', { name: 'Like this highlight' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reply to this highlight' })).toBeNull();
  });

  it('the reply field keeps its name once something is typed', async () => {
    await mount();
    await fireEvent.press(button('Reply to this highlight'));
    await fireEvent.changeText(screen.getByLabelText('Reply'), 'So green!');
    expect(screen.getByLabelText('Reply').props.value).toBe('So green!');
  });

  it('names the two tap areas and moves one highlight each way', async () => {
    const onHighlightChange = jest.fn(); const onClose = jest.fn();
    await mount({ startIndex: 1, onHighlightChange, onClose });
    expectSeparateAction(button('Previous highlight'));
    expectSeparateAction(button('Next highlight'));
    await fireEvent.press(button('Next highlight'));
    expect(onHighlightChange).toHaveBeenLastCalledWith(2);
    await fireEvent.press(button('Previous highlight'));
    expect(onHighlightChange).toHaveBeenLastCalledWith(1);
    expect(onHighlightChange).toHaveBeenCalledTimes(2);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('can be paused and resumed without holding a finger on it: a photo goes on by itself after five seconds', async () => {
    jest.useFakeTimers();
    try {
      const onHighlightChange = jest.fn();
      await mount({ onHighlightChange });
      const act_ = (name: string) => fireEvent(button(name), 'accessibilityAction', { nativeEvent: { actionName: 'longpress' } });
      const offered = (name: string) => button(name).props.accessibilityActions;
      expect(offered('Next highlight')).toEqual([{ name: 'longpress', label: 'Pause' }]);
      expect(offered('Previous highlight')).toEqual([{ name: 'longpress', label: 'Pause' }]);
      await act_('Next highlight');
      await act(async () => { jest.advanceTimersByTime(20_000); });
      expect(onHighlightChange).not.toHaveBeenCalled();
      expect(offered('Previous highlight')).toEqual([{ name: 'longpress', label: 'Resume' }]);
      await act_('Previous highlight');
      await act(async () => { jest.advanceTimersByTime(5_100); });
      expect(onHighlightChange).toHaveBeenCalledWith(1);
    } finally { jest.useRealTimers(); }
  });

  it('has a Pause button of its own, for whoever cannot hold a finger on it', async () => {
    jest.useFakeTimers();
    try {
      const onHighlightChange = jest.fn();
      await mount({ onHighlightChange });
      expectSeparateAction(button('Pause highlight'));
      await fireEvent.press(button('Pause highlight'));
      await act(async () => { jest.advanceTimersByTime(20_000); });
      expect(onHighlightChange).not.toHaveBeenCalled();
      await fireEvent.press(button('Resume highlight'));
      await act(async () => { jest.advanceTimersByTime(5_100); });
      expect(onHighlightChange).toHaveBeenCalledWith(1);
    } finally { jest.useRealTimers(); }
  });

  it('says the first highlight has no previous one and the last one closes', async () => {
    const onHighlightChange = jest.fn(); const onClose = jest.fn();
    await mount({ onHighlightChange, onClose });
    expect(screen.getByRole('button', { name: 'Previous highlight', disabled: true })).toBeTruthy();
    expect(button('Next highlight').props.accessibilityHint).toBeUndefined();
    await fireEvent.press(button('Previous highlight'));
    expect(onHighlightChange).not.toHaveBeenCalled();
    await fireEvent.press(button('Next highlight'));
    expect(screen.getByRole('button', { name: 'Previous highlight', disabled: false })).toBeTruthy();
    await fireEvent.press(button('Next highlight'));
    expect(button('Next highlight').props.accessibilityHint).toBe('Last highlight. Closes the viewer.');
    expect(onClose).not.toHaveBeenCalled();
    await fireEvent.press(button('Next highlight'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // Through the responder events a finger produces, so the real long-press timer decides. The first highlight's
  // Previous area is included because it must still pause: being unavailable as a step is not being switched off.
  it.each(['Previous highlight', 'Next highlight'])('holding %s pauses, and letting go resumes without moving', async (name) => {
    const onHighlightChange = jest.fn(); const onClose = jest.fn();
    await mount({ highlights: three({ mediaType: 'video/mp4', mediaUrl: 'https://example.test/h.mp4' }), onHighlightChange, onClose });
    const playing = () => screen.getByTestId('expo-av-video').props.shouldPlay;
    const touch = { persist: () => {}, currentTarget: { measure: () => {} }, nativeEvent: { pageX: 0, pageY: 0, touches: [], changedTouches: [], timestamp: Date.now() } };
    expect(playing()).toBe(true);
    await fireEvent(button(name), 'responderGrant', touch);
    await waitFor(() => expect(playing()).toBe(false), { timeout: 3000 });
    await fireEvent(button(name), 'responderRelease', touch);
    await waitFor(() => expect(playing()).toBe(true));
    expect(onHighlightChange).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('a referenced post has one Previous and one Next, not a second hidden pair', async () => {
    const onHighlightChange = jest.fn();
    await mount({ startIndex: 1, onHighlightChange, highlights: three({ mediaType: POST_REFERENCE_MEDIA_TYPE, mediaUrl: 'post-reference:x' }) });
    expect(screen.getAllByRole('button', { name: /previous/i })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: /next/i })).toHaveLength(1);
    await fireEvent.press(screen.getByRole('button', { name: /next/i }));
    expect(onHighlightChange).toHaveBeenLastCalledWith(2);
  });

  const likeIs = (selected: boolean) => screen.getByRole('button', { name: 'Like this highlight', selected });

  it('announces a like as it is made and takes it back when the server refuses', async () => {
    let answer!: (v: unknown) => void;
    mockLike.mockImplementation(() => new Promise((r) => { answer = r; }));
    await mount({ highlights: three({ likeCount: 3, mediaType: 'video/mp4', mediaUrl: 'https://example.test/h.mp4' }) });
    expectSeparateAction(likeIs(false));
    void fireEvent.press(likeIs(false)); // not awaited: the request it starts is still open
    await waitFor(() => expect(likeIs(true)).toBeTruthy());
    expect(screen.getByText('4')).toBeTruthy();
    await act(async () => { answer({ ok: false, data: null, errorKind: 'db_error' }); });
    expect(likeIs(false)).toBeTruthy();
    expect(screen.getByText('3')).toBeTruthy();
  });

  it('a refused unlike stays announced as liked', async () => {
    mockLike.mockResolvedValue({ ok: false, data: null, errorKind: 'db_error' });
    await mount({ highlights: three({ likeCount: 3, likedByMe: true }) });
    await fireEvent.press(likeIs(true));
    await waitFor(() => expect(mockLike).toHaveBeenCalledWith('a', true));
    await waitFor(() => expect(likeIs(true)).toBeTruthy());
    expect(screen.getByText('3')).toBeTruthy();
  });

  it('a like that landed with an unreadable count is still announced as liked', async () => {
    mockLike.mockResolvedValue({ ok: true, data: { likedByMe: true, likeCount: null } });
    await mount({ highlights: three({ likeCount: 3 }) });
    await fireEvent.press(likeIs(false));
    await waitFor(() => expect(likeIs(true)).toBeTruthy());
    expect(screen.getByText('4')).toBeTruthy();
  });

  it('holding Like opens the existing list and does not like', async () => {
    await mount();
    const touch = { persist: () => {}, currentTarget: { measure: () => {} }, nativeEvent: { pageX: 0, pageY: 0, touches: [], changedTouches: [], timestamp: Date.now() } };
    await fireEvent(likeIs(false), 'responderGrant', touch);
    expect(await screen.findByTestId('liked-by-a', {}, { timeout: 3000 })).toBeTruthy();
    await fireEvent(likeIs(false), 'responderRelease', touch);
    expect(mockLike).not.toHaveBeenCalled();
    expect(likeIs(false)).toBeTruthy();
  });

  it('Reply is a named action that gives way to the reply field', async () => {
    await mount();
    expectSeparateAction(button('Reply to this highlight'));
    await fireEvent.press(button('Reply to this highlight'));
    expect(screen.getByPlaceholderText('Send a reply…')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reply to this highlight' })).toBeNull();
  });
});
