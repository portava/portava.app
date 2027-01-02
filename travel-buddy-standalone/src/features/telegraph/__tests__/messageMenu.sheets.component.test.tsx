/**
 * Reporting a message from its menu in the REAL chat page. On an iPhone the report form has to come up over the open
 * menu, both have to leave together once it is sent, and the menu of the next message has to open as before.
 *
 * Played are the session, the network and the phone itself (iphoneSheets.tsx).
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { MOVE_MS, phone, wait } from '../../../components/__tests__/iphoneSheets.tsx';
import TelegraphThread from '../../../../app/messages/[id].tsx';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';
import { reportMessage } from '../../../services/messaging.ts';

// NOTE: intentional stub — sheets as an iPhone shows them.
jest.mock('react-native/Libraries/Modal/Modal', () => ({ __esModule: true, default: require('../../../components/__tests__/iphoneSheets.tsx').IphoneModal }));
const mockParams = { id: 'thread' }, mockSession = { isAuthed: true, userId: 'viewer', sessionRevision: 1 }, mockNoop = () => {};
const mockMessages = ['Cheap tickets here', 'Send me your code'].map((body, i) => ({ id: `msg-${i}`, senderId: 'other', threadId: 'thread', createdAt: `2026-01-05T15:0${i}:00Z`, msgType: 'text', body }));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), useLocalSearchParams: () => mockParams,
  useFocusEffect: (effect: () => void) => require('react').useEffect(effect, [effect]),
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
}));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 36, bottom: 34, left: 0, right: 0 }) }));
jest.mock('../../../lib/supabase.ts', () => {
  const stub = require('../../../services/__tests__/observedAuthStub.ts');
  stub.supabase.auth.getUser = async () => ({ data: { user: null } });
  return stub;
});
// NOTE: intentional provider stubs for the mounted route.
jest.mock('../../../context/SessionContext', () => ({ useSession: () => mockSession }));
// NOTE: intentional provider stub; no call is made here.
jest.mock('../../../context/CallContext', () => ({ useCallState: () => ({ phase: 'idle' }), useCallActions: () => ({ startDirectCall: jest.fn() }) }));
jest.mock('../../../context/BlockedIdsContext', () => ({ ...jest.requireActual('../../../context/BlockedIdsContext'), useBlockedIds: () => ({ blockedIds: new Set(), blockerIds: new Set() }) }));
jest.mock('../conversation/conversationProjection.ts', () => ({ ...jest.requireActual('../conversation/conversationProjection.ts'), fetchConversationProjection: jest.fn(async () => null) }));
jest.mock('../sharedContext/api.ts', () => ({ ...jest.requireActual('../sharedContext/api.ts'), fetchConversationHeader: jest.fn(async () => ({ ok: false, error: 'offline' })) }));
jest.mock('../../../hooks/useMessaging', () => ({
  ...jest.requireActual('../../../hooks/useMessaging'),
  useThreadMessages: () => ({ messages: mockMessages, send: jest.fn(), translationRetryState: () => undefined, sending: false, reload: mockNoop, checkOlder: mockNoop, notifyTyping: mockNoop, typingUserIds: [] }),
  useLanguageSettings: () => ({}), useOutgoingRequestStatus: jest.fn(() => ({ pending: false })),
}));
jest.mock('../../../services/messaging.ts', () => ({ ...jest.requireActual('../../../services/messaging.ts'), reportMessage: jest.fn(async () => ({ ok: true, data: { ok: true } })) }));
const mockSaving: { ends: (value: unknown) => void } = { ends: () => {} };
jest.mock('../memory/memoryApi.ts', () => ({ ...jest.requireActual('../memory/memoryApi.ts'), saveMessageAsMemoryDraft: () => new Promise(resolve => { mockSaving.ends = resolve; }) }));

/** Only what is drawn in a sheet that is really on the screen is found. */
const menu = () => screen.queryByLabelText('Close message actions') !== null;
const form = () => screen.queryByTestId('telegraph-message-report') !== null;
const now = () => [menu(), form(), phone.page.up?.state ?? 'none', phone.frozen];
const pressId = (id: string) => act(async () => { fireEvent.press(screen.getByTestId(id)); });
const pressLabel = (label: string) => act(async () => { fireEvent.press(screen.getByLabelText(label)); });
const hold = async (words: string) => { await act(async () => { fireEvent(screen.getAllByText(words)[0]!, 'longPress'); }); await wait(MOVE_MS + 50); };

beforeEach(async () => {
  jest.useFakeTimers();
  phone.reset();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  setDiscoveryViewerFromSession('viewer');
  seedObservedOwnerSession('viewer', 'session');
  await render(<TelegraphThread />);
  await wait(100);
});
afterEach(async () => {
  await cleanup();
  await jest.runOnlyPendingTimersAsync();
  jest.useRealTimers();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  jest.restoreAllMocks();
});

it('the report form comes up over the menu, is sent, and both leave; the next menu opens without it', async () => {
  await hold('Cheap tickets here');
  await pressLabel('Report');
  await wait(MOVE_MS + 50);
  expect(now()).toEqual([true, true, 'open', false]);
  await pressId('telegraph-message-report-reason-spam');
  await pressId('telegraph-message-report-submit');
  expect(jest.mocked(reportMessage).mock.calls).toEqual([['msg-0', 'Spam or scam', 'spam']]);
  await act(async () => { fireEvent.press(screen.getByText('Done')); });
  await wait(3 * MOVE_MS);
  expect(now()).toEqual([false, false, 'none', false]);
  await hold('Send me your code');
  await wait(MOVE_MS + 50);
  expect(now()).toEqual([true, false, 'open', false]);
});

it('while the message is being saved to Memory no report form comes up, and the page takes touches after the answer', async () => {
  await hold('Cheap tickets here');
  await pressId('telegraph-save-to-memory');
  await pressLabel('Report');
  await wait(200);
  await act(async () => { mockSaving.ends({ ok: false, message: 'Try again later.' }); });
  await wait(3 * MOVE_MS);
  expect(jest.mocked(Alert.alert).mock.calls).toEqual([['Not saved', 'Try again later.']]);
  expect(now()).toEqual([false, false, 'none', false]);
});
