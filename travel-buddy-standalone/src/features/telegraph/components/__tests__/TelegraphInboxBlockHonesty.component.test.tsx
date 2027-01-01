/**
 * Telegraph — a BLOCK that did not go through must not look like one that did.
 *
 * The inbox's request card used to run `await blockUser(id); await onDecline();`
 * and ignore what `blockUser` returned. On a failed block the request was still
 * declined — so it vanished from the list — and nothing was said: the person
 * believed they had blocked someone who could still message them. The same
 * shape was on the thread screen's Block and its long-press "Block this
 * person", which navigated back to the inbox whatever happened
 * (app/messages/[id].tsx; that screen cannot be mounted under jest-expo — see
 * unsupportedPayload.component.test.tsx — so its two sites are held by the
 * source assertion at the foot of this file and by the shared copy helper).
 *
 * WHAT TURNS THIS RED: declining before (or regardless of) a successful block,
 * or saying nothing when the block fails.
 *
 * NOTE: named `.component.test.tsx` so the jest `test:component` pattern runs it.
 */

import React from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Alert } from 'react-native';
import { render, act, fireEvent } from '@testing-library/react-native';
import * as telegraphSearch from '../../services/telegraphSearch.ts';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: (...a: unknown[]) => mockPush(...a), back: jest.fn() },
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../../hooks/useBottomInset', () => ({
  usePlainBottomInset: () => 130,
  PlainBottomFiller: () => null,
  BOTTOM_BREATHING_ROOM: 24,
  useStickyBarInset: () => ({ inset: 130, onBarLayout: () => {} }),
  useKeyboardVisible: () => false,
  useBottomInset: () => 130,
  useLayoverAwareBottomInset: () => 130,
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../../context/SessionContext', () => ({
  useSession: jest.fn(() => ({ configured: true, isAuthed: true, userId: 'u1' })),
}));

const mockDecline = jest.fn();
const mockReloadRequests = jest.fn();
const mockAcceptRequest = jest.fn();
let mockInboxDenied = false; let mockIncomplete = false; let mockUnfinished: { acceptUnfinished?: true; acceptedElsewhere?: true } = {};
const mockRequestCurrent = () => true;
let mockGone = false;
const mockThreads: { current: any[] } = { current: [] };
// NOTE: intentional exhaustive stub — these hooks are the screen's data
// contract and each reaches supabase + apiToken at load time.
jest.mock('../../../../hooks/useMessaging', () => ({
  useMyThreads: () => ({ data: mockThreads.current, incomplete: mockIncomplete, loading: false, refreshing: false, error: null, reload: jest.fn(), refresh: jest.fn() }),
  useIncomingMessageRequests: () => ({
    data: mockGone ? [] : [{
      requestId: 'r1', ...mockUnfinished,
      previewText: 'hi, are you going to the market?',
      createdAt: '2026-10-01T10:00:00.000Z',
      origin: null,
      sender: { id: 'stranger-1', handle: 'stranger', name: null, avatarUrl: null, city: null, language: null },
    }],
    loading: false,
    isCurrent: mockRequestCurrent,
    error: mockInboxDenied ? 'Could not load requests' : null,
    reload: mockReloadRequests,
    accept: mockAcceptRequest,
    decline: (...a: unknown[]) => mockDecline(...a),
  }),
  useUnreadCounts: () => ({ meetups: 0 }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../../context/BlockedIdsContext', () => ({
  useBlockedIds: () => ({ blockedIds: new Set(), blockerIds: new Set() }),
}));

const mockBlockUser = jest.fn();
// NOTE: intentional stub — the block call is the subject; nothing else is used.
jest.mock('../../../../services/blocks', () => ({
  getBlockList: jest.fn().mockResolvedValue({ ok: true, data: [] }),
  blockUser: (...a: unknown[]) => mockBlockUser(...a),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../../services/reports', () => ({ reportContent: jest.fn() }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../../components/HighlightRing', () => ({ HighlightRing: ({ children }: any) => children }));
jest.mock('../../../../components/HighlightViewer', () => ({ HighlightViewer: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../../hooks/useHighlightRingState', () => ({ useHighlightRingState: () => null }));
jest.mock('../../../../components/telegraph/TelegraphPrimitives', () => {
  const React = require('react');
  const { View, Pressable } = require('react-native');
  return {
    TelegraphAvatar: () => React.createElement(View, null),
    TelegraphRow: ({ children, onPress }: any) => React.createElement(Pressable, { onPress, testID: 'telegraph-row' }, children),
  };
});
jest.mock('../../../../components/ui/KeyboardSafeView', () => {
  const React = require('react');
  const { View } = require('react-native');
  const Plain = ({ children, style }: any) => React.createElement(View, { style }, children);
  return { KeyboardSafeScrollView: Plain, KeyboardSafeView: Plain };
});
// NOTE: intentional stub — not under test here.
jest.mock('../../../../services/compass', () => ({ postCompassFrontloadEvent: jest.fn().mockResolvedValue(undefined) }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../../lib/displayIdentity', () => ({
  primaryIdentityText: ({ handle }: any) => handle ?? 'Unknown',
  secondaryIdentityText: () => null,
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../../components/CircleStatusCardMessage.logic', () => ({ circleCardInboxPreview: () => '' }));

import { TelegraphInboxScreen } from '../../../../components/TelegraphInboxScreen.tsx';

/** Press the destructive "Block" button of whichever confirm dialog the screen raises. */
function autoConfirmBlock() {
  return jest.spyOn(Alert, 'alert').mockImplementation(((title: string, _msg?: string, buttons?: any[]) => {
    const b = (buttons ?? []).find((x) => x?.text === 'Block');
    if (title === 'Block this person?' && b?.onPress) void b.onPress();
  }) as never);
}

async function openRequestsAndBlock() {
  const r = await render(<TelegraphInboxScreen />);
  await act(async () => {});
  await act(async () => { fireEvent.press(r.getByLabelText('Requests, 1 pending request')); });
  await act(async () => { fireEvent.press(r.getByText('Block')); });
  await act(async () => {});
  return r;
}

describe('inbox request card — a failed block is said, and the request stays', () => {
  beforeEach(() => {
    mockDecline.mockReset().mockResolvedValue({ ok: true, data: { status: 'declined' } });
    mockBlockUser.mockReset();
  });
  afterEach(() => { jest.restoreAllMocks(); });

  it('THE POINT: a block that FAILED does not decline the request, and says so', async () => {
    mockBlockUser.mockResolvedValue({ ok: false, error: 'Failed to block user' });
    const alerts = autoConfirmBlock();
    await openRequestsAndBlock();
    expect(mockBlockUser).toHaveBeenCalledWith('stranger-1');
    expect(mockDecline).not.toHaveBeenCalled();
    const said = alerts.mock.calls.find((c) => c[0] === 'Could not block');
    expect(said).toBeTruthy();
    expect(String(said![1])).toMatch(/can still message you/);
  });

  it('CONTROL: a block that worked removes the request as before', async () => {
    mockBlockUser.mockResolvedValue({ ok: true });
    const alerts = autoConfirmBlock();
    await openRequestsAndBlock();
    expect(mockDecline).toHaveBeenCalledWith('r1');
    expect(alerts.mock.calls.find((c) => c[0] === 'Could not block')).toBeUndefined();
  });
});

describe('thread screen — every Block path checks the result (source-level: the screen is not mountable here)', () => {
  const src = readFileSync(join(__dirname, '../../../../../app/messages/[id].tsx'), 'utf8');

  it('no call to blockUser is left unchecked', () => {
    const calls = src.match(/blockUser\(otherUserId\)/g) ?? [];
    const checked = src.match(/const blocked = await blockUser\(otherUserId\);/g) ?? [];
    // The header Block, the long-press "Block this person" and the safety sheet's Block.
    expect(calls.length).toBe(3);
    expect(checked.length).toBe(calls.length);
  });

  it('each leaves the conversation only on success, and says so on failure', () => {
    const outcomes = src.match(/if \(blocked\.ok\) router\.replace\('\/messages'\); else Alert\.alert\('Could not block', blockFailedCopy\(blocked\.error\)\)/g) ?? [];
    expect(outcomes.length).toBe(3);
  });
});

describe('inbox → thread: the thread opens showing the mute the server holds', () => {
  const thread = (over: Record<string, unknown>) => ({
    id: 't1', threadType: 'direct', tripId: null, circleOwnerId: null, title: null, status: 'active',
    lastMessageAt: '2026-10-01T10:00:00.000Z', createdAt: '2026-09-01T00:00:00.000Z', mutedAt: null, archivedAt: null,
    otherMembers: [{ id: 'u2', handle: 'mira', name: null, avatarUrl: null }], lastMessagePreview: null, unreadCount: 0, ...over,
  });
  afterEach(() => { mockThreads.current = []; mockPush.mockReset(); });

  it('THE POINT: a muted thread opens with `muted=1` — the screen used to start "unmuted" whatever the server held', async () => {
    mockThreads.current = [thread({ mutedAt: '2026-09-20T00:00:00.000Z' })];
    const r = await render(<TelegraphInboxScreen />);
    await act(async () => {});
    await act(async () => { fireEvent.press(r.getAllByTestId('telegraph-row')[0]!); });
    expect(String(mockPush.mock.calls[0]?.[0])).toMatch(/[?&]muted=1(&|$)/);
  });

  it('CONTROL: an unmuted thread carries no mute flag', async () => {
    mockThreads.current = [thread({ mutedAt: null })];
    const r = await render(<TelegraphInboxScreen />);
    await act(async () => {});
    await act(async () => { fireEvent.press(r.getAllByTestId('telegraph-row')[0]!); });
    expect(String(mockPush.mock.calls[0]?.[0])).not.toMatch(/muted=/);
  });
});

it('offers retry on request read failure without presenting stale rows or an empty inbox', async () => {
  mockInboxDenied = true;
  try {
    const view = await render(<TelegraphInboxScreen />);
    await fireEvent.press(view.getByLabelText('Requests, 1 pending request'));
    expect(view.queryByText('No pending requests')).toBeNull();
    expect(view.queryByText('Block')).toBeNull();
    mockReloadRequests.mockClear();
    await fireEvent.press(view.getByText('Retry requests'));
    expect(mockReloadRequests).toHaveBeenCalled();
  } finally { mockInboxDenied = false; }
});

it('does not execute a prompt from a retired request card', async () => {
  const alerts = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  try {
    mockBlockUser.mockClear();
    const view = await openRequestsAndBlock();
    const confirm = alerts.mock.calls.find(c => c[0] === 'Block this person?')?.[2]?.find(b => b.text === 'Block');
    expect(confirm).toBeDefined();
    await view.unmount();
    confirm?.onPress?.();
    expect(mockBlockUser).not.toHaveBeenCalled();
  } finally { alerts.mockRestore(); }
});

describe('a request whose accept stopped before there was a conversation', () => {
  beforeEach(() => { mockUnfinished = { acceptUnfinished: true }; });
  afterEach(() => { mockUnfinished = {}; mockAcceptRequest.mockReset(); mockPush.mockReset(); jest.restoreAllMocks(); });
  const open = async () => { const view = await render(<TelegraphInboxScreen />); await fireEvent.press(view.getByLabelText('Requests, 1 pending request')); return view; };

  it('can be accepted, which opens the conversation', async () => {
    mockAcceptRequest.mockResolvedValue({ ok: true, data: { status: 'accepted', requestId: 'r1', threadId: 't9' } });
    const view = await open();
    await act(async () => { fireEvent.press(view.getByText('Accept')); });
    expect(mockAcceptRequest).toHaveBeenCalledWith('r1');
    expect(String(mockPush.mock.calls[0]?.[0])).toMatch(/^\/messages\/t9\?/);
  });

  it.each([[true, []], [false, ['Decline not confirmed']]])('can be declined instead, and a decline that failed is not hidden (ok: %s)', async (ok, said) => {
    mockDecline.mockReset().mockResolvedValue({ ok, data: null });
    const alerts = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const view = await open();
    await act(async () => { fireEvent.press(view.getByText('Decline')); });
    expect(mockDecline).toHaveBeenCalledWith('r1');
    expect(alerts.mock.calls.map((c) => c[0])).toEqual(said);
  });

  it('blocking its sender declines it too, without another word', async () => {
    mockBlockUser.mockReset().mockResolvedValue({ ok: true });
    mockDecline.mockReset().mockResolvedValue({ ok: true, data: { status: 'declined', requestId: 'r1' } });
    const alerts = autoConfirmBlock();
    await openRequestsAndBlock();
    expect(mockBlockUser).toHaveBeenCalledWith('stranger-1');
    expect(mockDecline).toHaveBeenCalledWith('r1');
    expect(alerts.mock.calls.map((c) => c[0])).toEqual(['Block this person?']);
  });

  it('is never called accepted', async () => {
    const view = await open();
    expect(view.queryByText('Already accepted')).toBeNull();
  });

  it('CONTROL: a pending request keeps both answers', async () => {
    mockUnfinished = {};
    const view = await open();
    expect(view.getByText('Accept')).toBeTruthy(); expect(view.getByText('Decline')).toBeTruthy();
  });
});

describe('a request that this person accepted on another phone', () => {
  const said = (alerts: jest.SpyInstance) => alerts.mock.calls.map((c) => c[0]);
  const open = async (label = 'Requests, 1 pending request') => { const view = await render(<TelegraphInboxScreen />); await fireEvent.press(view.getByLabelText(label)); return view; };
  beforeEach(() => { mockPush.mockReset(); });
  afterEach(() => { mockUnfinished = {}; mockAcceptRequest.mockReset(); mockDecline.mockReset(); jest.restoreAllMocks(); });

  it('says so where the answers were, and is no pending request any more', async () => {
    mockUnfinished = { acceptedElsewhere: true };
    const view = await open('Requests');
    expect(view.getByText('Already accepted')).toBeTruthy();
    expect(view.queryByText('Accept')).toBeNull(); expect(view.queryByText('Decline')).toBeNull();
    expect(view.getByText('Block')).toBeTruthy();
  });

  it('a late tap on Accept says so and opens the conversation', async () => {
    mockAcceptRequest.mockResolvedValue({ ok: true, data: { status: 'accepted', requestId: 'r1', threadId: 't9', alreadyAccepted: true } });
    const alerts = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const view = await open();
    await act(async () => { fireEvent.press(view.getByText('Accept')); });
    expect(said(alerts)).toEqual(['Already accepted']);
    expect(String(mockPush.mock.calls[0]?.[0])).toMatch(/^\/messages\/t9\?/);
  });

  it.each(['Accept', 'Decline'])('a late %s that is refused for it says so', async (what) => {
    (what === 'Accept' ? mockAcceptRequest : mockDecline).mockResolvedValue({ ok: false, data: null, reason: 'already_accepted' });
    const alerts = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const view = await open();
    await act(async () => { fireEvent.press(view.getByText(what)); });
    expect(said(alerts)).toEqual(['Already accepted']);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('blocking its sender says nothing about it', async () => {
    mockBlockUser.mockReset().mockResolvedValue({ ok: true });
    mockDecline.mockResolvedValue({ ok: false, data: null, reason: 'already_accepted' });
    const alerts = autoConfirmBlock();
    await openRequestsAndBlock();
    expect(mockDecline).toHaveBeenCalledWith('r1');
    expect(said(alerts)).toEqual(['Block this person?']);
  });
});

describe('a request that its sender took back', () => {
  const report = jest.requireMock('../../../../services/reports').reportContent as jest.Mock;
  const open = async () => { const view = await render(<TelegraphInboxScreen />); await fireEvent.press(view.getByLabelText('Requests, 1 pending request')); return view; };
  const vanish = async (view: Awaited<ReturnType<typeof open>>) => { mockGone = true; await view.rerender(<TelegraphInboxScreen />); };
  const said = (alerts: jest.SpyInstance) => alerts.mock.calls.map((c) => c[0]);
  const choose = (alerts: jest.SpyInstance, title: string, button: string) => act(async () => {
    const choice = alerts.mock.calls.find((c) => c[0] === title)?.[2]?.find((b: { text: string }) => b.text === button);
    expect(choice).toBeDefined();
    await choice.onPress();
  });
  let alerts: jest.SpyInstance;
  beforeEach(() => {
    mockPush.mockReset(); mockBlockUser.mockReset().mockResolvedValue({ ok: true }); report.mockReset().mockResolvedValue({ ok: true });
    mockDecline.mockReset().mockResolvedValue({ ok: false, data: null, reason: 'no_longer_available' });
    mockAcceptRequest.mockReset().mockResolvedValue({ ok: false, data: null, reason: 'no_longer_available' });
    alerts = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  });
  afterEach(() => { mockGone = false; mockAcceptRequest.mockReset(); mockDecline.mockReset(); jest.restoreAllMocks(); });

  it('leaves the open list, and nothing is said about it', async () => {
    const view = await open();
    await vanish(view);
    expect(view.queryByText('Accept')).toBeNull(); expect(view.getByText('No pending requests')).toBeTruthy();
    expect(view.queryByLabelText(/pending request/)).toBeNull();
    expect(said(alerts)).toEqual([]);
  });

  it.each(['Accept', 'Decline'])('%s says only that it is no longer available', async (what) => {
    const view = await open();
    await act(async () => { fireEvent.press(view.getByText(what)); });
    expect(alerts.mock.calls.map((c) => c.slice(0, 2))).toEqual([['No longer available', 'This message request is no longer available.']]);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('its sender can still be blocked from the prompt that was open, without another word', async () => {
    const view = await open();
    await act(async () => { fireEvent.press(view.getByText('Block')); });
    await vanish(view);
    await choose(alerts, 'Block this person?', 'Block');
    expect(mockBlockUser).toHaveBeenCalledWith('stranger-1');
    expect(said(alerts)).toEqual(['Block this person?']);
  });

  it('a block that fails then is still said', async () => {
    mockBlockUser.mockResolvedValue({ ok: false, error: 'Failed to block user' });
    const view = await open();
    await act(async () => { fireEvent.press(view.getByText('Block')); });
    await vanish(view);
    await choose(alerts, 'Block this person?', 'Block');
    expect(said(alerts)).toEqual(['Block this person?', 'Could not block']);
  });

  it('its sender can still be reported from the prompt that was open', async () => {
    const view = await open();
    await act(async () => { fireEvent.press(view.getByText('Report')); });
    await vanish(view);
    await choose(alerts, 'Report this person', 'Harassment');
    expect(report).toHaveBeenCalledWith({ target_type: 'user', target_id: 'stranger-1', reason_code: 'harassment' });
    expect(said(alerts)).toEqual(['Report this person', 'Report submitted']);
  });

  it('a note that is being written stays, and is sent', async () => {
    report.mockResolvedValueOnce({ ok: false, error: undefined });
    const view = await open();
    await act(async () => { fireEvent.press(view.getByText('Report')); });
    await choose(alerts, 'Report this person', 'Something else');
    await act(async () => { fireEvent.changeText(view.getByLabelText('Tell us more (optional)'), ' He asked for money '); });
    await vanish(view);
    expect(view.getByLabelText('Tell us more (optional)').props.value).toBe(' He asked for money ');
    await act(async () => { fireEvent.press(view.getByLabelText('Submit Report')); });
    expect(view.getByLabelText('Tell us more (optional)').props.value).toBe(' He asked for money '); // it failed, so it is still there
    await act(async () => { fireEvent.press(view.getByLabelText('Submit Report')); });
    expect(report).toHaveBeenLastCalledWith({ target_type: 'user', target_id: 'stranger-1', reason_code: 'other', reason_detail: 'He asked for money' });
    expect(view.queryByLabelText('Tell us more (optional)')).toBeNull();
    expect(said(alerts)).toEqual(['Report this person', 'There was a problem', 'Report submitted']);
  });
});

describe('conversations the server could not check are missing in the list', () => {
  const NOTE = 'Some conversations could not be loaded.';
  const row = { id: 't1', threadType: 'direct', tripId: null, circleOwnerId: null, title: null, status: 'active', lastMessageAt: null, createdAt: '2026-09-01T00:00:00.000Z', mutedAt: null, archivedAt: null,
    otherMembers: [{ id: 'u2', handle: 'mira', name: null, avatarUrl: null }], lastMessagePreview: null, unreadCount: 0 };
  afterEach(() => { mockThreads.current = []; mockIncomplete = false; });

  it('says so above the conversations it has, and says nothing about a complete list', async () => {
    mockThreads.current = [row];
    mockIncomplete = true;
    const cut = await render(<TelegraphInboxScreen />);
    expect(cut.getByText(NOTE)).toBeTruthy();
    expect(cut.getByText('mira')).toBeTruthy();
    await cut.unmount();
    mockIncomplete = false;
    const whole = await render(<TelegraphInboxScreen />);
    expect(whole.queryByText(NOTE)).toBeNull();
  });

  it('with no row left to show it does not say that there is no conversation', async () => {
    const empty = await render(<TelegraphInboxScreen />);
    expect(empty.getByText('Find people')).toBeTruthy();
    await empty.unmount();
    mockIncomplete = true;
    const cut = await render(<TelegraphInboxScreen />);
    expect(cut.getByText(NOTE)).toBeTruthy();
    expect(cut.queryByText('Find people')).toBeNull();
  });
});

describe('words in the search field that match no conversation', () => {
  beforeEach(() => {
    mockThreads.current = [{
      id: 't1', threadType: 'direct', tripId: null, circleOwnerId: null, title: null, status: 'active',
      lastMessageAt: '2026-10-01T10:00:00.000Z', createdAt: '2026-09-01T00:00:00.000Z', mutedAt: null, archivedAt: null,
      otherMembers: [{ id: 'u2', handle: 'mira', name: null, avatarUrl: null }], lastMessagePreview: null, unreadCount: 0,
    }];
  });
  afterEach(() => { mockThreads.current = []; });
  const type = async (words: string) => {
    const r = await render(<TelegraphInboxScreen />);
    await act(async () => { fireEvent.changeText(r.getByPlaceholderText(/^Search/), words); });
    return r;
  };

  it('are named, and the inbox does not claim to be without conversations', async () => {
    const r = await type('tram ');
    expect(r.getByText('No conversation matches “tram”.')).toBeTruthy();
    expect(r.queryByText('Your Telegraph is quiet.')).toBeNull();
    expect(r.queryByText('Start Telegraph')).toBeNull();
  });
  it('a space typed after a name, or alone, still finds the conversation', async () => {
    for (const words of ['mira ', ' ']) {
      const r = await type(words);
      expect(r.getByText('mira')).toBeTruthy();
      await r.unmount();
    }
  });
  it('a message found in all chats says whose chat it is from, and opens that chat under its name', async () => {
    const found = (messageId: string, conversationId: string) => ({ messageId, conversationId, bucket: 'MESSAGES', senderId: 'u2', createdAt: '2026-10-01T10:00:00.000Z',
      snippet: 'meet at the tram', objectTitle: null, subtype: null, msgType: 'text', hasMedia: false } as const);
    const search = jest.spyOn(telegraphSearch, 'searchTelegraph').mockResolvedValue({ ok: true, result: { ...telegraphSearch.emptyResult('tram'), hits: [found('m1', 't1'), found('m2', 't9')] } });
    const r = await type('tram');
    await act(async () => { fireEvent.press(r.getByLabelText('Search messages for tram')); });
    expect((await r.findByTestId('telegraph-search-hit-from-m1'))).toHaveTextContent('mira');
    expect(r.queryByTestId('telegraph-search-hit-from-m2')).toBeNull();
    mockPush.mockClear();
    await act(async () => { fireEvent.press(r.getByTestId('telegraph-search-hit-m1')); });
    expect(mockPush).toHaveBeenCalledWith(expect.stringMatching(/^\/messages\/t1\?title=(%40)?mira&threadType=direct/));
    search.mockRestore();
  });
});
