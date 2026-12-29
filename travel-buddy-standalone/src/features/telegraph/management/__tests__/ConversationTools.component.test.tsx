import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ConversationTools } from '../ConversationTools.tsx';
import * as api from '../../../../services/messaging.ts';
import { recordSuggestionSelection } from '../../../../platform/input-assistance/services/selectionRecorder.ts';
import { useInputAssistance } from '../../../../platform/input-assistance/hooks/useInputAssistance.ts';
import { router } from 'expo-router';
import { fetchCarryForwardPage } from '../carryForwardApi.ts';

let mockCurrent = true;
let mockUserId = 'me';
const mockOwner = { ownerId: 'me', sessionId: 'session', isCurrent: () => mockCurrent, invalidate: () => {} };
// NOTE: intentionally isolated boundary; the real auth, native storage, routing or API module would start side effects outside this controlled fixture.
jest.mock('../../../../services/messagingOwnerRequest.ts', () => ({ captureMessagingOwnerRequest: () => mockOwner }));
jest.mock('../../../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: mockUserId }) }));
jest.mock('../../../../services/discoveryViewerScope.ts', () => ({ ...jest.requireActual('../../../../services/discoveryViewerScope.ts'), currentDiscoveryScope: () => ({ viewer: 'u:me', revision: 1 }) }));
jest.mock('../../../../platform/input-assistance/services/selectionRecorder.ts', () => ({ ...jest.requireActual('../../../../platform/input-assistance/services/selectionRecorder.ts'), recordSuggestionSelection: jest.fn() }));
jest.mock('../../../../platform/input-assistance/hooks/useInputAssistance.ts', () => ({ ...jest.requireActual('../../../../platform/input-assistance/hooks/useInputAssistance.ts'), useInputAssistance: jest.fn() }));
// NOTE: intentionally isolated boundary; the real auth, native storage, routing or API module would start side effects outside this controlled fixture.
jest.mock('../../../../services/messaging.ts', () => ({ getMyThreads: jest.fn(), getThreadControls: jest.fn(), formConversationGroup: jest.fn(), forwardThreadMessage: jest.fn(), updateMessageContentCapability: jest.fn(), updateThreadControls: jest.fn(), moderateThreadMember: jest.fn() }));
jest.mock('../carryForwardApi.ts', () => ({ fetchCarryForwardPage: jest.fn() }));
jest.mock('expo-router', () => ({ useFocusEffect: (callback: () => void) => require('react').useEffect(callback, [callback]), router: { back: jest.fn(), replace: jest.fn() } }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
const thread = { id: 'source', threadType: 'direct', title: 'Original', otherMembers: [{ id: 'peer', name: 'Peer' }] };
const settings = { threadId: 'source', isHost: true, mutedUntil: null, controls: { slowModeSeconds: 0, postingPolicy: 'everyone', mediaPolicy: 'everyone', linkPolicy: 'everyone' } };
beforeEach(() => {
  jest.clearAllMocks(); jest.mocked(fetchCarryForwardPage).mockResolvedValue({ items: [], next: null }); mockCurrent = true; mockUserId = 'me';
  jest.mocked(api.getMyThreads).mockResolvedValue({ ok: true, data: { threads: [thread as any, { ...thread, id: 'target', title: 'Destination' } as any] } });
  jest.mocked(api.getThreadControls).mockResolvedValue({ ok: true, data: settings as any });
  jest.mocked(useInputAssistance).mockImplementation((opts) => ({ suggestions: opts.enabled && opts.text ? [{ entityType: 'user', entityId: 'new', label: 'New traveler' }] : [], loading: false, unavailable: false } as any));
});
it('creates a separate group only with explicitly selected people and never transmits direct history', async () => {
  jest.mocked(api.formConversationGroup).mockResolvedValue({ ok: true, data: { threadId: 'new-group', threadType: 'group', historyFrom: 'formation', memberUserIds: ['me', 'peer', 'new'] } });
  await render(<ConversationTools threadId="source" mode="add" />);
  await waitFor(() => expect(screen.getByLabelText('Search people')).toBeTruthy());
  await fireEvent.changeText(screen.getByLabelText('Search people'), 'new');
  expect(useInputAssistance).toHaveBeenLastCalledWith(expect.objectContaining({ fieldId: 'telegraph.recipient', context: 'telegraph_recipient', text: 'new', enabled: true }));
  await waitFor(() => expect(screen.getByText('Add New traveler')).toBeTruthy());
  expect(recordSuggestionSelection).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Add New traveler'));
  expect(recordSuggestionSelection).toHaveBeenCalledTimes(1);
  expect(recordSuggestionSelection).toHaveBeenCalledWith(expect.objectContaining({ entityId: 'new', entityType: 'user' }),
    expect.objectContaining({ query: expect.any(String) }));
  await fireEvent.press(screen.getByText('Create group'));
  await waitFor(() => expect(api.formConversationGroup).toHaveBeenCalledWith('source', { userIds: ['new'], title: undefined, requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) }, mockOwner));
  expect(router.replace).toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({ id: 'new-group', threadType: 'group' }) }));
});
it.each([
  ['the bare handle in the place of the name', { label: 'lab_ana', subtitle: '@lab_ana' }, '@lab_ana'],
  ['a name that is shown', { label: 'Ana Real', subtitle: '@lab_ana' }, 'Ana Real'],
  ['nothing at all', { label: '' }, 'traveler'],
])('a person to add, %s: one way to say them, before and after the choice', async (_what, sent, said) => {
  jest.mocked(useInputAssistance).mockImplementation((opts) => ({ suggestions: opts.enabled && opts.text ? [{ entityType: 'user', entityId: 'new', ...sent }] : [], loading: false, unavailable: false } as any));
  await render(<ConversationTools threadId="source" mode="add" />);
  await waitFor(() => expect(screen.getByLabelText('Search people')).toBeTruthy());
  await fireEvent.changeText(screen.getByLabelText('Search people'), 'new');
  await waitFor(() => expect(screen.getByText(`Add ${said}`)).toBeTruthy());
  await fireEvent.press(screen.getByText(`Add ${said}`));
  expect(screen.getByText(`Remove ${said}`)).toBeTruthy();
});
it('shows forwarding refusal and stays on the picker', async () => {
  jest.mocked(api.forwardThreadMessage).mockResolvedValue({ ok: false, data: null, message: 'The author does not allow forwarding.' });
  await render(<ConversationTools threadId="source" messageId="message" mode="forward" />);
  await waitFor(() => expect(screen.getByText('Destination')).toBeTruthy());
  await fireEvent.press(screen.getByText('Destination'));
  await waitFor(() => expect(screen.getByText('The author does not allow forwarding.')).toBeTruthy());
  expect(router.replace).not.toHaveBeenCalled();
});
it('blocks duplicate taps while a forward is in flight', async () => {
  jest.mocked(api.forwardThreadMessage).mockReturnValue(new Promise(() => {}));
  await render(<ConversationTools threadId="source" messageId="message" mode="forward" />);
  await waitFor(() => expect(screen.getByText('Destination')).toBeTruthy());
  await act(async () => { await fireEvent.press(screen.getByText('Destination')); await fireEvent.press(screen.getByText('Destination')); });
  expect(api.forwardThreadMessage).toHaveBeenCalledTimes(1);
});
it('never navigates from an answer after the signed-in session changes', async () => {
  let resolve!: (result: any) => void;
  jest.mocked(api.forwardThreadMessage).mockReturnValue(new Promise((done) => { resolve = done; }));
  await render(<ConversationTools threadId="source" messageId="message" mode="forward" />);
  await waitFor(() => expect(screen.getByText('Destination')).toBeTruthy());
  await fireEvent.press(screen.getByText('Destination'));
  mockCurrent = false;
  await act(async () => resolve({ ok: true, data: { id: 'sent', threadId: 'target' } }));
  expect(router.replace).not.toHaveBeenCalled();
});
it('validates slow mode and saves host policies through the server', async () => {
  jest.mocked(api.updateThreadControls).mockResolvedValue({ ok: true, data: { controls: { ...settings.controls, slowModeSeconds: 30, mediaPolicy: 'hosts_only' } as any } });
  await render(<ConversationTools threadId="source" mode="manage" />);
  await waitFor(() => expect(screen.getByLabelText('Slow mode seconds')).toBeTruthy());
  await fireEvent.changeText(screen.getByLabelText('Slow mode seconds'), '3601');
  await fireEvent.press(screen.getByText('Save group settings'));
  expect(api.updateThreadControls).not.toHaveBeenCalled();
  await fireEvent.changeText(screen.getByLabelText('Slow mode seconds'), '30');
  await fireEvent(screen.getByLabelText('Only hosts can send media'), 'valueChange', true);
  await fireEvent.press(screen.getByText('Save group settings'));
  await waitFor(() => expect(screen.getByText('Group settings saved.')).toBeTruthy());
  expect(api.updateThreadControls).toHaveBeenCalledWith('source', { slowModeSeconds: 30, mediaPolicy: 'hosts_only' }, mockOwner);
});
it('saves only what was changed here, so that a setting from another device stays', async () => {
  jest.mocked(api.updateThreadControls).mockResolvedValue({ ok: true, data: { controls: { ...settings.controls, slowModeSeconds: 10, postingPolicy: 'hosts_only' } as any } });
  await render(<ConversationTools threadId="source" mode="manage" />);
  await waitFor(() => expect(screen.getByLabelText('Slow mode seconds')).toBeTruthy());
  await fireEvent(screen.getByLabelText('Only hosts can post'), 'valueChange', true);
  await fireEvent.press(screen.getByText('Save group settings'));
  await waitFor(() => expect(screen.getByText('Group settings saved.')).toBeTruthy());
  expect(api.updateThreadControls).toHaveBeenLastCalledWith('source', { postingPolicy: 'hosts_only' }, mockOwner);
  expect(screen.getByLabelText('Slow mode seconds').props.value).toBe('10');
  await fireEvent.changeText(screen.getByLabelText('Slow mode seconds'), '20');
  await fireEvent.press(screen.getByText('Save group settings'));
  await waitFor(() => expect(api.updateThreadControls).toHaveBeenLastCalledWith('source', { slowModeSeconds: 20 }, mockOwner));
});
it('asks for the same new group with the same id until the form changes', async () => {
  jest.mocked(api.formConversationGroup).mockResolvedValue({ ok: false, data: null, message: 'Please retry.' });
  await render(<ConversationTools threadId="source" mode="add" />);
  await waitFor(() => expect(screen.getByLabelText('Search people')).toBeTruthy());
  await fireEvent.changeText(screen.getByLabelText('Search people'), 'new');
  await waitFor(() => expect(screen.getByText('Add New traveler')).toBeTruthy());
  await fireEvent.press(screen.getByText('Add New traveler'));
  const create = async (times: number) => {
    await fireEvent.press(screen.getByText('Create group'));
    await waitFor(() => expect(api.formConversationGroup).toHaveBeenCalledTimes(times));
    await waitFor(() => expect(screen.getByText('Please retry.')).toBeTruthy());
    return jest.mocked(api.formConversationGroup).mock.calls[times - 1][1].requestId;
  };
  const first = await create(1);
  expect(first).toMatch(/^[0-9a-f-]{36}$/);
  expect(await create(2)).toBe(first);
  await fireEvent.changeText(screen.getByLabelText('Group name'), 'Pier');
  expect(await create(3)).not.toBe(first);
});
it('does not expose host writes to an ordinary member', async () => {
  jest.mocked(api.getThreadControls).mockResolvedValue({ ok: true, data: { ...settings, isHost: false } as any });
  await render(<ConversationTools threadId="source" mode="manage" />);
  await waitFor(() => expect(screen.getByText('Only hosts can change these settings.')).toBeTruthy());
  expect(screen.queryByText('Save group settings')).toBeNull();
  expect(screen.queryByText('Mute for 1 hour')).toBeNull();
});
it('calls people without a shown name by their handle, in the member list and where a chat is named by its people', async () => {
  const people = [{ id: 'peer', name: null, handle: 'lab_ana' }, { id: 'two', name: 'Ben', handle: 'ben_h' }];
  jest.mocked(api.getMyThreads).mockResolvedValue({ ok: true, data: { threads: [{ ...thread, otherMembers: people } as any, { ...thread, id: 'target', title: null, otherMembers: people } as any] } });
  const view = await render(<ConversationTools threadId="source" mode="manage" />);
  await waitFor(() => expect(screen.getByText('@lab_ana')).toBeTruthy());
  expect(screen.getByText('Ben')).toBeTruthy();
  await view.unmount();
  await render(<ConversationTools threadId="source" messageId="message" mode="forward" />);
  await waitFor(() => expect(screen.getByText('@lab_ana, Ben')).toBeTruthy());
});
it('distinguishes failed conversation reads from an empty recipient list', async () => {
  jest.mocked(api.getMyThreads).mockResolvedValue({ ok: false, data: null, message: 'Connection unavailable' });
  await render(<ConversationTools threadId="source" messageId="message" mode="forward" />);
  await waitFor(() => expect(screen.getByText('Connection unavailable')).toBeTruthy());
  expect(api.forwardThreadMessage).not.toHaveBeenCalled();
});
it('carries only explicitly checked plans and places into the new group', async () => {
  jest.mocked(fetchCarryForwardPage).mockResolvedValue({ items: [{ kind: 'PLAN', objectId: 'plan', title: 'Dinner' }, { kind: 'PLACE', objectId: 'place', title: 'Cafe' }], next: null });
  jest.mocked(api.formConversationGroup).mockResolvedValue({ ok: true, data: { threadId: 'new-group', threadType: 'group', historyFrom: 'formation', memberUserIds: ['me', 'peer', 'new'] } });
  await render(<ConversationTools threadId="source" mode="add" />);
  await waitFor(() => expect(screen.getByLabelText('Plan: Dinner')).toBeTruthy());
  expect(screen.getByLabelText('Plan: Dinner').props.accessibilityState.checked).toBe(false);
  await fireEvent.press(screen.getByLabelText('Plan: Dinner'));
  await fireEvent.changeText(screen.getByLabelText('Search people'), 'new');
  await waitFor(() => expect(screen.getByText('Add New traveler')).toBeTruthy());
  await fireEvent.press(screen.getByText('Add New traveler'));
  await fireEvent.press(screen.getByText('Create group'));
  expect(api.formConversationGroup).toHaveBeenCalledWith('source', { userIds: ['new'], title: undefined, carryForward: [{ kind: 'PLAN', objectId: 'plan' }], requestId: expect.any(String) }, mockOwner);
});
it('checks older message pages without clearing explicit selections', async () => {
  const next = { createdAt: '2026-11-01T00:00:00Z', sequence: 5 };
  jest.mocked(fetchCarryForwardPage).mockResolvedValueOnce({ items: [{ kind: 'PLAN', objectId: 'plan', title: 'Dinner' }], next }).mockResolvedValueOnce({ items: [{ kind: 'PLACE', objectId: 'place', title: 'Cafe' }], next: null });
  await render(<ConversationTools threadId="source" mode="add" />);
  await waitFor(() => expect(screen.getByLabelText('Plan: Dinner')).toBeTruthy());
  await fireEvent.press(screen.getByLabelText('Plan: Dinner'));
  await fireEvent.press(screen.getByText('Check older messages'));
  await waitFor(() => expect(screen.getByLabelText('Place: Cafe')).toBeTruthy());
  expect(screen.getByLabelText('Plan: Dinner').props.accessibilityState.checked).toBe(true);
  expect(fetchCarryForwardPage).toHaveBeenLastCalledWith('source', mockOwner, expect.any(AbortSignal), next);
});
it('offers a retry on failed source reads and no unchecked selections are sent', async () => {
  jest.mocked(fetchCarryForwardPage).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ items: [{ kind: 'PLACE', objectId: 'place', title: 'Cafe' }], next: null });
  await render(<ConversationTools threadId="source" mode="add" />);
  await waitFor(() => expect(screen.getByText('Retry plans and places')).toBeTruthy());
  expect(screen.queryByText('No eligible plans or places in the messages checked.')).toBeNull();
  await fireEvent.press(screen.getByText('Retry plans and places'));
  await waitFor(() => expect(screen.getByLabelText('Place: Cafe')).toBeTruthy());
  expect(screen.getByLabelText('Place: Cafe').props.accessibilityState.checked).toBe(false);
});

it('reuses the media forward request id after an unconfirmed attempt', async () => {
  jest.mocked(api.forwardThreadMessage).mockResolvedValue({ ok: false, data: null, message: 'Please retry.' });
  await render(<ConversationTools threadId="source" messageId="message" mode="forward" />);
  await waitFor(() => expect(screen.getByText('Destination')).toBeTruthy());
  await fireEvent.press(screen.getByText('Destination'));
  await waitFor(() => expect(screen.getByText('Please retry.')).toBeTruthy());
  const first = jest.mocked(api.forwardThreadMessage).mock.calls[0][3];
  expect(first).toMatch(/^[0-9a-f-]{36}$/);
  await fireEvent.press(screen.getByText('Destination'));
  await waitFor(() => expect(api.forwardThreadMessage).toHaveBeenCalledTimes(2));
  expect(jest.mocked(api.forwardThreadMessage).mock.calls[1][3]).toBe(first);
});

// ── Forward destination: the conversation that opens is the one that was chosen ──
const FWD_TARGET = '11111111-1111-4111-8111-111111111111';
const FWD_TRIP = '22222222-2222-4222-8222-222222222222';
const FWD_CIRCLE = '33333333-3333-4333-8333-333333333333';
const FWD_SENT = '44444444-4444-4444-8444-444444444444';
async function forwardTo(kind: string, opts: { muted?: boolean; receipt?: any; row?: any } = {}) {
  const destination = { ...thread, id: FWD_TARGET, title: 'Destination', threadType: kind,
    tripId: kind === 'trip' ? FWD_TRIP : null, circleOwnerId: kind === 'circle' ? FWD_CIRCLE : null,
    archivedAt: null, isE2ee: false, mutedAt: opts.muted ? '2026-12-01T00:00:00.000Z' : null, ...opts.row };
  jest.mocked(api.getMyThreads).mockResolvedValue({ ok: true, data: { threads: [thread as any, destination as any] } });
  jest.mocked(api.forwardThreadMessage).mockResolvedValue({ ok: true, data: opts.receipt ?? { id: FWD_SENT, threadId: FWD_TARGET } } as any);
  await render(<ConversationTools threadId="source" messageId="message" mode="forward" />);
  await waitFor(() => expect(screen.getByText('Destination')).toBeTruthy());
  await fireEvent.press(screen.getByText('Destination'));
  await act(async () => {});
  expect(api.forwardThreadMessage).toHaveBeenCalledTimes(1);
}
for (const kind of ['direct', 'group', 'trip', 'circle']) {
  it(`opens the selected ${kind} conversation once, with matching context`, async () => {
    await forwardTo(kind);
    expect(router.replace).toHaveBeenCalledTimes(1);
    const route = jest.mocked(router.replace).mock.calls[0][0] as any;
    expect(route.pathname).toBe('/messages/[id]');
    expect(route.params).toMatchObject({ id: FWD_TARGET, threadType: kind });
    expect(route.params.contextId).toBe(kind === 'trip' ? FWD_TRIP : kind === 'circle' ? FWD_CIRCLE : undefined);
    expect(route.params.muted).toBeUndefined();
    expect(screen.getByText('Message forwarded.')).toBeTruthy();
  });
}
it('opens an already muted destination with its server mute', async () => {
  await forwardTo('direct', { muted: true });
  expect(jest.mocked(router.replace).mock.calls[0][0]).toMatchObject({ params: { muted: '1', otherUserId: 'peer' } });
});
it('does not navigate for a receipt acknowledging another destination', async () => {
  await forwardTo('trip', { receipt: { id: FWD_SENT, threadId: FWD_CIRCLE } });
  expect(router.replace).not.toHaveBeenCalled();
  expect(screen.queryByText('Message forwarded.')).toBeNull();
  expect(screen.getByText(/could not be confirmed/)).toBeTruthy();
});
for (const [name, receipt] of [['a blank message id', { id: '  ', threadId: FWD_TARGET }], ['a missing message id', { threadId: FWD_TARGET }],
  ['a numeric message id', { id: 7, threadId: FWD_TARGET }], ['a missing thread id', { id: FWD_SENT }]] as const) {
  it(`reports ${name} as unconfirmed and does not navigate`, async () => {
    await forwardTo('group', { receipt });
    expect(router.replace).not.toHaveBeenCalled();
    expect(screen.queryByText('Message forwarded.')).toBeNull();
    expect(screen.getByText(/could not be confirmed/)).toBeTruthy();
  });
}
it('never sends again on its own, and a manual retry reuses the request id', async () => {
  await forwardTo('group', { receipt: { id: FWD_SENT, threadId: FWD_CIRCLE } });
  await act(async () => {});
  expect(api.forwardThreadMessage).toHaveBeenCalledTimes(1);
  const first = jest.mocked(api.forwardThreadMessage).mock.calls[0][3];
  jest.mocked(api.forwardThreadMessage).mockResolvedValue({ ok: true, data: { id: FWD_SENT, threadId: FWD_TARGET } } as any);
  await fireEvent.press(screen.getByText('Destination'));
  await act(async () => {});
  expect(jest.mocked(api.forwardThreadMessage).mock.calls[1][3]).toBe(first);
  expect(router.replace).toHaveBeenCalledTimes(1);
});
it('opens a trip row without context when the trip id is missing, never borrowing another id', async () => {
  await forwardTo('trip', { row: { tripId: null, circleOwnerId: FWD_CIRCLE } });
  const route = jest.mocked(router.replace).mock.calls[0][0] as any;
  expect(route.params).toMatchObject({ id: FWD_TARGET, threadType: 'trip' });
  expect(route.params.contextId).toBeUndefined();
});
for (const kind of ['trip', 'circle']) {
  it(`opens a ${kind} row with conflicting trip and circle ids without choosing either`, async () => {
    await forwardTo(kind, { row: { tripId: FWD_TRIP, circleOwnerId: FWD_CIRCLE } });
    const route = jest.mocked(router.replace).mock.calls[0][0] as any;
    expect(route.params.contextId).toBeUndefined();
    expect(route.params.id).toBe(FWD_TARGET);
  });
}
it('ignores trip or circle ids on a direct or group destination', async () => {
  await forwardTo('group', { row: { tripId: FWD_TRIP, circleOwnerId: FWD_CIRCLE } });
  expect((jest.mocked(router.replace).mock.calls[0][0] as any).params.contextId).toBeUndefined();
});
it('keeps archived, encrypted, source and Buddy booking conversations out of the picker', async () => {
  const rows = [thread, { ...thread, id: 'old', title: 'Archived row', archivedAt: '2026-01-01T00:00:00Z' }, { ...thread, id: 'enc', title: 'Encrypted row', isE2ee: true },
    { ...thread, id: 'buddy', title: 'Buddy row', threadType: 'rent_buddy_booking' }, { ...thread, id: 'ok', title: 'Destination' }];
  jest.mocked(api.getMyThreads).mockResolvedValue({ ok: true, data: { threads: rows as any } });
  await render(<ConversationTools threadId="source" messageId="message" mode="forward" />);
  await waitFor(() => expect(screen.getByText('Destination')).toBeTruthy());
  for (const hidden of ['Archived row', 'Encrypted row', 'Buddy row', 'Original']) expect(screen.queryByText(hidden)).toBeNull();
});
describe('conversations the server could not check are missing', () => {
  const NOTE = 'Some conversations could not be loaded.';
  const NONE = 'No eligible conversations. Start a chat first.';
  const list = (rows: unknown[], degraded?: string[]) => ({ ok: true, data: { threads: rows, ...(degraded ? { degraded } : {}) } }) as any;
  const forward = () => render(<ConversationTools threadId="source" messageId="message" mode="forward" />);
  it('shows the ones that came and says so until a complete answer', async () => {
    const target = { ...thread, id: 'target', title: 'Destination' };
    jest.mocked(api.getMyThreads).mockResolvedValueOnce(list([thread, target], ['circle_chats'])).mockResolvedValue(list([thread, target, { ...thread, id: 'crew', title: 'Crew' }]));
    await forward();
    expect(await screen.findByText('Destination')).toBeTruthy();
    expect(screen.getByRole('alert', { name: NOTE })).toBeTruthy();
    await fireEvent.press(screen.getByText('Reload'));
    expect(await screen.findByText('Crew')).toBeTruthy();
    expect(screen.queryByText(NOTE)).toBeNull();
  });
  it('does not say that there is none when only rows it hides came', async () => {
    const hidden = [thread, { ...thread, id: 'old', archivedAt: '2026-01-01' }];
    jest.mocked(api.getMyThreads).mockResolvedValue(list(hidden, ['circle_chats']));
    const cut = await forward();
    expect(await screen.findByText(NOTE)).toBeTruthy();
    expect(screen.queryByText(NONE)).toBeNull();
    await cut.unmount();
    jest.mocked(api.getMyThreads).mockResolvedValue(list(hidden));
    await forward();
    expect(await screen.findByText(NONE)).toBeTruthy();
    expect(screen.queryByText(NOTE)).toBeNull();
  });
  it('in the settings of a group says so only when that group is the missing one', async () => {
    jest.mocked(api.getMyThreads).mockResolvedValue(list([], ['circle_chats']));
    const cut = await render(<ConversationTools threadId="source" mode="manage" />);
    expect(await screen.findByText(NOTE)).toBeTruthy();
    await cut.unmount();
    jest.mocked(api.getMyThreads).mockResolvedValue(list([thread], ['circle_chats']));
    await render(<ConversationTools threadId="source" mode="manage" />);
    expect(await screen.findByText('Peer')).toBeTruthy();
    expect(screen.queryByText(NOTE)).toBeNull();
  });
});
