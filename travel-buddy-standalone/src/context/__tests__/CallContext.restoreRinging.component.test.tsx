/**
 * Component test: incoming call still rings after a dropped connection.
 *
 * Scenario: the callee's SSE stream was down when the call started, so the
 * `call.incoming` realtime event was lost. When telegraphRealtime reconnects,
 * CallRealtimeBinding calls restoreActiveCall(), which finds the still-ringing
 * session via GET /api/calls/active and surfaces the incoming banner
 * (phase = incoming_ringing) — not silence.
 *
 * Covered cases:
 *  - reconnect (polling → open) + ringing session where viewer is callee →
 *    incoming banner presented with the caller's id
 *  - ringing session where viewer is the CALLER → no incoming banner
 *  - active session path unchanged (join + connect flow is not hijacked)
 *  - initial status emission alone (no reconnect) does NOT trigger a restore
 *
 * NOTE: render() must be awaited in this env (RNTL 14 + React 19 + jest-expo).
 */

import { changeSession } from './callOwnerFixture.ts';
import React from 'react';
import { Text, View } from 'react-native';
import { render, screen, act, waitFor } from '@testing-library/react-native';

// ── Service mocks ─────────────────────────────────────────────────────────────

const mockGetActiveCall = jest.fn();
const mockJoinCall = jest.fn();
const mockAcceptCall = jest.fn();

// NOTE: intentionally exhaustive — calls.ts imports the Supabase client at
// module level; spreading requireActual would execute that import chain.
jest.mock('../../services/calls.ts', () => ({
  startCall: jest.fn(),
  acceptCall: (...args: unknown[]) => mockAcceptCall(...args),
  declineCall: jest.fn(),
  endCall: jest.fn(),
  joinCall: (...args: unknown[]) => mockJoinCall(...args),
  leaveCall: jest.fn(),
  getActiveCall: (...args: unknown[]) => mockGetActiveCall(...args),
}));


// Controllable fake telegraphRealtime: tests drive status transitions.
type StatusListener = (s: string) => void;
const mockStatusListeners = new Set<StatusListener>();
let mockCurrentStatus = 'connecting';
function emitStatus(s: string) {
  mockCurrentStatus = s;
  for (const l of [...mockStatusListeners]) l(s);
}
// NOTE: intentionally exhaustive — the real singleton opens an XHR/SSE stream
// on subscribe; the test must drive status transitions deterministically.
jest.mock('../../services/telegraphRealtimeService.ts', () => ({
  telegraphRealtime: {
    subscribe: jest.fn(() => () => {}),
    onStatus: (l: StatusListener) => {
      mockStatusListeners.add(l);
      l(mockCurrentStatus);
      return () => { mockStatusListeners.delete(l); };
    },
    getStatus: () => mockCurrentStatus,
  },
}));

import { CallProvider, useCallActions, useCallState, type CallActions, type LiveKitBridge } from '../CallContext.tsx';
import { CallRealtimeBinding } from '../../components/calls/CallRealtimeBinding.tsx';

// ── Fixtures ─────────────────────────────────────────────────────────────────

const CALLER_ID = 'user-caller';
const CALLEE_ID = 'user-callee';

const ringingSession = {
  id: 'call-77',
  callType: 'voice',
  contextType: 'telegraph_dm',
  contextId: 'ctx-1',
  threadId: 'thread-9',
  startedBy: CALLER_ID,
  status: 'ringing',
  startedAt: new Date('2026-07-19T10:00:00Z').toISOString(),
  connectedAt: null,
  endedAt: null,
};

let actions: CallActions;
function Probe() {
  const s = useCallState();
  actions = useCallActions();
  return (
    <View>
      <Text testID="phase">{s.phase}</Text>
      <Text testID="error">{s.error ?? 'none'}</Text>
      <Text testID="incoming-call-id">{s.incoming?.callId ?? 'none'}</Text>
      <Text testID="incoming-caller-id">{s.incoming?.caller.id ?? 'none'}</Text>
      <Text testID="incoming-caller-name">{s.incoming?.caller.name ?? 'null'}</Text>
      <Text testID="incoming-caller-avatar">{s.incoming?.caller.avatarUrl ?? 'null'}</Text>
    </View>
  );
}

async function mountApp(bridge?: LiveKitBridge) {
  await render(
    <CallProvider bridge={bridge}>
      <CallRealtimeBinding />
      <Probe />
    </CallProvider>,
  );
}

/** Simulate a dropped connection that comes back: open → polling → open. */
async function reconnect() {
  await act(async () => { emitStatus('polling'); });
  await act(async () => { emitStatus('open'); });
  // restoreActiveCall is async fire-and-forget — let it settle.
  await act(async () => { await Promise.resolve(); });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockStatusListeners.clear();
  mockCurrentStatus = 'connecting';
  changeSession(CALLEE_ID);
  mockJoinCall.mockResolvedValue({ ok: false, data: null, error: 'nope' });
});

describe('what could not be checked is asked again', () => {
  const text = (id: string) => screen.getByTestId(id).props.children;
  const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('no answer to the question for an open call: asked again after a short wait, and the ringing call is shown; not without end', async () => {
    const none = { ok: false, data: null, error: 'degraded_unavailable' };
    mockGetActiveCall.mockResolvedValueOnce(none).mockResolvedValue({ ok: true, data: { session: ringingSession } });
    await mountApp();
    await reconnect();
    expect([text('phase'), mockGetActiveCall.mock.calls.length]).toEqual(['idle', 1]);
    await wait(2_000);
    expect([text('phase'), text('incoming-call-id')]).toEqual(['incoming_ringing', 'call-77']);
    await wait(60_000); // it stops ringing by itself
    mockGetActiveCall.mockClear();
    mockGetActiveCall.mockResolvedValue(none);
    await reconnect();
    await wait(60_000);
    expect([text('phase'), mockGetActiveCall.mock.calls.length]).toEqual(['idle', 4]);
  });

  it('another account signs in during the wait: the question is not asked again', async () => {
    mockGetActiveCall.mockResolvedValue({ ok: false, data: null, error: 'unavailable' });
    await mountApp();
    await reconnect();
    changeSession('somebody-else');
    await wait(60_000);
    expect(mockGetActiveCall).toHaveBeenCalledTimes(1);
  });

  it('an acceptance that could not be checked: the call still rings for the time that is left, and the next tap connects', async () => {
    const down = { ok: false, data: null, error: 'degraded_unavailable' };
    const connect = jest.fn().mockResolvedValue(undefined);
    const bridge = { connect, disconnect: jest.fn().mockResolvedValue(undefined), setSpeakerphone: jest.fn().mockResolvedValue(undefined) } as unknown as LiveKitBridge;
    mockGetActiveCall.mockResolvedValue({ ok: true, data: { session: ringingSession } });
    mockAcceptCall.mockResolvedValue(down);
    await mountApp(bridge);
    await reconnect();
    await wait(20_000);
    await act(async () => { expect(await actions.accept()).toBe(false); });
    expect([text('phase'), text('incoming-call-id'), text('error')]).toEqual(['incoming_ringing', 'call-77', 'We could not connect you right now. Tap to try again.']);
    mockAcceptCall.mockResolvedValue({ ok: true, data: { session: { ...ringingSession, status: 'active' }, livekitUrl: 'wss://x', token: 't' } });
    await act(async () => { expect(await actions.accept()).toBe(true); });
    expect([text('phase'), text('error'), connect.mock.calls.length]).toEqual(['connected', 'none', 1]);
    await act(async () => { actions.endLocallyWithNotice(null); });

    mockAcceptCall.mockResolvedValue(down);
    await reconnect();
    await wait(40_000);
    await act(async () => { await actions.accept(); });
    await wait(4_000);
    expect(text('phase')).toBe('incoming_ringing');
    await wait(1_500);
    expect(text('phase')).toBe('idle'); // 45 seconds in all, not 45 more
  });

  it('answered on another phone of the same person: this one stops ringing', async () => {
    mockGetActiveCall.mockResolvedValue({ ok: true, data: { session: ringingSession } });
    await mountApp();
    await reconnect();
    await act(async () => { actions.noteAccepted('another-call'); });
    expect(text('phase')).toBe('incoming_ringing');
    await act(async () => { actions.noteAccepted('call-77'); });
    expect([text('phase'), text('incoming-call-id'), text('error')]).toEqual(['idle', 'none', 'none']);
  });

  it('its own answer comes back as news: a running attempt is not thrown away for it', async () => {
    const bridge = { connect: jest.fn().mockResolvedValue(undefined), disconnect: jest.fn().mockResolvedValue(undefined), setSpeakerphone: jest.fn().mockResolvedValue(undefined) } as unknown as LiveKitBridge;
    mockGetActiveCall.mockResolvedValue({ ok: true, data: { session: ringingSession } });
    let answer!: (value: unknown) => void;
    mockAcceptCall.mockReturnValueOnce(new Promise((done) => { answer = done; }));
    await mountApp(bridge);
    await reconnect();
    let accepted!: Promise<boolean>;
    await act(async () => { accepted = actions.accept(); });
    await act(async () => { actions.noteAccepted('call-77'); });
    expect(text('phase')).toBe('incoming_ringing');
    await act(async () => { answer({ ok: true, data: { session: { ...ringingSession, status: 'active' }, livekitUrl: 'wss://x', token: 't' } }); expect(await accepted).toBe(true); });
    expect(text('phase')).toBe('connected');
    await act(async () => { actions.endLocallyWithNotice(null); });
  });

  it('a tap the server could not check has accepted nothing: answered on another phone after it, this one stops ringing', async () => {
    mockGetActiveCall.mockResolvedValue({ ok: true, data: { session: ringingSession } });
    mockAcceptCall.mockResolvedValue({ ok: false, data: null, error: 'degraded_unavailable' });
    await mountApp();
    await reconnect();
    await act(async () => { await actions.accept(); });
    expect(text('phase')).toBe('incoming_ringing');
    await act(async () => { actions.noteAccepted('call-77'); });
    expect([text('phase'), text('incoming-call-id'), text('error')]).toEqual(['idle', 'none', 'none']);
  });

  it('a refusal still ends the ringing', async () => {
    mockGetActiveCall.mockResolvedValue({ ok: true, data: { session: ringingSession } });
    mockAcceptCall.mockResolvedValue({ ok: false, data: null, error: 'messaging_not_permitted' });
    await mountApp();
    await reconnect();
    await act(async () => { await actions.accept(); });
    expect([text('phase'), text('error')]).toEqual(['idle', "This person can't receive calls right now."]);
  });
});

describe('incoming call survives an SSE reconnect', () => {
  it('callee reconnecting mid-ring sees the incoming banner, not silence', async () => {
    mockGetActiveCall.mockResolvedValue({ ok: true, data: { session: ringingSession } });
    await mountApp();
    expect(screen.getByTestId('phase').props.children).toBe('idle');

    await reconnect();

    await waitFor(() => {
      expect(screen.getByTestId('phase').props.children).toBe('incoming_ringing');
    });
    expect(screen.getByTestId('incoming-call-id').props.children).toBe('call-77');
    expect(screen.getByTestId('incoming-caller-id').props.children).toBe(CALLER_ID);
    // A ringing restore must never try to join the room before accept.
    expect(mockJoinCall).not.toHaveBeenCalled();
  });

  it('the restored banner shows the caller name and photo from the enriched response', async () => {
    mockGetActiveCall.mockResolvedValue({
      ok: true,
      data: {
        session: ringingSession,
        caller: { id: CALLER_ID, name: 'Sam Rivera', avatarUrl: 'https://cdn.test/sam.jpg', handle: 'wanderlust_sam' },
      },
    });
    await mountApp();

    await reconnect();

    await waitFor(() => {
      expect(screen.getByTestId('phase').props.children).toBe('incoming_ringing');
    });
    expect(screen.getByTestId('incoming-caller-name').props.children).toBe('Sam Rivera');
    expect(screen.getByTestId('incoming-caller-avatar').props.children).toBe('https://cdn.test/sam.jpg');
  });

  it('a response without a caller block still rings with a null-identity banner', async () => {
    mockGetActiveCall.mockResolvedValue({ ok: true, data: { session: ringingSession } });
    await mountApp();

    await reconnect();

    await waitFor(() => {
      expect(screen.getByTestId('phase').props.children).toBe('incoming_ringing');
    });
    expect(screen.getByTestId('incoming-caller-name').props.children).toBe('null');
    expect(screen.getByTestId('incoming-caller-avatar').props.children).toBe('null');
  });

  it('the caller of a ringing session does NOT get an incoming banner', async () => {
    changeSession(CALLER_ID);
    mockGetActiveCall.mockResolvedValue({ ok: true, data: { session: ringingSession } });
    await mountApp();

    await reconnect();

    expect(mockGetActiveCall).toHaveBeenCalled();
    expect(screen.getByTestId('phase').props.children).toBe('idle');
    expect(screen.getByTestId('incoming-call-id').props.children).toBe('none');
  });

  it('an active session still goes through the join/restore path', async () => {
    mockGetActiveCall.mockResolvedValue({
      ok: true,
      data: { session: { ...ringingSession, status: 'active' } },
    });
    await mountApp();

    await reconnect();

    await waitFor(() => { expect(mockJoinCall).toHaveBeenCalledWith('call-77'); });
    expect(screen.getByTestId('incoming-call-id').props.children).toBe('none');
  });

  it('the initial status emission alone does not trigger a restore', async () => {
    mockGetActiveCall.mockResolvedValue({ ok: true, data: { session: ringingSession } });
    mockCurrentStatus = 'open'; // already open when the binding mounts
    await mountApp();
    await act(async () => { await Promise.resolve(); });

    expect(mockGetActiveCall).not.toHaveBeenCalled();
    expect(screen.getByTestId('phase').props.children).toBe('idle');
  });
});
