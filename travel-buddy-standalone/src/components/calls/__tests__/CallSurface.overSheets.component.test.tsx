/**
 * A call while a sheet is open on an iPhone: the ringing and the running call have to be there at once and can be
 * answered and ended, whatever kind of call it is. Played are the call itself and the phone (iphoneSheets.tsx).
 */
import React from 'react';
import { Modal, Text } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { MOVE_MS, phone, wait } from '../../__tests__/iphoneSheets.tsx';
import { CallSurface } from '../CallSurface.tsx';

// NOTE: intentional stub — sheets as an iPhone shows them.
jest.mock('react-native/Libraries/Modal/Modal', () => ({ __esModule: true, default: require('../../__tests__/iphoneSheets.tsx').IphoneModal }));
jest.mock('react-native-screens', () => ({ ...jest.requireActual('react-native-screens'), FullWindowOverlay: require('../../__tests__/iphoneSheets.tsx').IphoneLayer }));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }) }));
const mockActions = { decline: jest.fn(async () => {}), hangUp: jest.fn(async () => {}), restoreActiveCall: jest.fn(async () => {}) };
let mockState: Record<string, unknown>;
// NOTE: intentional stub — the call is played; the real context needs a phone line.
jest.mock('../../../context/CallContext.tsx', () => ({ useCallState: () => mockState, useCallActions: () => mockActions }));
// NOTE: intentional stub — only the login is read.
jest.mock('../../../context/SessionContext.tsx', () => ({ useSession: () => ({ isAuthed: true, userId: 'me', sessionRevision: 1 }) }));

const idle = { phase: 'idle', session: null, incoming: null, peer: null, minimized: false, micMuted: false, cameraOn: false, speakerOn: false, elapsedSec: 0, error: null, participants: [], participantCount: 0, activeSpeakerIds: [] };
const running = (callType: string, contextType: string) => ({ ...idle, phase: 'connected', peer: { name: 'Alex' }, session: { callType, contextType } });
const Page = () => <><Modal visible><Text>Comments</Text></Modal><CallSurface /></>;
const pressLabel = (label: string) => act(async () => { fireEvent.press(screen.getByLabelText(label)); });

beforeEach(async () => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  phone.reset();
  mockState = idle;
  await render(<Page />);
  await wait(MOVE_MS + 50);
});
afterEach(async () => {
  await cleanup();
  jest.useRealTimers();
});

it.each([
  ['a ringing call', { ...idle, phase: 'incoming_ringing', incoming: { callId: 'c', callType: 'voice', contextType: 'telegraph_dm', threadId: 't', caller: { id: 'a', name: 'Alex', handle: null, avatarUrl: null } } }, 'Decline', 'decline'],
  ['a running call', running('voice', 'telegraph_dm'), 'End call', 'hangUp'],
  ['a crew call', running('group_voice', 'trip'), 'End call', 'hangUp'],
  ['a voice room', running('group_voice', 'event'), 'End call', 'hangUp'],
] as const)('%s comes up at once over the open sheet, and leaves it open', async (_what, state, button, action) => {
  mockState = state;
  await screen.rerender(<Page />);
  await pressLabel(button);
  expect(mockActions[action]).toHaveBeenCalledTimes(1);
  mockState = idle;
  await screen.rerender(<Page />);
  await wait(MOVE_MS + 50);
  expect([screen.queryByLabelText(button) !== null, phone.page.up?.state, phone.frozen]).toEqual([false, 'open', false]);
});
