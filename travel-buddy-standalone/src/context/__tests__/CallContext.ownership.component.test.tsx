import { changeSession } from './callOwnerFixture.ts';
import React from 'react';
import { act, renderHook } from '@testing-library/react-native';
import { CallProvider, useCallActions, useCallState } from '../CallContext.tsx';
import * as calls from '../../services/calls.ts';
import { emitObservedAuthEvent, observedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';

// NOTE: Controlled signaling responses allow the server, native connection,
// account changes and user controls to complete in different orders.
jest.mock('../../services/calls.ts', () => ({
  startCall: jest.fn(), startGroupCall: jest.fn(), joinCall: jest.fn(),
  getActiveCall: jest.fn(), getCall: jest.fn(), leaveCall: jest.fn(), endCall: jest.fn(),
  acceptCall: jest.fn(), declineCall: jest.fn(), setHandRaised: jest.fn(),
  muteParticipant: jest.fn(), removeParticipant: jest.fn(), setParticipantRole: jest.fn(),
}));
const api = jest.mocked(calls);
const direct = { threadId: 't', contextType: 'telegraph_dm', calleeId: 'peer', callType: 'voice' } as const;
const session = {
  id: 'e', callType: 'group_voice', contextType: 'event', contextId: 'event-one',
  threadId: null, startedBy: 'host', status: 'active', startedAt: 'now', connectedAt: 'now', endedAt: null,
} as const;
const grant = { session, token: 'fixture', livekitUrl: 'wss://test', role: 'listener', canPublishAudio: false };
const outgoing = { ...session, ...direct, startedBy: 'me', id: 'd', status: 'ringing' } as const;
const ok = <T,>(data: T) => ({ ok: true, data });
function deferred<T>() {
  let resolve!: (x: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
async function setup() {
  jest.resetAllMocks();
  api.getCall.mockResolvedValue(ok({ session, participants: [] }));
  api.joinCall.mockResolvedValue(ok(grant));
  api.getActiveCall.mockResolvedValue(ok({ session }));
  api.startCall.mockResolvedValue(ok({ session: outgoing, token: 'direct', livekitUrl: 'wss://test' }));
  api.endCall.mockResolvedValue(ok({ status: 'ended' as const }));
  api.leaveCall.mockResolvedValue(ok({ status: 'active' as const }));
  const bridge = {
    connect: jest.fn(async () => {}), disconnect: jest.fn(async () => {}),
    setMicEnabled: jest.fn(async () => {}), setCameraEnabled: jest.fn(async () => {}),
    setSpeakerphone: jest.fn(async () => {}), flipCamera: jest.fn(async () => {}),
  };
  const { result, unmount } = await renderHook(() => ({ actions: useCallActions(), state: useCallState() }),
    { wrapper: ({ children }) => <CallProvider bridge={bridge}>{children}</CallProvider> });
  return { bridge, result, unmount, join: () => result.current.actions.joinEventRoom({ callId: 'e' }) };
}

it.each(['other', 'me', null])('rejects a delayed grant across authentication change to %s', async uid => {
  const { bridge, join, result } = await setup();
  const request = deferred<calls.CallResult<calls.CallJoinGrant>>();
  api.joinCall.mockReturnValueOnce(request.promise);
  await act(async () => {
    const joined = join();
    changeSession(uid);
    request.resolve(ok(grant));
    expect(await joined).toBe(false);
  });
  expect(bridge.connect).not.toHaveBeenCalled();
  expect(api.leaveCall).not.toHaveBeenCalled();
  expect(result.current.state.phase).toBe('idle');
});

it('holds one start while waiting for the grant, and ignores an earlier restore', async () => {
  const { bridge, join, result } = await setup();
  const request = deferred<calls.CallResult<{ session: calls.CallSessionDto }>>();
  api.getActiveCall.mockReturnValueOnce(request.promise);
  await act(async () => {
    const restoring = result.current.actions.restoreActiveCall();
    const first = join();
    const second = join();
    request.resolve(ok({ session }));
    await restoring;
    expect(await first).toBe(true);
    expect(await second).toBe(false);
  });
  expect(api.joinCall).toHaveBeenCalledTimes(1);
  expect(bridge.connect).toHaveBeenCalledTimes(1);
});

it('keeps the call on token refresh but clears media and identity on a replacement session', async () => {
  const { bridge, result, join } = await setup();
  await act(async () => { await join(); });
  await act(async () => { emitObservedAuthEvent('TOKEN_REFRESHED', observedOwnerSession('me', 'initial')); });
  expect(result.current.state.phase).toBe('connected');
  expect(bridge.disconnect).not.toHaveBeenCalled();
  await act(async () => { changeSession('me'); });
  expect(bridge.disconnect).toHaveBeenCalledTimes(1);
  expect(result.current.state.session).toBeNull();
  expect(result.current.state.myRole).toBeNull();
  expect(api.leaveCall).not.toHaveBeenCalled();
});

it('disconnects at unmount', async () => {
  const { bridge, unmount, join } = await setup();
  await act(async () => { await join(); });
  await unmount();
  expect(bridge.disconnect).toHaveBeenCalledTimes(1);
});

it('leaves only the local participant on failed group connection', async () => {
  const { bridge, join } = await setup();
  bridge.connect.mockRejectedValueOnce(new Error('failure'));
  await act(async () => { expect(await join()).toBe(false); });
  expect(api.leaveCall).toHaveBeenCalledTimes(1);
  expect(api.endCall).not.toHaveBeenCalled();
});

it('restores event listeners receive-only and refuses an unmute', async () => {
  const { bridge, result } = await setup();
  await act(async () => { await result.current.actions.restoreActiveCall(); });
  expect(result.current.state).toMatchObject({ phase: 'connected', minimized: true, micMuted: true, myRole: 'listener' });
  expect(bridge.connect).toHaveBeenCalledWith(expect.objectContaining({ microphoneEnabled: false }));
  await act(async () => { await result.current.actions.toggleMute(); });
  expect(bridge.setMicEnabled).not.toHaveBeenCalledWith(true);
  expect(result.current.state.micMuted).toBe(true);
});

it('rejects the wrong room before using the media grant', async () => {
  const { bridge, join } = await setup();
  api.joinCall.mockResolvedValueOnce(ok({ ...grant, session: { ...session, id: 'different' } }));
  await act(async () => { expect(await join()).toBe(false); });
  expect(bridge.connect).not.toHaveBeenCalled();
});

it('cannot resurrect a removed room when connection resolves late', async () => {
  const { bridge, result, join } = await setup();
  const waiting = deferred<void>();
  bridge.connect.mockReturnValueOnce(waiting.promise);
  await act(async () => {
    const joined = join();
    await Promise.resolve();
    expect(bridge.connect).toHaveBeenCalled();
    result.current.actions.noteRemovedFromRoom('e');
    waiting.resolve();
    expect(await joined).toBe(false);
  });
  expect(result.current.state.phase).toBe('idle');
  expect(api.getCall).not.toHaveBeenCalled();
});

it('preserves early peer acceptance while direct media connects', async () => {
  const { bridge, result } = await setup();
  const waiting = deferred<void>();
  bridge.connect.mockReturnValueOnce(waiting.promise);
  await act(async () => {
    const started = result.current.actions.startDirectCall(direct);
    await Promise.resolve();
    result.current.actions.noteAccepted('d');
    waiting.resolve();
    expect(await started).toBe(true);
  });
  expect(result.current.state.phase).toBe('connected');
});

it('does not accept a dismissed banner after a permission prompt', async () => {
  const { result } = await setup();
  await act(async () => result.current.actions.presentIncomingCall({
    ...direct, callId: 'i', caller: { id: 'peer', name: null, handle: null, avatarUrl: null },
  }));
  const stale = result.current.actions;
  await act(async () => result.current.actions.dismissIncoming());
  await act(async () => { expect(await stale.accept()).toBe(false); });
  expect(api.acceptCall).not.toHaveBeenCalled();
});

it('a duplicate start into an already answered call does not ring again', async () => {
  const { result } = await setup();
  api.startCall.mockResolvedValueOnce(ok({ session: { ...outgoing, status: 'active' as const }, token: 'direct', livekitUrl: 'wss://test' }));
  await act(async () => { await result.current.actions.startDirectCall(direct); });
  expect(result.current.state.phase).toBe('connected');
});

it('turns a promotion into a muted speaker and ignores an older demotion response', async () => {
  const { bridge, result, join } = await setup();
  await act(async () => { await join(); });
  const waiting = deferred<calls.CallResult<calls.CallJoinGrant>>();
  api.joinCall.mockReturnValueOnce(waiting.promise).mockResolvedValueOnce(ok({ ...grant, role: 'speaker', canPublishAudio: true }));
  await act(async () => {
    result.current.actions.noteRoleChanged('e', 'me', 'listener');
    result.current.actions.noteRoleChanged('e', 'me', 'speaker');
  });
  await act(async () => { waiting.resolve(ok(grant)); });
  expect(result.current.state).toMatchObject({ myRole: 'speaker', micMuted: true });
  expect(bridge.connect).toHaveBeenCalledTimes(2);
  expect(bridge.connect).toHaveBeenLastCalledWith(expect.objectContaining({ microphoneEnabled: false }));
  await act(async () => { await result.current.actions.toggleMute(); });
  expect(bridge.setMicEnabled).toHaveBeenCalledWith(true);
  await act(async () => { result.current.actions.noteRoleChanged('e', 'me', 'listener'); });
  expect(result.current.state).toMatchObject({ myRole: 'listener', micMuted: true });
});

it('ignores stale roster data after a more recent access refusal', async () => {
  const { bridge, result, join } = await setup();
  const waiting = deferred<Awaited<ReturnType<typeof calls.getCall>>>();
  api.getCall.mockReturnValueOnce(waiting.promise);
  await act(async () => { await join(); });
  api.getCall.mockResolvedValueOnce({ ok: false, data: null, error: 'not_event_eligible' });
  await act(async () => { result.current.actions.noteRoomUpdated('e'); });
  await act(async () => { waiting.resolve(ok({ session, participants: [{
    userId: 'other', name: 'private', status: 'joined', role: 'host', avatarUrl: null, handle: null, joinedAt: null, leftAt: null,
  }] })); });
  expect(result.current.state).toMatchObject({ participants: [], phase: 'idle', session: null });
  expect(bridge.disconnect).toHaveBeenCalledTimes(1);
});

it('stops local media before a delayed leave reply and protects a subsequent call', async () => {
  const { bridge, result, join } = await setup();
  await act(async () => { await join(); });
  const waiting = deferred<Awaited<ReturnType<typeof calls.leaveCall>>>();
  api.leaveCall.mockReturnValueOnce(waiting.promise);
  await act(async () => {
    const leaving = result.current.actions.hangUp();
    expect(bridge.disconnect).toHaveBeenCalledTimes(1);
    expect(await result.current.actions.startDirectCall(direct)).toBe(true);
    waiting.resolve(ok({ status: 'active' as const }));
    await leaving;
  });
  expect(result.current.state.session?.id).toBe('d');
});

it('requires an end receipt and ignores a late acknowledgment after joining another room', async () => {
  const { result, join, bridge } = await setup();
  api.joinCall.mockResolvedValueOnce(ok({ ...grant, role: 'host', canPublishAudio: true }));
  await act(async () => { await join(); });
  api.endCall.mockResolvedValueOnce({ ok: false, data: null, error: 'unavailable' });
  await act(async () => { await result.current.actions.endEventRoom(); });
  expect(result.current.state.phase).toBe('connected');
  expect(result.current.state.error).toMatch(/confirm/);
  expect(bridge.disconnect).not.toHaveBeenCalled();
  const delayed = deferred<Awaited<ReturnType<typeof calls.endCall>>>();
  api.endCall.mockReturnValueOnce(delayed.promise);
  const host = result.current.actions;
  await act(async () => {
    const ending = host.endEventRoom();
    await host.endEventRoom();
    expect(api.endCall).toHaveBeenCalledTimes(2);
    await host.hangUp();
    await host.startDirectCall(direct);
    delayed.resolve(ok({ status: 'ended' as const }));
    await ending;
    await host.hangUp();
  });
  expect(result.current.state.session?.id).toBe('d');
  expect(bridge.disconnect).toHaveBeenCalledTimes(1);
});

it('accepts one matching hand receipt at a time and ignores stale controls after reentry', async () => {
  const { result, join } = await setup();
  await act(async () => { await join(); });
  const old = result.current.actions;
  const waiting = deferred<Awaited<ReturnType<typeof calls.setHandRaised>>>();
  api.setHandRaised.mockReturnValue(waiting.promise);
  await act(async () => { void old.setHandRaised(true); void old.setHandRaised(true); });
  expect(api.setHandRaised).toHaveBeenCalledTimes(1);
  expect(result.current.state.handRaised).toBe(false);
  await act(async () => { waiting.resolve(ok({ ok:true, handRaised:false })); });
  expect(result.current.state.handRaised).toBe(false);
  expect(result.current.state.error).toMatch(/confirm/);
  api.setHandRaised.mockResolvedValue(ok({ ok:true, handRaised:true }));
  await act(async () => { await result.current.actions.setHandRaised(true); });
  expect(result.current.state.handRaised).toBe(true);
  await act(async () => { await result.current.actions.hangUp(); await join(); });
  await act(async () => { await old.setHandRaised(true); });
  expect(api.setHandRaised).toHaveBeenCalledTimes(2);
  expect(result.current.state.handRaised).toBe(false);
});

it('restores a raised hand from the current joined listener row, then clears it with the roster', async () => {
  const { result, join } = await setup();
  const me = { userId:'me', name:null, handle:null, avatarUrl:null, joinedAt:'now', leftAt:null,
    role:'listener', status:'joined', handRaisedAt:'2026-07-19T00:00:00.000Z' };
  api.getCall.mockResolvedValueOnce(ok({session, participants:[me]}));
  await act(async () => { await join(); });
  expect(result.current.state.handRaised).toBe(true);
  await act(async () => { result.current.actions.noteRoomUpdated('e'); });
  expect(result.current.state.handRaised).toBe(false);
});

it('binds participant controls to the original room attempt and current roster, including same-room reentry', async () => {
  const {result, join} = await setup();
  const row = {userId:'p', role:'listener', status:'joined', name:null, handle:null, avatarUrl:null, joinedAt:'now', leftAt:null};
  api.joinCall.mockResolvedValue(ok({...grant, role:'host', canPublishAudio:true}));
  api.getCall.mockResolvedValue(ok({session, participants:[row]}));
  await act(async () => { await join(); });
  const old = result.current.actions;
  await act(async () => { await old.hangUp(); await join(); });
  await act(async () => { await old.moderateParticipant(row, 'remove'); await old.endEventRoom(); });
  expect(api.removeParticipant).not.toHaveBeenCalled();
  expect(api.endCall).not.toHaveBeenCalled();
  api.getCall.mockResolvedValueOnce(ok({session, participants:[{...row,role:'speaker'}]}));
  await act(async () => { result.current.actions.noteRoomUpdated('e'); });
  await act(async () => { await result.current.actions.moderateParticipant(row,'speaker'); });
  expect(api.setParticipantRole).not.toHaveBeenCalled();
});

it('waits for moderation confirmation and keeps the room open on failure', async () => {
  const {result, join} = await setup();
  const row = {userId:'p', role:'speaker', status:'joined', name:null, handle:null, avatarUrl:null, joinedAt:'now', leftAt:null};
  api.joinCall.mockResolvedValue(ok({...grant, role:'cohost', canPublishAudio:true}));
  api.getCall.mockResolvedValue(ok({session, participants:[row]}));
  await act(async () => { await join(); });
  const wait = deferred<Awaited<ReturnType<typeof calls.muteParticipant>>>();
  api.muteParticipant.mockReturnValue(wait.promise);
  await act(async () => {
    void result.current.actions.moderateParticipant(row, 'mute');
    void result.current.actions.moderateParticipant(row, 'remove');
  });
  expect(api.muteParticipant).toHaveBeenCalledTimes(1);
  expect(api.removeParticipant).not.toHaveBeenCalled();
  await act(async () => { wait.resolve({ok:false,data:null,error:'media_unconfirmed'}); });
  expect(result.current.state.error).toMatch(/confirm/);
  expect(result.current.state.phase).toBe('connected');
  api.setParticipantRole.mockResolvedValueOnce(ok({ok:true,role:'speaker'}));
  await act(async () => { await result.current.actions.moderateParticipant(row, 'listener'); });
  expect(api.setParticipantRole).toHaveBeenCalledWith('e', 'p', 'listener');
  expect(result.current.state.error).toMatch(/confirm/);
});

it('leaves only the connection that failed or is still on screen, including same-room reentry', async () => {
  const { bridge, join, result } = await setup();
  const one = 'a0000000-0000-4000-8000-000000000001';
  const two = 'a0000000-0000-4000-8000-000000000002';
  const three = 'a0000000-0000-4000-8000-000000000003';
  api.joinCall.mockResolvedValueOnce(ok({...grant,joinId:one})).mockResolvedValueOnce(ok({...grant,joinId:two}))
    .mockResolvedValueOnce(ok({...grant,joinId:three}));
  bridge.connect.mockRejectedValueOnce(new Error('offline'));
  await act(async () => { expect(await join()).toBe(false); });
  expect(api.leaveCall).toHaveBeenCalledWith('e',one);
  await act(async () => { expect(await join()).toBe(true); });
  const previous = result.current.actions;
  await act(async () => { await previous.hangUp(); expect(await join()).toBe(true); });
  await act(async () => { await previous.hangUp(); });
  expect(result.current.state.phase).toBe('connected');
  expect(api.leaveCall).toHaveBeenLastCalledWith('e',two);
  await act(async () => { await result.current.actions.hangUp(); });
  expect(api.leaveCall.mock.calls).toEqual([['e',one],['e',two],['e',three]]);
});

it('refuses a malformed connection ID without falling back to a legacy leave', async () => {
  const {bridge,join} = await setup();
  api.joinCall.mockResolvedValueOnce(ok({...grant,joinId:'bad'}));
  await act(async () => { expect(await join()).toBe(false); });
  expect(bridge.connect).not.toHaveBeenCalled();
  expect(api.leaveCall).not.toHaveBeenCalled();
});

it('leaves the speaker grant when the roster shows a demotion whose event was missed', async () => {
  const { bridge, join, result } = await setup();
  const me = {userId:'me', role:'speaker', status:'joined', name:null, handle:null, avatarUrl:null, joinedAt:'now', leftAt:null};
  api.joinCall.mockResolvedValueOnce(ok({...grant, role:'speaker', canPublishAudio:true}));
  api.getCall.mockResolvedValue(ok({session, participants:[me]}));
  await act(async () => { await join(); });
  await act(async () => { result.current.actions.noteRoomUpdated('e'); });
  expect(api.joinCall).toHaveBeenCalledTimes(1);
  api.getCall.mockResolvedValue(ok({session, participants:[{...me, role:'listener'}]}));
  await act(async () => { result.current.actions.noteRoomUpdated('e'); });
  expect(bridge.disconnect).toHaveBeenCalledTimes(1);
  expect(api.joinCall).toHaveBeenCalledTimes(2);
  expect(result.current.state.myRole).toBe('listener');
  bridge.setMicEnabled.mockClear();
  await act(async () => { await result.current.actions.toggleMute(); });
  expect(bridge.setMicEnabled).not.toHaveBeenCalledWith(true);
  // The roster and the new grant agree, so the next read changes nothing.
  await act(async () => { result.current.actions.noteRoomUpdated('e'); });
  expect(api.joinCall).toHaveBeenCalledTimes(2);
});

it('offers an unconfirmed removal again after the person has left the roster', async () => {
  const { join, result } = await setup();
  const row = {userId:'p', role:'listener', status:'joined', name:'Pat', handle:null, avatarUrl:null, joinedAt:'now', leftAt:null};
  api.joinCall.mockResolvedValue(ok({...grant, role:'host', canPublishAudio:true}));
  api.getCall.mockResolvedValue(ok({session, participants:[row]}));
  await act(async () => { await join(); });
  api.removeParticipant.mockResolvedValueOnce({ok:false, data:null, error:'media_unconfirmed'}).mockResolvedValueOnce(ok({ok:true}));
  api.getCall.mockResolvedValue(ok({session, participants:[{...row, status:'removed'}]}));
  await act(async () => { await result.current.actions.moderateParticipant(row, 'remove'); });
  expect(result.current.state.participants).toEqual([]);
  expect(result.current.state.removalsToRetry).toEqual([row]);
  // Only the removal can be repeated for somebody who is no longer in the room.
  await act(async () => { await result.current.actions.moderateParticipant(row, 'speaker'); });
  expect(api.setParticipantRole).not.toHaveBeenCalled();
  await act(async () => { await result.current.actions.moderateParticipant(row, 'remove'); });
  expect(api.removeParticipant).toHaveBeenCalledTimes(2);
  expect(result.current.state.removalsToRetry).toEqual([]);
});

it('keeps both disconnect retries when two people leave before media confirms', async () => {
  const { join, result } = await setup();
  const pat = { userId: 'p', role: 'listener', status: 'joined', name: 'Pat', handle: null,
    avatarUrl: null, joinedAt: 'now', leftAt: null } as const;
  const sam = { ...pat, userId: 's', name: 'Sam' };
  api.joinCall.mockResolvedValue(ok({ ...grant, role: 'host', canPublishAudio: true }));
  api.getCall.mockResolvedValue(ok({ session, participants: [pat, sam] }));
  await act(async () => { await join(); });
  const uncertain = { ok: false, data: null, error: 'media_unconfirmed' };
  api.removeParticipant.mockResolvedValueOnce(uncertain).mockResolvedValueOnce(uncertain)
    .mockResolvedValueOnce(ok({ ok: true })).mockResolvedValueOnce(ok({ ok: true }));
  const remove = (row: typeof pat | typeof sam) =>
    act(async () => { await result.current.actions.moderateParticipant(row, 'remove'); });
  api.getCall.mockResolvedValue(ok({ session, participants: [sam] }));
  await remove(pat);
  api.getCall.mockResolvedValue(ok({ session, participants: [] }));
  await remove(sam);
  await remove(pat);
  await remove(sam);
  expect(api.removeParticipant.mock.calls.map((args: unknown[]) => args[1])).toEqual(['p', 's', 'p', 's']);
});
