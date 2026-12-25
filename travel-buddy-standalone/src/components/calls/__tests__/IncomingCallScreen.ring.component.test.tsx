/** The screen of an incoming call rings until the person has touched a button, or until the call is gone. */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

let ringing = 0;
const mockStart = jest.fn(() => { ringing++; let on = true; return () => { if (on) ringing--; on = false; }; });
// NOTE: intentionally exhaustive — the ring itself has its own test (lib/__tests__/ring.component.test.ts).
jest.mock('../../../lib/ring.ts', () => ({ startRinging: () => mockStart() }));

import { IncomingCallScreen } from '../IncomingCallScreen.tsx';
import type { IncomingCallInfo } from '../../../context/CallContext.tsx';

const call = (callId: string, callType: 'voice' | 'video' = 'voice'): IncomingCallInfo => ({
  callId, callType, contextType: 'telegraph_dm', threadId: 't1',
  caller: { id: 'u2', name: 'Alex Rivera', handle: null, avatarUrl: null },
});
const act1 = { voice: jest.fn(), video: jest.fn(), decline: jest.fn() };
const view = (info: IncomingCallInfo | null) => (
  <IncomingCallScreen info={info} visible={!!info} onAcceptVoice={act1.voice} onAcceptVideo={act1.video} onDecline={act1.decline} />
);

it('rings while the call waits, once, and stops with the first touch, with the call and with the app', async () => {
  const { rerender, unmount } = await render(view(null));
  expect(mockStart).not.toHaveBeenCalled();

  await rerender(view(call('c1')));
  expect(ringing).toBe(1);
  await rerender(view({ ...call('c1') }));
  expect(mockStart).toHaveBeenCalledTimes(1); // the same call does not start again

  await fireEvent.press(screen.getByLabelText('Accept'));
  expect([ringing, act1.voice.mock.calls.length]).toEqual([0, 1]);
  await rerender(view({ ...call('c1') })); // no connection: the screen stays and says so
  expect(ringing).toBe(0);

  await rerender(view(call('c2', 'video')));
  expect(ringing).toBe(1);
  await fireEvent.press(screen.getByLabelText('Accept with video'));
  expect([ringing, act1.video.mock.calls.length]).toEqual([0, 1]);

  await rerender(view(call('c3')));
  await fireEvent.press(screen.getByLabelText('Decline'));
  expect([ringing, act1.decline.mock.calls.length]).toEqual([0, 1]);

  await rerender(view(call('c4')));
  expect(ringing).toBe(1);
  await rerender(view(null)); // the caller has hung up
  expect(ringing).toBe(0);

  await rerender(view(call('c5')));
  expect(ringing).toBe(1);
  await act(async () => { await unmount(); });
  expect(ringing).toBe(0);
});
