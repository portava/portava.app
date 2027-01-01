import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope';
import { router } from 'expo-router';
import Events from '../events';

let mockViewer = 'initial';
let mockFocused = true;
let mockOwnerReady = true;
let mockCoords: { lat: number; lng: number } | null = null;
const mockLists = jest.fn(), mockSaved = jest.fn(), mockDrafts = jest.fn(), mockInvites = jest.fn();
const mockMine = jest.fn();
const mockDelete = jest.fn(), mockSave = jest.fn(), mockUnsave = jest.fn();
const mockTiming = jest.fn(), mockStatus = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn() },
  useFocusEffect: (start: () => void | (() => void)) => {
    const focused = mockFocused;
    require('react').useEffect(() => focused ? start() : undefined, [start, focused]);
  },
}));
// NOTE: drive account and navigation changes without an SDK or device.
jest.mock('../../../src/lib/supabase', () => ({ isSupabaseConfigured: false }));
jest.mock('../../../src/services/messagingOwnerRequest', () => ({
  captureMessagingOwnerRequest: () => {
    const ownerId = mockViewer;
    return ownerId && mockOwnerReady ? { ownerId, sessionId: 'local-' + ownerId, isCurrent: () => mockViewer === ownerId } : null;
  },
}));
// NOTE: this session changes on demand without mounting a live auth provider.
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => ({ userId: mockViewer || null, configured: true, isAuthed: !!mockViewer }),
}));
// NOTE: permission loss is driven by the test without requesting GPS.
jest.mock('../../../src/context/LocationContext', () => ({
  useLocationContext: () => ({ locationState: { coords: mockCoords, permissionStatus: mockCoords ? 'granted' : 'denied' } }),
}));
// NOTE: observe the first authorized paint without reporting telemetry.
jest.mock('../../../src/hooks/useScreenTiming', () => ({ useScreenTiming: () => ({ markFirstContent: mockTiming, epoch: 1 }) }));
// NOTE: insets and scroll animations do not determine which cards the session can see.
jest.mock('../../../src/hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => undefined, NavBarFiller: () => null }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('../../../src/services/events', () => ({
  listEvents: (...args: unknown[]) => mockLists(...args),
  listMyEvents: (...args: unknown[]) => mockMine(...args),
  listFollowingEvents: async () => ({ ok: true, data: { events: [] } }),
  listCircleEvents: async () => ({ ok: true, data: { events: [] } }),
  readEventBookmarks: (...args: unknown[]) => mockStatus(...args),
  getSavedEvents: () => mockSaved(), getMyDrafts: () => mockDrafts(), getMyEventInvites: () => mockInvites(),
  saveEvent: (...args: unknown[]) => mockSave(...args), unsaveEvent: (...args: unknown[]) => mockUnsave(...args),
  deleteDraft: (...args: unknown[]) => mockDelete(...args),
}));
// NOTE: expose only the controls supplied by the screen, without native image downloads.
jest.mock('../../../src/components/events/EventTicket', () => ({
  EventTicketsWaiting: () => null,
  EventTicket: ({ title, isSaved, onToggleSave, state, onRsvp }: any) => {
    const { Text, Pressable } = require('react-native');
    return <Pressable testID={`${title}: ${state}${onRsvp ? ', may answer' : ''}`} accessibilityLabel={onToggleSave ? (isSaved ? 'Unsave ' : 'Save ') + title : title}
      onPress={() => { onToggleSave?.(); }}><Text>{title}</Text></Pressable>;
  },
}));

const rows = (...titles: string[]) => ({ ok: true, data: { complete: true, events: titles.map(title => ({ id: title, title })) } });
const draft = { id: 'draft-one', title: 'Private draft', updatedAt: '2026-10-01T12:30:00.000Z' };
const deferred = () => {
  let release!: (value: unknown) => void;
  const pending = new Promise(resolve => { release = resolve; });
  return { pending, release };
};
const refresh = (ui: Awaited<ReturnType<typeof render>>) =>
  act(async () => { ui.getByTestId('events-list').props.refreshControl.props.onRefresh(); });
beforeEach(async () => {
  jest.clearAllMocks();
  for (const service of [mockLists, mockMine, mockStatus, mockSaved, mockDrafts, mockInvites, mockSave, mockUnsave, mockDelete]) service.mockReset();
  mockViewer = 'ana';
  mockFocused = true;
  mockOwnerReady = true;
  mockCoords = null;
  setDiscoveryViewerFromSession(mockViewer);
  await AsyncStorage.clear();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockLists.mockResolvedValue(rows());
  mockMine.mockResolvedValue(rows());
  mockSaved.mockResolvedValue(rows());
  mockStatus.mockResolvedValue(null);
  mockInvites.mockResolvedValue({ ok: true, data: { invites: [] } });
  mockDrafts.mockResolvedValue({ ok: true, data: { drafts: [] } });
});
afterEach(() => jest.restoreAllMocks());

it('gives signed-out travelers a direct sign-in button and keeps browse and create reachable', async () => {
  mockViewer = '';
  setDiscoveryViewerFromSession(null);
  const view = await render(<Events />);
  await fireEvent.press(await view.findByRole('button', { name: 'Sign in' }));
  expect(router.push).toHaveBeenLastCalledWith('/(auth)/sign-in');
  await fireEvent.press(view.getByText('Browse all events'));
  expect(router.push).toHaveBeenLastCalledWith('/events/list');
  await fireEvent.press(view.getByLabelText('Create event'));
  expect(router.push).toHaveBeenLastCalledWith('/events/create');
});

it('shows what the viewer hosted or went to in its own section, and says when that could not be read', async () => {
  mockMine.mockImplementation(async (_limit, _context, past) => (past ? rows('Last week', 'Friday') : rows('Friday'))); // an older server sends both
  const ui = await render(<Events />);
  expect(ui.getByText('Your events')).toBeTruthy();
  expect(ui.getByText('Your past events')).toBeTruthy();
  expect(ui.getByText('Last week')).toBeTruthy();
  expect(ui.getAllByText('Friday')).toHaveLength(1);
  mockMine.mockImplementation(async (_limit, _context, past) => (past ? { ok: false } : rows('Friday')));
  await refresh(ui);
  expect(ui.queryByText('Your past events')).toBeNull();
  expect(ui.getByText('Some event sections could not be checked.')).toBeTruthy();
});

it('never paints an old private snapshot or times it as first content while access is pending', async () => {
  const wait = deferred();
  const key = 'snap:v1:events:ana';
  await AsyncStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), data: {
    todayEvents: rows('Withdrawn').data.events, tomorrowEvents: [], weekendEvents: [], followingEvents: [], categoryRows: {},
  } }));
  mockLists.mockReturnValueOnce(wait.pending);
  const ui = await render(<Events />);
  expect(ui.queryByText('Withdrawn')).toBeNull();
  expect(mockTiming).not.toHaveBeenCalled();
  await act(async () => { wait.release(rows('Authorized')); });
  expect(ui.getByText('Authorized')).toBeTruthy();
  expect(await AsyncStorage.getItem(key)).toBeNull();
});

it('ignores a late saved page after a different user opens the same route and clears on sign-out', async () => {
  const old = deferred();
  mockSaved.mockReturnValueOnce(old.pending).mockResolvedValue(rows('Ben only'));
  const ui = await render(<Events />);
  mockViewer = 'ben';
  await act(async () => { setDiscoveryViewerFromSession(mockViewer); });
  await ui.rerender(<Events />);
  await act(async () => { old.release(rows('Ana only')); });
  expect(ui.queryByText('Ana only')).toBeNull();
  expect(ui.getByText('Ben only')).toBeTruthy();
  mockViewer = '';
  await act(async () => { setDiscoveryViewerFromSession(null); });
  await ui.rerender(<Events />);
  expect(ui.queryByText('Ben only')).toBeNull();
});

it('retires a revoked page on a privacy change even if the account stays the same', async () => {
  mockSaved.mockResolvedValueOnce(rows('Removed friendship'));
  const ui = await render(<Events />);
  expect(ui.getByText('Removed friendship')).toBeTruthy();
  await act(async () => { invalidateDiscoveryCaches(); });
  expect(ui.queryByText('Removed friendship')).toBeNull();
});

it('does not restore stale cards, drafts or an invite count after a failed refresh', async () => {
  mockSaved.mockResolvedValueOnce(rows('Old')).mockResolvedValue({ ok: false });
  mockDrafts.mockResolvedValueOnce({ ok: true, data: { drafts: [draft] } }).mockResolvedValue({ ok: false });
  mockInvites.mockResolvedValueOnce({ ok: true, data: { invites: [{ status: 'pending' }] } }).mockResolvedValue({ ok: false });
  const ui = await render(<Events />);
  expect(ui.getByText('Old')).toBeTruthy();
  expect(ui.getByText('Private draft')).toBeTruthy();
  await refresh(ui);
  expect(ui.queryByText('Old')).toBeNull();
  expect(ui.queryByText('Private draft')).toBeNull();
  expect(ui.queryByLabelText(/pending event invite/)).toBeNull();
  expect(ui.getByLabelText('Try again')).toBeTruthy();
});

it('withholds old cards when returning within five minutes and respects the latest refresh', async () => {
  const wait = deferred();
  mockSaved.mockResolvedValueOnce(rows('Was visible')).mockReturnValueOnce(wait.pending);
  const ui = await render(<Events />);
  expect(ui.getByText('Was visible')).toBeTruthy();
  mockFocused = false;
  await ui.rerender(<Events />);
  mockFocused = true;
  await ui.rerender(<Events />);
  expect(ui.queryByText('Was visible')).toBeNull();
  await act(async () => { wait.release(rows('Now visible')); });
  const stale = deferred();
  mockSaved.mockReturnValueOnce(stale.pending).mockResolvedValueOnce(rows('Current'));
  await refresh(ui);
  await refresh(ui);
  await act(async () => { stale.release(rows('Out of order')); });
  expect(ui.getByText('Current')).toBeTruthy();
  expect(ui.queryByText('Out of order')).toBeNull();
});

it('does not dispatch a discard confirmed in a replacement session', async () => {
  mockDrafts.mockResolvedValueOnce({ ok: true, data: { drafts: [draft] } });
  mockDelete.mockResolvedValue({ ok: true, data: { ok: true } });
  const ui = await render(<Events />);
  await fireEvent.press(ui.getByText('Discard'), { stopPropagation() {} });
  const confirm = jest.mocked(Alert.alert).mock.calls[0]![2]![1]!.onPress!;
  mockViewer = 'ben';
  await act(async () => { setDiscoveryViewerFromSession(mockViewer); });
  await ui.rerender(<Events />);
  await act(async () => { await confirm(); });
  expect(mockDelete).not.toHaveBeenCalled();
});

it('retains the reviewed draft on refusal, prevents double discard and removes only after acknowledgment', async () => {
  mockDrafts.mockResolvedValue({ ok: true, data: { drafts: [draft] } });
  const wait = deferred();
  mockDelete.mockReturnValueOnce(wait.pending).mockResolvedValue({ ok: true, data: { ok: true } });
  const ui = await render(<Events />);
  await fireEvent.press(ui.getByText('Discard'), { stopPropagation() {} });
  const confirm = jest.mocked(Alert.alert).mock.calls[0]![2]![1]!.onPress!;
  await act(async () => { void confirm(); void confirm(); });
  expect(mockDelete).toHaveBeenCalledTimes(1);
  expect(mockDelete.mock.calls[0]!.slice(0, 2)).toEqual([draft.id, draft.updatedAt]);
  expect(ui.getByText('Private draft')).toBeTruthy();
  await act(async () => { wait.release({ ok: false }); });
  expect(ui.getByText('Private draft')).toBeTruthy();
  await fireEvent.press(ui.getByText('Discard'), { stopPropagation() {} });
  const calls = jest.mocked(Alert.alert).mock.calls;
  await act(async () => { await calls[calls.length-1]![2]![1]!.onPress!(); });
  expect(ui.queryByText('Private draft')).toBeNull();
});

it('renders the primary row before categories and ignores a late category after a filter change', async () => {
  const late = deferred();
  mockLists.mockResolvedValueOnce(rows('Initial')).mockImplementation((params: any) =>
    params.category === 'Food' ? late.pending : Promise.resolve(rows()));
  const ui = await render(<Events />);
  expect(ui.getByText('Initial')).toBeTruthy();
  expect(mockTiming).toHaveBeenCalled();
  const old = mockLists.mock.calls[0]![1];
  mockLists.mockResolvedValueOnce(rows('Today only'));
  await fireEvent.press(ui.getByLabelText('Filters'));
  await fireEvent.press(ui.getByText('Today'));
  expect(old.signal.aborted).toBe(true);
  expect(ui.getByText('Today only')).toBeTruthy();
  await act(async () => { late.release(rows('Old food')); });
  expect(ui.queryByText('Old food')).toBeNull();
  expect(ui.queryByText('Initial')).toBeNull();
});

it('rolls back an unconfirmed save, rechecks the list and never replays the write', async () => {
  const pending = deferred();
  mockLists.mockResolvedValueOnce(rows('Market'));
  mockSave.mockReturnValueOnce(pending.pending);
  const ui = await render(<Events />);
  await fireEvent.press(ui.getByLabelText('Save Market'));
  await fireEvent.press(ui.getByLabelText('Unsave Market'));
  expect(mockSave).toHaveBeenCalledTimes(1);
  expect(mockUnsave).not.toHaveBeenCalled();
  mockLists.mockResolvedValueOnce(rows('Market'));
  await act(async () => { pending.release({ ok: true, data: { ok: false } }); });
  expect(ui.getByLabelText('Save Market')).toBeTruthy();
  expect(mockSaved).toHaveBeenCalledTimes(2);
  mockSave.mockRejectedValueOnce(new Error('acknowledgment lost'));
  mockSaved.mockResolvedValueOnce(rows('Market'));
  await fireEvent.press(ui.getByLabelText('Save Market'));
  expect(ui.getByLabelText('Unsave Market')).toBeTruthy();
  expect(mockSave).toHaveBeenCalledTimes(2);
  expect(mockSaved).toHaveBeenCalledTimes(3);
});

it('keeps a bookmark control unavailable after an unreadable saved page until a retry', async () => {
  mockLists.mockResolvedValueOnce(rows('Market'));
  mockSaved.mockResolvedValueOnce({ ok: false });
  const ui = await render(<Events />);
  expect(ui.getByText('Market')).toBeTruthy();
  expect(ui.queryByLabelText('Save Market')).toBeNull();
  mockLists.mockResolvedValueOnce(rows('Market'));
  await fireEvent.press(ui.getByLabelText('Try again'));
  expect(ui.getByLabelText('Save Market')).toBeTruthy();
});

it('retires nearby cards and their pending read on permission loss', async () => {
  mockCoords = { lat: 10, lng: 20 };
  const wait = deferred();
  const ui = await render(<Events />);
  mockLists.mockReturnValueOnce(wait.pending);
  // Keep the request pending while the device revokes access.
  await fireEvent.press(ui.getByLabelText('Find events near you'));
  const context = mockLists.mock.calls.at(-1)![1];
  mockCoords = null;
  await ui.rerender(<Events />);
  await act(async () => { wait.release(rows('Old GPS result')); });
  expect(context.signal.aborted).toBe(true);
  expect(ui.queryByText('Old GPS result')).toBeNull();
});

it('Find events near you speaks what came of the search, as it is drawn in the button', async () => {
  mockCoords = { lat: 10, lng: 20 };
  const ui = await render(<Events />);
  mockLists.mockResolvedValueOnce(rows());
  await fireEvent.press(ui.getByLabelText('Find events near you'));
  expect(ui.getByRole('button', { name: 'Find events near you', value: { text: /^No events within \d+ km right now\./ } })).toBeTruthy();
  mockLists.mockResolvedValueOnce({ ok: false, message: 'down' });
  await fireEvent.press(ui.getByLabelText('Find events near you'));
  expect(ui.getByRole('button', { name: 'Find events near you', value: { text: /couldn't load events near you/ } })).toBeTruthy();
});

it('does not submit a discard prompt after the list has been refreshed', async () => {
  mockDrafts.mockResolvedValueOnce({ ok: true, data: { drafts: [draft] } });
  const ui = await render(<Events />);
  await fireEvent.press(ui.getByText('Discard'), { stopPropagation() {} });
  const confirm = jest.mocked(Alert.alert).mock.calls[0]![2]![1]!.onPress!;
  await refresh(ui);
  await act(async () => { await confirm(); });
  expect(mockDelete).not.toHaveBeenCalled();
});

it('retries a delayed session without reading any events as an unconfirmed account', async () => {
  mockOwnerReady = false;
  mockSaved.mockResolvedValueOnce(rows('Fresh access'));
  const ui = await render(<Events />);
  expect(mockLists).not.toHaveBeenCalled();
  expect(mockSaved).not.toHaveBeenCalled();
  mockOwnerReady = true;
  await fireEvent.press(ui.getByLabelText('Try again'));
  expect(ui.getByText('Fresh access')).toBeTruthy();
  expect(mockSaved).toHaveBeenCalledTimes(1);
});

it('does not let an old write failure alert or roll back the new viewer', async () => {
  mockLists.mockResolvedValueOnce(rows('Market'));
  const wait = deferred();
  mockSave.mockReturnValueOnce(wait.pending);
  const ui = await render(<Events />);
  await fireEvent.press(ui.getByLabelText('Save Market'));
  mockViewer = 'ben';
  mockSaved.mockResolvedValueOnce(rows('Different viewer'));
  await act(async () => { setDiscoveryViewerFromSession(mockViewer); });
  await ui.rerender(<Events />);
  await act(async () => { wait.release({ ok: false }); });
  expect(ui.getByText('Different viewer')).toBeTruthy();
  expect(ui.queryByText('Market')).toBeNull();
  expect(Alert.alert).not.toHaveBeenCalled();
});

const partial = (...titles: string[]) => ({ ok: true, data: { ...rows(...titles).data, complete: false } });

it('withholds the wrong save control until older bookmarks are checked once across sections', async () => {
  const wait = deferred();
  mockLists.mockResolvedValueOnce(rows('Market', 'Fair')).mockResolvedValueOnce(rows())
    .mockResolvedValueOnce(rows('Market')).mockResolvedValueOnce(rows('Market', 'Fair'));
  mockSaved.mockResolvedValueOnce(partial(...Array.from({ length: 20 }, (_, i) => 'New' + i)));
  mockStatus.mockReturnValueOnce(wait.pending);
  const ui = await render(<Events />);
  expect(ui.queryAllByLabelText('Save Market')).toHaveLength(0);
  expect(ui.getByLabelText('Unsave New0')).toBeTruthy();
  expect(mockStatus).toHaveBeenCalledTimes(1);
  expect(mockStatus.mock.calls[0][0]).toEqual(['Market', 'Fair']);
  await act(async () => { wait.release(new Map([['Market', true], ['Fair', false]])); });
  expect(ui.getAllByLabelText('Unsave Market')).toHaveLength(3);
  expect(ui.getAllByLabelText('Save Fair')).toHaveLength(2);
  mockUnsave.mockResolvedValueOnce({ ok: true, data: { ok: true } });
  await fireEvent.press(ui.getAllByLabelText('Unsave Market')[0]!);
  expect(mockUnsave).toHaveBeenCalledTimes(1);
  expect(mockSave).not.toHaveBeenCalled();
  expect(ui.getAllByLabelText('Save Market')).toHaveLength(3);
});

it('keeps an unverified or withheld status unknown and retries without scanning more saved pages', async () => {
  mockLists.mockResolvedValue(rows('Market'));
  mockSaved.mockResolvedValueOnce({ ok: true, data: { events: [] } }).mockResolvedValue(partial());
  mockStatus.mockResolvedValueOnce(null).mockResolvedValueOnce(new Map()).mockResolvedValueOnce(new Map([['Market', true]]));
  const ui = await render(<Events />);
  expect(ui.queryAllByLabelText('Save Market')).toHaveLength(0);
  expect(ui.getByLabelText('Try again')).toBeTruthy();
  await refresh(ui);
  expect(ui.queryAllByLabelText('Save Market')).toHaveLength(0);
  expect(ui.queryAllByText('Market')).toHaveLength(0);
  await refresh(ui);
  expect(ui.getAllByLabelText('Unsave Market').length).toBeGreaterThan(0);
  expect(mockSaved).toHaveBeenCalledTimes(3);
  expect(mockStatus).toHaveBeenCalledTimes(3);
});

it('ignores a late status for the old account and skips extra checks on a complete page', async () => {
  const wait = deferred();
  mockLists.mockResolvedValue(rows('Market'));
  mockSaved.mockResolvedValueOnce(partial());
  mockStatus.mockReturnValueOnce(wait.pending);
  const ui = await render(<Events />);
  expect(mockStatus).toHaveBeenCalledTimes(1);
  mockViewer = 'ben';
  await act(async () => { setDiscoveryViewerFromSession(mockViewer); });
  await ui.rerender(<Events />);
  await act(async () => { wait.release(new Map([['Market', true]])); });
  expect(mockStatus.mock.calls[0][1].isCurrent()).toBe(false);
  expect(ui.queryAllByLabelText('Unsave Market')).toHaveLength(0);
  expect(ui.getAllByLabelText('Save Market').length).toBeGreaterThan(0);
  expect(mockStatus).toHaveBeenCalledTimes(1);
});

it('rechecks nearby IDs when location permission returns after a canceled bookmark check', async () => {
  mockCoords = { lat: 1, lng: 2 };
  mockSaved.mockResolvedValueOnce(partial());
  const wait = deferred();
  mockStatus.mockReturnValueOnce(wait.pending).mockResolvedValueOnce(new Map([['Cafe', false]]));
  const ui = await render(<Events />);
  mockLists.mockResolvedValue(rows('Cafe'));
  await fireEvent.press(ui.getByLabelText('Find events near you'));
  expect(mockStatus).toHaveBeenCalledTimes(1);
  mockCoords = null;
  await ui.rerender(<Events />);
  await act(async () => { wait.release(new Map([['Cafe', true]])); });
  expect(ui.queryByText('Cafe')).toBeNull();
  mockCoords = { lat: 1, lng: 2 };
  await ui.rerender(<Events />);
  await fireEvent.press(ui.getByLabelText('Find events near you'));
  expect(ui.getByLabelText('Save Cafe')).toBeTruthy();
  expect(mockStatus).toHaveBeenCalledTimes(2);
});

it('an event whose time is over is neither on now nor open for an answer, whatever the server still calls it', async () => {
  const hour = 3_600_000, at = (hours: number) => new Date(Date.now() + hours * hour).toISOString();
  const event = (title: string, state: string, from: number, to: number) => ({ id: title, title, state, startsAt: at(from), endsAt: at(to) });
  mockLists.mockResolvedValue({ ok: true, data: { events: [
    event('Over', 'open', -5, -2), event('Left open', 'started', -5, -2), event('Running', 'open', -1, 2), event('Full and running', 'full', -1, 2), event('Later', 'open', 3, 5),
  ] } });
  const ui = await render(<Events />);
  for (const said of ['Over: completed', 'Left open: completed', 'Running: started, may answer', 'Full and running: started', 'Later: open, may answer']) {
    expect(ui.getAllByTestId(said).length).toBeGreaterThan(0);
  }
});
