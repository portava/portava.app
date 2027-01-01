/**
 * WP-08 / TEL-F03 — withdrawing a pending message request, as the SCREEN shows it.
 *
 * Evidence level: PARENT RENDERING. This suite mounts the real conversation
 * screen (app/messages/[id].tsx) with the real useOutgoingRequestStatus hook,
 * the real owner observer and the real CancelRequestButton. Only the two
 * network calls are replaced, by a small in-test server:
 *   - getOutgoingRequestStatus  → reads `server.pending` at the moment it answers;
 *   - cancelMessageRequest      → held until the test releases it.
 * Assertions read what the banner renders (its text, Retry, the Cancel control
 * and its state), never the button's callbacks. Button-callback evidence lives
 * in cancelRequestButton.component.test.tsx.
 */
import React from 'react';
import { render, fireEvent, act } from '@testing-library/react-native';
import { Alert, AppState, type AppStateStatus } from 'react-native';
import TelegraphThread from '../../../../app/messages/[id].tsx';
import { fetchConversationHeader } from '../sharedContext/api.ts';
import { telegraphRealtime, type TelegraphEvent } from '../../../services/telegraphRealtimeService.ts';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import {
  seedObservedOwnerSession, disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession,
} from '../../../services/__tests__/observedOwnerSessionFixture.ts';

const mockSession = { isAuthed: true, userId: 'viewer' as string | null, sessionRevision: 1 };
const mockNoop = () => {};
const mockRead = jest.fn();
const mockCancel = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), useLocalSearchParams: () => ({ id: 'thread' }),
  useFocusEffect: (effect: () => void) => require('react').useEffect(effect, [effect]),
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 36, bottom: 34, left: 0, right: 0 }),
}));
// NOTE: intentional SDK transport stub. Keep session changes observable to the real owner checks.
jest.mock('../../../lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: {
    getUser: async () => ({ data: { user: null } }),
    getSession: async () => ({ data: { session: null } }),
    listeners, onAuthStateChange: (listener: unknown) => {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  } } };
});
// NOTE: intentional provider stubs for the mounted route.
jest.mock('../../../context/SessionContext', () => ({ useSession: () => mockSession }));
jest.mock('../../../context/CallContext', () => ({
  useCallState: () => ({ phase: 'idle' }), useCallActions: () => ({ startDirectCall: jest.fn() }),
}));
jest.mock('../conversation/conversationProjection.ts', () => ({
  ...jest.requireActual('../conversation/conversationProjection.ts'),
  fetchConversationProjection: jest.fn(async () => null),
}));
jest.mock('../sharedContext/api.ts', () => ({
  ...jest.requireActual('../sharedContext/api.ts'), fetchConversationHeader: jest.fn(),
}));
// The thread body is out of scope; the request-status hook stays REAL.
jest.mock('../../../hooks/useMessaging', () => ({
  ...jest.requireActual('../../../hooks/useMessaging'),
  useThreadMessages: () => ({ messages: [], send: jest.fn(), translationRetryState: () => undefined, sending: false, reload: mockNoop, checkOlder: mockNoop, notifyTyping: mockNoop, typingUserIds: [] }),
  useLanguageSettings: () => ({}),
}));
// Only the two calls this flow makes go to the in-test server.
jest.mock('../../../services/messaging.ts', () => ({
  ...jest.requireActual('../../../services/messaging.ts'),
  getOutgoingRequestStatus: (...a: unknown[]) => mockRead(...a),
  cancelMessageRequest: (...a: unknown[]) => mockCancel(...a),
}));

/** The in-test server: the one request between viewer and `other`, if any is pending. */
const server = { pending: 'req-7' as string | null };
const status = () => ({ ok: true, data: server.pending ? { pending: true, requestId: server.pending } : { pending: false, requestId: null } });
function hold() {
  let resolve!: (value?: unknown) => void;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}
/** The next status read answers only when released, with the server state AT that moment. */
function holdRead() {
  const gate = hold();
  mockRead.mockImplementationOnce(() => gate.promise.then(status));
  return gate;
}
async function release(gate: ReturnType<typeof hold>, value?: unknown) {
  await act(async () => { gate.resolve(value); });
}

const realtime = new Set<(e: TelegraphEvent) => void>();
const foreground = new Set<(s: AppStateStatus) => void>();
let alert: jest.SpyInstance;
beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  server.pending = 'req-7';
  mockSession.userId = 'viewer';
  mockSession.sessionRevision = 1;
  setDiscoveryViewerFromSession('viewer');
  seedObservedOwnerSession('viewer', 'session');
  jest.mocked(fetchConversationHeader).mockReset().mockResolvedValue({ ok: true, data: {
    threadId: 'thread', threadType: 'direct', availabilityEnabled: false,
    participants: [{ userId: 'other', availability: { enabled: false, state: null, intents: [], expiresAt: null },
      safePresence: null, identity: { name: 'Jo', handle: 'jo', avatarUrl: null } }],
  } } as never);
  mockRead.mockReset().mockImplementation(async () => status());
  // Unless a test holds its answer, cancel behaves like the server: it commits
  // a pending request (compare-and-swap) and refuses anything else.
  mockCancel.mockReset().mockImplementation(async (id: string) => {
    if (server.pending !== id) return { ok: false, data: null, errorKind: 'invalid_payload', message: 'Request is already cancelled' };
    server.pending = null;
    return { ok: true, data: { status: 'cancelled', requestId: id } };
  });
  realtime.clear();
  foreground.clear();
  jest.spyOn(telegraphRealtime, 'subscribe').mockImplementation((listener) => {
    realtime.add(listener);
    return () => { realtime.delete(listener); };
  });
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, listener: (s: AppStateStatus) => void) => {
    foreground.add(listener);
    return { remove: () => { foreground.delete(listener); } };
  }) as never);
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  appState('active');
});
afterEach(() => {
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  jest.useRealTimers();
  jest.restoreAllMocks();
});

type View = Awaited<ReturnType<typeof render>>;
const WAITING = /^Waiting for reply\. Your message is in their requests\.$/;
const READ_FAILED = 'Could not check message requests. Try again.';
/** What the banner shows, as text a reviewer can compare with `server.pending`. */
function banner(view: View) {
  const control = view.queryByTestId('telegraph-cancel-request');
  return {
    waiting: !!view.queryByText(WAITING),
    checking: !!view.queryByText('Checking request status…'),
    readFailed: !!view.queryByText(READ_FAILED),
    retry: !!view.queryByRole('button', { name: 'Retry' }),
    cancel: !control ? 'absent' : control.props.accessibilityState?.disabled ? 'pending' : 'offered',
  };
}
const NO_BANNER = { waiting: false, checking: false, readFailed: false, retry: false, cancel: 'absent' };
const WAITING_WITH_CANCEL = { waiting: true, checking: false, readFailed: false, retry: false, cancel: 'offered' };
const WAITING_PENDING = { ...WAITING_WITH_CANCEL, cancel: 'pending' };
const titles = () => alert.mock.calls.map((c) => c[0]);

async function mount() {
  const view = await render(<TelegraphThread />);
  await act(async () => {});
  expect(mockRead).toHaveBeenLastCalledWith('other');
  expect(banner(view)).toEqual(WAITING_WITH_CANCEL);
  return view;
}
/**
 * The user taps Cancel again while the status reread is out, and confirms any
 * prompt that appears. Returns how many prompts that produced.
 */
async function tapCancelAgain(view: View) {
  const before = alert.mock.calls.length;
  await fireEvent.press(view.getByTestId('telegraph-cancel-request'));
  if (alert.mock.calls.length > before) await pressPrompt(before, 'Cancel request');
  return alert.mock.calls.length - before;
}
/** Taps Cancel and confirms the newest prompt, awaiting what the confirmation starts. */
async function confirmCancel(view: View) {
  const before = alert.mock.calls.length;
  await fireEvent.press(view.getByTestId('telegraph-cancel-request'));
  expect(alert.mock.calls.length).toBe(before + 1);
  await pressPrompt(before, 'Cancel request');
}
async function pressPrompt(index: number, text: string) {
  const [title, , buttons] = alert.mock.calls[index]!;
  expect(title).toBe('Cancel request?');
  await act(async () => { (buttons as { text: string; onPress: () => void }[]).find((b) => b.text === text)!.onPress(); });
}
async function emit(type: TelegraphEvent['type']) {
  await act(async () => { for (const listener of [...realtime]) listener({ type, ts: 'now' }); });
}
async function comeToForeground() {
  await act(async () => { for (const listener of [...foreground]) listener('active'); });
}

/** AppState.currentState is what the poll reads; the listeners above are what a transition fires. */
function appState(next: AppStateStatus) {
  Object.defineProperty(AppState, 'currentState', { configurable: true, writable: true, value: next });
}
const POLL_MS = 7_000;
async function pass(ms = POLL_MS) {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
}

async function withdrawnElsewhere(requestId: string) {
  await act(async () => {
    for (const listener of [...realtime]) listener({ type: 'request.cancelled', payload: { requestId }, ts: 'now' });
  });
}

describe('sender withdrawal across sessions', () => {
  it('rechecks an earlier session’s commit in the newer session without using its old response', async () => {
    const view = await mount();
    const reply = hold();
    mockCancel.mockReturnValueOnce(reply.promise);
    await confirmCancel(view);
    await act(async () => {
      emitObservedAuthEvent('SIGNED_OUT', null);
      emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('viewer', 'next-session'));
    });
    mockSession.sessionRevision++;
    await view.rerender(<TelegraphThread />);
    expect(banner(view)).toEqual(WAITING_WITH_CANCEL);
    const reads = mockRead.mock.calls.length;
    server.pending = null;
    await withdrawnElsewhere('req-7');
    expect(mockRead).toHaveBeenCalledTimes(reads + 1);
    expect(banner(view)).toEqual(NO_BANNER);
    await release(reply, { ok: true, data: { status: 'cancelled', requestId: 'req-7' } });
    expect(mockRead).toHaveBeenCalledTimes(reads + 1);
    expect(mockCancel).toHaveBeenCalledTimes(1);
    expect(titles()).toEqual(['Cancel request?']);
  });

  it('ignores unrelated or malformed signals and reads the new request once for duplicate delivery', async () => {
    const view = await mount();
    const reads = mockRead.mock.calls.length;
    await withdrawnElsewhere('req-other');
    await emit('request.cancelled');
    expect(mockRead).toHaveBeenCalledTimes(reads);
    const next = holdRead();
    await withdrawnElsewhere('req-7');
    await withdrawnElsewhere('req-7');
    expect(mockRead).toHaveBeenCalledTimes(reads + 1);
    expect(banner(view)).toEqual(WAITING_PENDING);
    server.pending = 'req-8';
    await release(next);
    await withdrawnElsewhere('req-7');
    expect(mockRead).toHaveBeenCalledTimes(reads + 1);
    await confirmCancel(view);
    expect(mockCancel.mock.calls).toEqual([['req-8']]);
  });

  it.each([true, false])('shares one reread between local confirmation and the event, event first %s', async eventFirst => {
    const view = await mount();
    const reply = hold();
    mockCancel.mockReturnValueOnce(reply.promise);
    await confirmCancel(view);
    const reads = mockRead.mock.calls.length;
    const next = holdRead();
    const confirmed = () => release(reply, { ok: true, data: { status: 'cancelled', requestId: 'req-7' } });
    server.pending = null;
    if (eventFirst) await withdrawnElsewhere('req-7');
    await confirmed();
    if (!eventFirst) await withdrawnElsewhere('req-7');
    expect(mockRead).toHaveBeenCalledTimes(reads + 1);
    expect(banner(view)).toEqual(WAITING_PENDING);
    await release(next);
    expect(banner(view)).toEqual(NO_BANNER);
    expect(mockCancel).toHaveBeenCalledTimes(1);
  });

  it('catches up after missing the event while offline and discards a late pre-commit read', async () => {
    const view = await mount();
    const old = hold();
    mockRead.mockReturnValueOnce(old.promise);
    const snapshot = status();
    await comeToForeground();
    server.pending = null;
    await emit('stream.resumed');
    expect(banner(view)).toEqual(NO_BANNER);
    await release(old, snapshot);
    expect(banner(view)).toEqual(NO_BANNER);
    expect(mockCancel).not.toHaveBeenCalled();
  });

  it('rechecks a cancellation that overtakes the first read and leaves failures recoverable', async () => {
    const old = hold();
    const snapshot = status();
    mockRead.mockReturnValueOnce(old.promise);
    const view = await render(<TelegraphThread />);
    server.pending = null;
    mockRead.mockResolvedValueOnce({ ok: false, errorKind: 'db_error' });
    await withdrawnElsewhere('req-7');
    await release(old, snapshot);
    expect(view.queryByTestId('telegraph-cancel-request')).toBeNull();
    await fireEvent.press(view.getByText('Retry'));
    expect(banner(view)).toEqual(NO_BANNER);
    expect(mockCancel).not.toHaveBeenCalled();
  });
});

describe('a committed withdrawal whose event was never sent', () => {
  it('clears the banner while the stream stays open, then stops asking', async () => {
    const view = await mount();
    server.pending = null; // another session's writer commits and dies before publishing
    await pass(POLL_MS - 1);
    expect(banner(view)).toEqual(WAITING_WITH_CANCEL);
    await pass(1);
    expect(banner(view)).toEqual(NO_BANNER);
    const reads = mockRead.mock.calls.length;
    // The event turning up late, twice, finds nothing left to do.
    await withdrawnElsewhere('req-7');
    await withdrawnElsewhere('req-7');
    await pass(POLL_MS * 3);
    expect(mockRead).toHaveBeenCalledTimes(reads);
    expect(mockCancel).not.toHaveBeenCalled();
  });

  it('an unchanged answer neither disables Cancel nor retires an open prompt', async () => {
    const view = await mount();
    await fireEvent.press(view.getByTestId('telegraph-cancel-request'));
    const poll = holdRead();
    await pass();
    expect(mockRead).toHaveBeenCalledTimes(2);
    expect(banner(view)).toEqual(WAITING_WITH_CANCEL);
    await release(poll);
    await pressPrompt(0, 'Cancel request');
    expect(mockCancel.mock.calls).toEqual([['req-7']]);
    expect(titles()).toEqual(['Cancel request?']);
    expect(banner(view)).toEqual(NO_BANNER);
  });

  it('a slow poll is not stacked, and cannot undo a newer read', async () => {
    const view = await mount();
    const old = hold();
    const snapshot = status();
    mockRead.mockReturnValueOnce(old.promise);
    await pass(POLL_MS * 3);
    expect(mockRead).toHaveBeenCalledTimes(2);
    server.pending = null;
    await emit('stream.resumed');
    expect(banner(view)).toEqual(NO_BANNER);
    await release(old, snapshot);
    expect(banner(view)).toEqual(NO_BANNER);
  });

  it('a failed poll keeps the last answer and the next one recovers', async () => {
    const view = await mount();
    server.pending = null;
    mockRead.mockResolvedValueOnce({ ok: false, data: null, errorKind: 'network_unreachable' });
    await pass();
    expect(banner(view)).toEqual(WAITING_WITH_CANCEL);
    await pass();
    expect(banner(view)).toEqual(NO_BANNER);
  });

  it.each(['unauthenticated', 'forbidden'])('a poll refused as %s withdraws the request and stops', async (errorKind) => {
    const view = await mount();
    mockRead.mockResolvedValue({ ok: false, data: null, errorKind });
    await pass();
    expect(banner(view)).toEqual({ waiting: false, checking: false, readFailed: true, retry: true, cancel: 'absent' });
    await pass(POLL_MS * 3);
    expect(mockRead).toHaveBeenCalledTimes(2);
  });

  for (const recovery of ['foreground', 'stream']) {
    it.each(['unauthenticated', 'forbidden'])('rechecks %s on ' + recovery + ' and resumes polling only after success', async errorKind => {
      const view = await mount();
      mockRead.mockResolvedValueOnce({ ok: false, data: null, errorKind });
      await pass();
      expect(banner(view).readFailed).toBe(true);
      await emit('request.accepted');
      await emit('access.revoked');
      expect(mockRead).toHaveBeenCalledTimes(2);
      if (recovery === 'foreground') await comeToForeground();
      else await emit('stream.resumed');
      expect(mockRead).toHaveBeenCalledTimes(3);
      expect(banner(view)).toEqual(WAITING_WITH_CANCEL);
      server.pending = null;
      await pass();
      expect(banner(view)).toEqual(NO_BANNER);
    });
  }

  it('a revocation during a poll discards the old session’s answer', async () => {
    const view = await mount();
    const poll = holdRead();
    await pass();
    mockRead.mockResolvedValue({ ok: false, data: null, errorKind: 'unauthenticated' });
    await emit('access.revoked');
    await release(poll);
    expect(view.queryByTestId('telegraph-cancel-request')).toBeNull();
    expect(view.queryByText(WAITING)).toBeNull();
  });

  it('does not poll in the background or after the screen closes', async () => {
    const view = await mount();
    appState('background');
    await pass(POLL_MS * 3);
    expect(mockRead).toHaveBeenCalledTimes(1);
    appState('active');
    await pass();
    expect(mockRead).toHaveBeenCalledTimes(2);
    await view.unmount();
    await pass(POLL_MS * 3);
    expect(mockRead).toHaveBeenCalledTimes(2);
  });
});

describe('the waiting banner after a withdrawal (parent rendering)', () => {
  it('stays pending through the cancellation AND the status reread, then clears because the server says so', async () => {
    const view = await mount();
    const reply = hold();
    mockCancel.mockReturnValueOnce(reply.promise);
    await confirmCancel(view);
    expect(mockCancel.mock.calls).toEqual([['req-7']]);
    expect(banner(view)).toEqual(WAITING_PENDING);

    server.pending = null; // the cancellation commits
    const reread = holdRead();
    await release(reply, { ok: true, data: { status: 'cancelled', requestId: 'req-7' } });
    expect(mockRead).toHaveBeenCalledTimes(2);
    // The reply alone changes nothing on screen: the banner still shows the last
    // authoritative read, and must not re-offer Cancel while the reread is out.
    expect(await tapCancelAgain(view)).toBe(0);
    expect(mockCancel).toHaveBeenCalledTimes(1);
    expect(titles()).toEqual(['Cancel request?']);
    expect(banner(view)).toEqual(WAITING_PENDING);

    await release(reread);
    expect(banner(view)).toEqual(NO_BANNER);
    expect(mockCancel).toHaveBeenCalledTimes(1);
    expect(titles()).toEqual(['Cancel request?']);
  });

  it('a superseded status read cannot offer another cancellation during the foreground refresh', async () => {
    const view = await mount();
    const first = holdRead();
    await confirmCancel(view);
    expect(mockRead).toHaveBeenCalledTimes(2);
    expect(banner(view)).toEqual(WAITING_PENDING);
    const current = holdRead();
    await comeToForeground();
    expect(mockRead).toHaveBeenCalledTimes(3);
    await release(first);
    expect(banner(view)).toEqual(WAITING_PENDING);
    expect(await tapCancelAgain(view)).toBe(0);
    await release(current);
    expect(banner(view)).toEqual(NO_BANNER);
    expect(mockCancel.mock.calls).toEqual([['req-7']]);
  });

  it('a prior promise cannot clear the lock for a new request when the latest refresh wins', async () => {
    const view = await mount();
    const first = holdRead();
    await confirmCancel(view);
    server.pending = 'req-8';
    await comeToForeground();
    expect(banner(view)).toEqual(WAITING_WITH_CANCEL);
    const current = holdRead();
    await confirmCancel(view);
    await release(first);
    expect(banner(view)).toEqual(WAITING_PENDING);
    expect(await tapCancelAgain(view)).toBe(0);
    await release(current);
    expect(banner(view)).toEqual(NO_BANNER);
    expect(mockCancel.mock.calls).toEqual([['req-7'], ['req-8']]);
  });

  it('retires a prompt if a foreground check starts before confirmation', async () => {
    const view = await mount();
    await fireEvent.press(view.getByTestId('telegraph-cancel-request'));
    const current = holdRead();
    await comeToForeground();
    expect(banner(view)).toEqual(WAITING_PENDING);
    await pressPrompt(0, 'Cancel request');
    expect(mockCancel).not.toHaveBeenCalled();
    expect(titles()).toEqual(['Cancel request?', 'Check request status']);
    expect(alert.mock.calls[1]?.[1]).toContain('No cancellation was sent');
    await release(current);
    expect(banner(view)).toEqual(WAITING_WITH_CANCEL);
    await pressPrompt(0, 'Cancel request');
    expect(mockCancel).not.toHaveBeenCalled();
    expect(titles()).toEqual(['Cancel request?', 'Check request status']);
    await confirmCancel(view);
    expect(mockCancel).toHaveBeenCalledTimes(1);
    expect(banner(view)).toEqual(NO_BANNER);
  });

  it('explains a retired confirmation after the same request finished refreshing', async () => {
    const view = await mount();
    await fireEvent.press(view.getByTestId('telegraph-cancel-request'));
    const current = holdRead();
    await comeToForeground();
    await release(current);
    expect(banner(view)).toEqual(WAITING_WITH_CANCEL);
    await pressPrompt(0, 'Cancel request');
    expect(titles()).toEqual(['Cancel request?', 'Check request status']);
    expect(mockCancel).not.toHaveBeenCalled();
  });

  it('never explains an outdated prompt in a different session', async () => {
    const view = await mount();
    await fireEvent.press(view.getByTestId('telegraph-cancel-request'));
    const current = holdRead();
    await comeToForeground();
    await act(async () => { emitObservedAuthEvent('SIGNED_OUT', null); setDiscoveryViewerFromSession(null); });
    await pressPrompt(0, 'Cancel request');
    await release(current);
    expect(mockCancel).not.toHaveBeenCalled();
    expect(titles()).toEqual(['Cancel request?']);
  });

  it('confirming the same prompt twice sends one cancellation and one reread', async () => {
    const view = await mount();
    const reply = hold();
    mockCancel.mockReturnValueOnce(reply.promise);
    await confirmCancel(view);
    await pressPrompt(0, 'Cancel request');
    server.pending = null;
    await release(reply, { ok: true, data: { status: 'cancelled', requestId: 'req-7' } });
    await pressPrompt(0, 'Cancel request');
    expect(mockCancel).toHaveBeenCalledTimes(1);
    expect(mockRead).toHaveBeenCalledTimes(2);
    expect(banner(view)).toEqual(NO_BANNER);
  });

  it('a committed cancellation whose reply is lost is rechecked, and the banner follows the server', async () => {
    const view = await mount();
    const reply = hold();
    mockCancel.mockReturnValueOnce(reply.promise);
    await confirmCancel(view);
    server.pending = null; // committed; the answer never arrives
    const reread = holdRead();
    await release(reply, { ok: false, data: null, errorKind: 'network_unreachable' });
    expect(titles()).toEqual(['Cancel request?', 'Cancellation not confirmed']);
    // "Check the latest request status before trying again" — so the screen must
    // not offer the retry before that status is back.
    expect(await tapCancelAgain(view)).toBe(0);
    expect(mockCancel).toHaveBeenCalledTimes(1);
    expect(banner(view)).toEqual(WAITING_PENDING);
    await release(reread);
    expect(banner(view)).toEqual(NO_BANNER);
    expect(mockCancel).toHaveBeenCalledTimes(1);
    expect(mockRead).toHaveBeenCalledTimes(2);
    expect(titles()).toEqual(['Cancel request?', 'Cancellation not confirmed']);
  });

  it.each([
    ['committed', null, NO_BANNER],
    ['not committed', 'req-7', WAITING_WITH_CANCEL],
  ])('a failed status reread withholds Cancel until an explicit refresh shows the %s state', async (_label, after, final) => {
    const view = await mount();
    mockCancel.mockResolvedValueOnce({ ok: false, data: null, errorKind: 'network_unreachable' });
    server.pending = after;
    mockRead.mockResolvedValueOnce({ ok: false, data: null, errorKind: 'network_unreachable' });
    await confirmCancel(view);
    expect(mockRead).toHaveBeenCalledTimes(2);
    expect(banner(view)).toEqual({ waiting: false, checking: false, readFailed: true, retry: true, cancel: 'absent' });

    // RNTL awaits the promise the Retry handler returns (the screen's reread),
    // so this press returns once the explicit refresh has been applied.
    await fireEvent.press(view.getByRole('button', { name: 'Retry' }));
    expect(mockRead).toHaveBeenCalledTimes(3);
    expect(banner(view)).toEqual(final);
    expect(mockCancel).toHaveBeenCalledTimes(1);
    expect(titles()).toEqual(['Cancel request?', 'Cancellation not confirmed']);
  });
});

describe('a held cancellation while the world moves on (parent rendering)', () => {
  it('the request changes: the newer request is shown idle and the old answer touches nothing', async () => {
    const view = await mount();
    const reply = hold();
    mockCancel.mockReturnValueOnce(reply.promise);
    await confirmCancel(view);
    server.pending = 'req-8'; // a different pending request is now the one on file
    await comeToForeground();
    expect(mockRead).toHaveBeenCalledTimes(2);
    expect(banner(view)).toEqual(WAITING_WITH_CANCEL);

    await release(reply, { ok: true, data: { status: 'cancelled', requestId: 'req-7' } });
    expect(mockRead).toHaveBeenCalledTimes(2);
    expect(titles()).toEqual(['Cancel request?']);
    expect(banner(view)).toEqual(WAITING_WITH_CANCEL);

    mockCancel.mockResolvedValueOnce({ ok: true, data: { status: 'cancelled', requestId: 'req-8' } });
    server.pending = null;
    await confirmCancel(view);
    expect(mockCancel.mock.calls).toEqual([['req-7'], ['req-8']]);
    expect(banner(view)).toEqual(NO_BANNER);
  });

  it.each([
    ['after', null, NO_BANNER],
    ['before', 'req-7', WAITING_WITH_CANCEL],
  ])('the same account signs out and back in (newer read %s the commit): the old answer is not applied', async (_label, seenByNewSession, final) => {
    const view = await mount();
    const reply = hold();
    mockCancel.mockReturnValueOnce(reply.promise);
    await confirmCancel(view);

    await act(async () => { emitObservedAuthEvent('SIGNED_OUT', null); setDiscoveryViewerFromSession(null); });
    mockSession.userId = null;
    mockSession.sessionRevision++;
    await view.rerender(<TelegraphThread />);
    expect(view.queryByTestId('telegraph-cancel-request')).toBeNull();

    server.pending = seenByNewSession;
    await act(async () => {
      setDiscoveryViewerFromSession('viewer');
      emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('viewer', 'session-2'));
    });
    mockSession.userId = 'viewer';
    mockSession.sessionRevision++;
    await view.rerender(<TelegraphThread />);
    await act(async () => {});
    const readsByNewSession = mockRead.mock.calls.length;
    expect(banner(view)).toEqual(final);

    server.pending = null; // whatever the order, the cancellation has committed by now
    await release(reply, { ok: true, data: { status: 'cancelled', requestId: 'req-7' } });
    expect(mockRead).toHaveBeenCalledTimes(readsByNewSession);
    expect(titles()).toEqual(['Cancel request?']);
    expect(banner(view)).toEqual(final);
    if (final.cancel === 'offered') {
      // The newer session only knows its own read. Its next confirmed intent is
      // one mutation; the server refuses it without naming anyone, and the
      // reread that follows brings the banner to the server's state.
      await confirmCancel(view);
      expect(mockCancel.mock.calls).toEqual([['req-7'], ['req-7']]);
      expect(titles()).toEqual(['Cancel request?', 'Cancel request?', 'Request closed']);
      expect(banner(view)).toEqual(NO_BANNER);
    }
  });

  it.each([
    ['realtime reread first', true],
    ['answer first', false],
  ])('the recipient accepts (%s): the banner ends with the server and no recipient decision is invented', async (_label, eventFirst) => {
    const view = await mount();
    const reply = hold();
    mockCancel.mockReturnValueOnce(reply.promise);
    await confirmCancel(view);
    server.pending = null; // their accept wins the compare-and-swap
    const answer = { ok: false, data: null, errorKind: 'invalid_payload', message: 'Request is no longer pending' };
    if (eventFirst) {
      await emit('request.accepted');
      expect(banner(view)).toEqual(NO_BANNER);
      await release(reply, answer);
      expect(titles()).toEqual(['Cancel request?', 'Request closed']); // silence here looked like a cancellation that worked
      expect(mockRead).toHaveBeenCalledTimes(2);
    } else {
      await release(reply, answer);
      expect(titles()).toEqual(['Cancel request?', 'Request closed']);
      expect(banner(view)).toEqual(NO_BANNER);
      await emit('request.accepted');
      expect(mockRead).toHaveBeenCalledTimes(3);
    }
    expect(titles()).not.toContain('Already answered');
    expect(banner(view)).toEqual(NO_BANNER);
    expect(mockCancel).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['on this page', false, ['Cancel request?', 'Already accepted']],
    ['unless the page has closed', true, ['Cancel request?']],
  ])('their acceptance takes the banner away while the cancellation is on its way: "Already accepted" is said %s', async (_label, leaves, said) => {
    const view = await mount();
    const reply = hold();
    mockCancel.mockReturnValueOnce(reply.promise);
    await confirmCancel(view);
    server.pending = null;
    await emit('request.accepted');
    expect(banner(view)).toEqual(NO_BANNER);
    if (leaves) await view.unmount();
    await release(reply, { ok: false, data: null, errorKind: 'invalid_payload', message: 'Request is already accepted', reason: 'already_accepted' });
    expect(titles()).toEqual(said);
    expect(mockRead).toHaveBeenCalledTimes(2);
    expect(mockCancel).toHaveBeenCalledTimes(1);
  });
});
