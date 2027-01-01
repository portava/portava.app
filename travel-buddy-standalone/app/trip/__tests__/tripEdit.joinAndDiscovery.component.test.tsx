/**
 * Edit trip (app/trip/edit.tsx) — the owner's "Let people ask to join" and
 * "Show this trip in discovery" switches.
 *
 * PATCH /trips/:tripId has always accepted allowJoinRequests / showInDiscovery,
 * but no screen offered them and updateTrip never sent them, so both stayed at
 * their `false` defaults and every "Request to join" was refused by the server
 * ("This trip does not accept join requests"). The owner now sees both,
 * loaded with their current values, and saving sends them.
 *
 * Also pinned: a cleared or replaced schedule is sent as explicit values, an
 * untouched one is never sent, and the date and destination pickers open and
 * clear through separate named controls.
 *
 * Run with: npx jest app/trip/__tests__/tripEdit.joinAndDiscovery.component.test.tsx
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { render, act, screen, fireEvent, waitFor } from '@testing-library/react-native';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { canGoBack: jest.fn(() => false), push: jest.fn(), back: jest.fn(), replace: jest.fn() },
  useLocalSearchParams: () => ({ id: mockTripId }),
  useNavigation: () => ({
    isFocused: () => mockEditorFocused,
    getState: () => ({
      index: mockPreviousRoute ? 1 : 0,
      routes: [...(mockPreviousRoute ? [mockPreviousRoute] : []), {name:'trip/edit',params:{id:'trip-1'}}],
    }),
  }),
}));

let mockPreviousRoute: {name:string;params:{id:string}} | undefined;
let mockEditorFocused = true;
let mockTripId = 'trip-1';
let mockRevision = 0;
let mockUserId = 'owner-1';
// NOTE: intentional stub — who is signed in is the case under test.
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => ({ isAuthed: true, configured: true, userId: mockUserId, sessionRevision: mockRevision }),
}));

const mockGetTrip = jest.fn();
const mockGetTripMemberRole = jest.fn();
const mockUpdateTrip = jest.fn();
jest.mock('../../../src/services/trips', () => ({
  ...jest.requireActual('../../../src/services/trips'),
  getTrip: (...a: unknown[]) => mockGetTrip(...a),
  getTripMemberRole: (...a: unknown[]) => mockGetTripMemberRole(...a),
  updateTrip: (...a: unknown[]) => mockUpdateTrip(...a),
}));

const mockResolvePlace = jest.fn();
const mockPickCover = jest.fn();
const mockUpload = jest.fn();
// NOTE: the picker and uploader are independent native and network boundaries.
jest.mock('../../../src/hooks/useMediaPicker.ts', () => ({ useMediaPicker: () => ({ pickMedia: mockPickCover }) }));
jest.mock('../../../src/services/media', () => ({
  ...jest.requireActual('../../../src/services/media'),
  uploadMedia: (...args:unknown[]) => mockUpload(...args),
}));
jest.mock('../../../src/lib/location/resolveCanonical', () => ({
  ...jest.requireActual('../../../src/lib/location/resolveCanonical'),
  resolveCanonicalPlace: (p: unknown) => mockResolvePlace(p),
}));

type Range = { start: string | null; end: string | null };
let mockCalendar: { visible: boolean; value: Range; onConfirm: (range: Range) => void };
let mockPlacePicker: { visible: boolean };
// NOTE: intentionally exhaustive — the pickers are full modals; these record what the screen hands them.
jest.mock('../../../src/components/selectors/GlobalCalendarPicker', () => ({
  GlobalCalendarPicker: (props: typeof mockCalendar) => { mockCalendar = props; return null; },
}));
// NOTE: intentionally exhaustive — the pickers are full modals; these record what the screen hands them.
jest.mock('../../../src/components/selectors/GlobalPlacePicker', () => ({
  GlobalPlacePicker: (props: typeof mockPlacePicker) => { mockPlacePicker = props; return null; },
}));

import { router } from 'expo-router';
import EditTrip from '../edit.tsx'; import { UNCONFIRMED_CHANGE } from '../../../src/lib/errorCopy.ts';

const TRIP = {
  id: 'trip-1', ownerId: 'owner-1', title: 'Lisbon', destinationCity: 'Lisbon', destinationCountry: 'Portugal',
  neighborhoods: [], startDate: null, endDate: null, status: 'planning', visibility: 'public',
  travelStyle: null, openToMeet: false, coverUrl: null, coverMediaType: null, progress: 0, tripNotes: null,
  showHeaderPublicly: true, allowJoinRequests: false, showInDiscovery: true,
};

async function renderLoaded() {
  await render(<EditTrip />);
  await act(async () => {});
}

describe('Edit trip — join requests and discovery', () => {
  beforeEach(() => {
    mockRevision = 0;
    mockPreviousRoute = undefined;
    mockEditorFocused = true;
    jest.clearAllMocks();
    mockResolvePlace.mockReset().mockImplementation(async (place:unknown) => place);
    mockPickCover.mockReset();
    mockUserId = 'owner-1';
    mockGetTrip.mockReset(); mockGetTripMemberRole.mockReset(); mockUpdateTrip.mockReset();
    mockUpdateTrip.mockResolvedValue({ ...TRIP });
  });

  // Chosen under Passport, Plans, and stored: none of the three choices was on, and nobody could see who sees the trip.
  it('a trip that is open by invitation only says so, and stays so until somebody chooses another', async () => {
    const rows = () => ['Invite only', 'Private', 'Buddies only', 'Public'].map((name) => screen.getByRole('button', { name }).props.accessibilityState.selected);
    const words = 'Only people who are on this trip can open it. Somebody with an invitation sees its name, place, dates and cover first, and can open it after accepting.';
    mockGetTrip.mockResolvedValue({ ...TRIP, visibility: 'invite', showHeaderPublicly: false });
    await renderLoaded();
    expect(rows()).toEqual([true, false, false, false]);
    expect(screen.getByText(words)).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Trip notes (optional)'), 'Bring a coat');
    await act(async () => { await fireEvent.press(screen.getByText('Save changes')); });
    expect(mockUpdateTrip.mock.calls[0]![1]).toMatchObject({ tripNotes: 'Bring a coat' });
    expect('visibility' in mockUpdateTrip.mock.calls[0]![1]).toBe(false); // nobody picked one, so none is written
    await fireEvent.press(screen.getByRole('button', { name: 'Buddies only' }));
    expect(screen.queryByText(words)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Private' }));
    expect(rows()).toEqual([false, true, false, false]);
    expect(screen.getByText(words)).toBeTruthy(); // the server opens a private trip for the same people, so changing to it shuts nobody out
    await act(async () => { await fireEvent.press(screen.getByText('Save changes')); });
    expect(mockUpdateTrip.mock.calls.at(-1)![1]).toMatchObject({ visibility: 'private' });
    await fireEvent.press(screen.getByRole('button', { name: 'Invite only' })); // the way back
    expect(rows()).toEqual([true, false, false, false]);
  });

  // The first save may have landed without an answer. Then the trip is public, and a new name alone would leave it so.
  it('somebody who made a trip public, heard nothing and takes it back, sends that it is private, also with a new name', async () => {
    mockGetTrip.mockResolvedValue({ ...TRIP, visibility: 'private', showHeaderPublicly: false });
    mockUpdateTrip.mockRejectedValueOnce(new Error('Network request failed'));
    await renderLoaded();
    await fireEvent.press(screen.getByRole('button', { name: 'Public' }));
    await act(async () => { await fireEvent.press(screen.getByText('Save changes')); });
    expect(mockUpdateTrip.mock.calls[0]![1]).toMatchObject({ visibility: 'public' });
    expect(screen.getByText(UNCONFIRMED_CHANGE)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Private' }));
    await fireEvent.changeText(screen.getByDisplayValue('Lisbon'), 'Lisbon in spring');
    await act(async () => { await fireEvent.press(screen.getByText('Save changes')); });
    expect(mockUpdateTrip.mock.calls[1]![1]).toMatchObject({ title: 'Lisbon in spring', visibility: 'private', showHeaderPublicly: false });
  });

  it('CONTROL: a trip that is not open by invitation has the three choices', async () => {
    mockGetTrip.mockResolvedValue(TRIP);
    await renderLoaded();
    expect(screen.queryByRole('button', { name: 'Invite only' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Public' }).props.accessibilityState.selected).toBe(true);
  });

  it('can leave a direct editor link without a previous screen', async () => {
    mockGetTrip.mockResolvedValue(TRIP);
    await renderLoaded();
    await fireEvent.press(screen.getByLabelText('Back'));
    expect(router.replace).toHaveBeenCalledWith('/(tabs)/trips');
  });

  it.each([
    ['trip/[id]', 'trip-1', true],
    ['trip/[id]', 'different', false],
    ['search', 'trip-1', false],
    ['', '', false],
  ] as const)('returns from %s (%s) to one copy of the saved trip', async (name, id, reuse) => {
    mockPreviousRoute = name ? {name, params: {id}} : undefined;
    mockGetTrip.mockResolvedValue(TRIP);
    await renderLoaded();
    await act(async () => { await fireEvent.press(screen.getByText('Save changes')); });
    expect(mockUpdateTrip).toHaveBeenCalledTimes(1);
    if (reuse) {
      expect(router.back).toHaveBeenCalledTimes(1);
      expect(router.replace).not.toHaveBeenCalled();
    } else {
      expect(router.replace).toHaveBeenCalledWith('/trip/trip-1');
      expect(router.back).not.toHaveBeenCalled();
    }
  });

  it('does not pop a different screen if the editor loses focus before acknowledgement', async () => {
    mockPreviousRoute = { name: 'trip/[id]', params: { id: TRIP.id } };
    let finish!: (updated: typeof TRIP) => void;
    mockGetTrip.mockResolvedValue(TRIP);
    mockUpdateTrip.mockImplementationOnce(() => new Promise<typeof TRIP>(done => { finish=done; }));
    await renderLoaded();
    await act(async () => { fireEvent.press(screen.getByText('Save changes')); });
    expect(router.back).not.toHaveBeenCalled();
    mockEditorFocused = false;
    await act(async () => { finish(TRIP); });
    expect(router.replace).not.toHaveBeenCalled();
    expect(router.back).not.toHaveBeenCalled();
  });

  it('hides the old editor immediately while a different account reloads the trip', async () => {
    mockGetTrip.mockResolvedValueOnce({ ...TRIP, tripNotes: 'Owner only' })
      .mockReturnValueOnce(new Promise(() => {}));
    await renderLoaded();
    expect(screen.getByDisplayValue('Owner only')).toBeTruthy();
    mockUserId = 'other';
    await screen.rerender(<EditTrip />);
    expect(screen.queryByDisplayValue('Owner only')).toBeNull();
    expect(screen.queryByText('Save changes')).toBeNull();
  });

  it('does not restore a previous session draft or navigate on its late save', async () => {
    let resolve!: (row: typeof TRIP) => void;
    mockGetTrip.mockResolvedValue(TRIP);
    mockUpdateTrip.mockImplementationOnce(() => new Promise<typeof TRIP>(done => { resolve = done; }));
    await renderLoaded();
    await act(async () => { await fireEvent.changeText(screen.getByDisplayValue(TRIP.title), 'Old draft'); });
    await act(async () => { fireEvent.press(screen.getByText('Save changes')); });
    expect(mockUpdateTrip).toHaveBeenCalledTimes(1);
    mockRevision++;
    await screen.rerender(<EditTrip />);
    await act(async () => { resolve(TRIP); });
    expect(router.replace).not.toHaveBeenCalled();
    expect(screen.queryByDisplayValue('Old draft')).toBeNull();
    expect(screen.getByDisplayValue(TRIP.title)).toBeTruthy();
  });

  it('retires a pending destination lookup before it can write in another session', async () => {
    let resolve!: () => void;
    mockGetTrip.mockResolvedValue(TRIP);
    mockResolvePlace.mockImplementationOnce((place:unknown) => new Promise(done => { resolve = () => done(place); }));
    await renderLoaded();
    await act(async () => { fireEvent.press(screen.getByText('Save changes')); });
    expect(mockResolvePlace).toHaveBeenCalledTimes(1);
    mockRevision++;
    await screen.rerender(<EditTrip />);
    await act(async () => { resolve(); });
    expect(mockUpdateTrip).not.toHaveBeenCalled();
  });

  it('never uploads a cover selected by the previous account', async () => {
    let resolve!: () => void;
    mockGetTrip.mockResolvedValue(TRIP);
    mockPickCover.mockImplementationOnce(() => new Promise(done => {
      resolve = () => done([{ uri:'file:///photo.jpg', type:'image' }]);
    }));
    await renderLoaded();
    await act(async () => { fireEvent.press(screen.getByLabelText('Add cover photo or video')); });
    expect(mockPickCover).toHaveBeenCalledTimes(1);
    mockUserId = 'other';
    await screen.rerender(<EditTrip />);
    await act(async () => { resolve(); });
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it('ignores a late response that belongs to another trip', async () => {
    mockGetTrip.mockResolvedValue({ ...TRIP, id:'elsewhere' });
    await renderLoaded();
    expect(screen.queryByText('Save changes')).toBeNull();
    expect(screen.queryByDisplayValue(TRIP.title)).toBeNull();
  });

  it('a rename sends only the new title, preserving the reviewed trip and any newer settings', async () => {
    mockGetTrip.mockResolvedValue({ ...TRIP, coverUrl: 'stored.jpg', coverMediaType: 'image',
      startDate:'2027-02-02', endDate:'2027-02-05', tripNotes:'Private' });
    await renderLoaded();
    expect(screen.getByRole('button', { name: 'Change cover' }).props.accessibilityState).toMatchObject({ busy: false });
    expect(screen.getByRole('button', { name: 'Remove cover' })).toBeTruthy();
    await act(async () => { await fireEvent.changeText(screen.getByDisplayValue(TRIP.title), '  New title  '); });
    await act(async () => { fireEvent.press(screen.getByText('Save changes')); });
    expect(mockUpdateTrip).toHaveBeenCalledTimes(1);
    expect(mockUpdateTrip).toHaveBeenCalledWith(TRIP.id, { title:'New title' },
      { viewerId:'owner-1', isCurrent:expect.any(Function) });
  });

  it('a rename with a privacy change still submits the owner setting', async () => {
    mockGetTrip.mockResolvedValue(TRIP);
    await renderLoaded();
    await act(async () => { await fireEvent.changeText(screen.getByDisplayValue(TRIP.title), 'Changed'); });
    await act(async () => { await fireEvent(screen.getByLabelText('Let people ask to join'), 'valueChange', true); });
    await act(async () => { fireEvent.press(screen.getByText('Save changes')); });
    expect(mockUpdateTrip.mock.calls[0]![1]).toMatchObject({ title:'Changed',allowJoinRequests:true });
  });

  it('the owner sees both switches with their saved values, and saving sends them', async () => {
    mockGetTrip.mockResolvedValue(TRIP);
    await renderLoaded();
    const join = screen.getByLabelText('Let people ask to join');
    const discovery = screen.getByLabelText('Show this trip in discovery');
    expect(join.props.value).toBe(false);
    expect(discovery.props.value).toBe(true);
    await act(async () => { fireEvent(join, 'valueChange', true); });
    await act(async () => { fireEvent.press(screen.getByText('Save changes')); });
    await waitFor(() => expect(mockUpdateTrip).toHaveBeenCalledTimes(1));
    expect(mockUpdateTrip.mock.calls[0]![1]).toMatchObject({ allowJoinRequests: true, showInDiscovery: true });
  });

  it('discovery lists public trips only, so a private trip offers the join switch alone', async () => {
    mockGetTrip.mockResolvedValue({ ...TRIP, visibility: 'private', showHeaderPublicly: false });
    await renderLoaded();
    expect(screen.getByLabelText('Let people ask to join')).toBeTruthy();
    expect(screen.queryByLabelText('Show this trip in discovery')).toBeNull();
  });

  it('a private trip made public weeks later: before saving, the form says who finds it, and the setting that is on already is sent only as shown', async () => {
    mockGetTrip.mockResolvedValue({ ...TRIP, visibility: 'private', showHeaderPublicly: false });
    await renderLoaded();
    expect(screen.queryByText(/Discover and search/)).toBeNull();
    await act(async () => { fireEvent.press(screen.getByText('Public')); });
    expect(screen.getByLabelText('Show this trip in discovery').props.value).toBe(true);
    expect(screen.getByText('Anyone can open this trip. Other travelers can find it, and the names of its plans, in Discover and search.')).toBeTruthy();
    expect(screen.getByText(/names of its plans, when they browse and search/)).toBeTruthy();
    await act(async () => { fireEvent(screen.getByLabelText('Show this trip in discovery'), 'valueChange', false); });
    expect(screen.getByText('Anyone can open this trip. Discover and search do not show it.')).toBeTruthy();
    await act(async () => { fireEvent.press(screen.getByText('Save changes')); });
    expect(mockUpdateTrip.mock.calls[0]![1]).toMatchObject({ visibility: 'public', showInDiscovery: false });
  });

  it("a co-host sees neither (they are the owner's switches) and saving does not send them", async () => {
    mockUserId = 'cohost-1';
    mockGetTrip.mockResolvedValue(TRIP);
    mockGetTripMemberRole.mockResolvedValue('co_host');
    await renderLoaded();
    expect(screen.queryByLabelText('Let people ask to join')).toBeNull();
    expect(screen.queryByLabelText('Show this trip in discovery')).toBeNull();
    await act(async () => { fireEvent.press(screen.getByText('Save changes')); });
    await waitFor(() => expect(mockUpdateTrip).toHaveBeenCalledTimes(1));
    const sent = mockUpdateTrip.mock.calls[0]![1] as Record<string, unknown>;
    expect('allowJoinRequests' in sent).toBe(false);
    expect('showInDiscovery' in sent).toBe(false);
  });
});

describe('Edit trip — the saved dates', () => {
  const DATED = { ...TRIP, startDate: '2027-01-10', endDate: '2027-01-13' };
  beforeEach(() => {
    mockRevision = 0;
    mockPreviousRoute = undefined;
    mockEditorFocused = true;
    mockUserId = 'owner-1';
    jest.clearAllMocks();
    mockResolvePlace.mockReset().mockImplementation(async (place: unknown) => place);
    mockGetTrip.mockReset().mockResolvedValue(DATED);
    mockUpdateTrip.mockReset().mockResolvedValue({ ...TRIP });
  });

  const clearDates = () => act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Clear trip dates' })); });
  const choose = (start: string | null, end: string | null) => act(async () => { mockCalendar.onConfirm({ start, end }); });
  const save = () => act(async () => { fireEvent.press(screen.getByText('Save changes')); });
  // As the request body carries it: JSON drops undefined and keeps null.
  const sent = (call = 0) => JSON.parse(JSON.stringify(mockUpdateTrip.mock.calls[call]![1])) as Record<string, unknown>;
  const datesSent = (call = 0) => { const { startDate, endDate } = sent(call); return { startDate, endDate }; };

  it('clearing sends an explicit null for both dates', async () => {
    await renderLoaded();
    await clearDates();
    expect(screen.getByText('Add start & end dates')).toBeTruthy();
    await save();
    expect(datesSent()).toStrictEqual({ startDate: null, endDate: null });
    expect(router.replace).toHaveBeenCalledWith('/trip/trip-1');
  });

  it('dropping only the end date keeps the start and clears the end', async () => {
    await renderLoaded();
    await choose('2027-01-10', null);
    await save();
    expect(datesSent()).toStrictEqual({ startDate: '2027-01-10', endDate: null });
  });

  it('a replacement range chosen after clearing is what is sent', async () => {
    await renderLoaded();
    await clearDates();
    expect(mockCalendar.value).toEqual({ start: null, end: null });
    await choose('2027-03-01', '2027-03-04');
    await save();
    expect(datesSent()).toStrictEqual({ startDate: '2027-03-01', endDate: '2027-03-04' });
  });

  it('an undated trip offers nothing to clear, sends no dates, and takes new ones', async () => {
    mockGetTrip.mockResolvedValue(TRIP);
    mockUpdateTrip.mockResolvedValueOnce(null);
    await renderLoaded();
    expect(screen.queryByRole('button', { name: 'Clear trip dates' })).toBeNull();
    await save();
    expect('startDate' in sent() || 'endDate' in sent()).toBe(false);
    await choose('2027-03-01', '2027-03-04');
    await save();
    expect(datesSent(1)).toStrictEqual({ startDate: '2027-03-01', endDate: '2027-03-04' });
  });

  it.each(['untouched', 'cleared and put back'])('an edit to the notes leaves a schedule that was %s out of the request', async how => {
    await renderLoaded();
    if (how !== 'untouched') { await clearDates(); await choose(DATED.startDate, DATED.endDate); }
    await act(async () => { fireEvent.changeText(screen.getByPlaceholderText(/Add notes/), 'Bring a coat'); });
    await save();
    expect(sent()).toMatchObject({ tripNotes: 'Bring a coat' });
    expect('startDate' in sent() || 'endDate' in sent()).toBe(false);
  });

  it('a rename together with a clear sends both', async () => {
    await renderLoaded();
    await act(async () => { fireEvent.changeText(screen.getByDisplayValue(TRIP.title), 'Someday'); });
    await clearDates();
    await save();
    expect(sent()).toMatchObject({ title: 'Someday', startDate: null, endDate: null });
  });

  it.each(['refused', 'failed'])('a %s save keeps the cleared dates on screen and the retry sends them again', async how => {
    if (how === 'refused') mockUpdateTrip.mockResolvedValueOnce(null);
    else mockUpdateTrip.mockRejectedValueOnce(new Error('Network request failed'));
    await renderLoaded();
    await clearDates();
    await save();
    expect(router.replace).not.toHaveBeenCalled();
    expect(screen.getByText(how === 'refused' ? 'Could not save changes. Try again.' : UNCONFIRMED_CHANGE)).toBeTruthy();
    expect(screen.getByText('Add start & end dates')).toBeTruthy();
    await save();
    expect(datesSent(1)).toStrictEqual({ startDate: null, endDate: null });
    expect(router.replace).toHaveBeenCalledTimes(1);
  });

  it('putting the dates back after a clear whose reply was lost states them, because the clear may have landed', async () => {
    mockUpdateTrip.mockRejectedValueOnce(new Error('Network request failed'));
    await renderLoaded();
    await clearDates();
    await save();
    await choose(DATED.startDate, DATED.endDate);
    await act(async () => { fireEvent.changeText(screen.getByDisplayValue(TRIP.title), 'Renamed'); });
    await save();
    expect(sent(1)).toMatchObject({ title: 'Renamed', startDate: DATED.startDate, endDate: DATED.endDate });
  });

  it.each(['viewer', 'trip'])('a late reply to a clear does not navigate or alter the editor after the %s changes', async what => {
    let finish!: (row: unknown) => void;
    mockUpdateTrip.mockImplementationOnce(() => new Promise(done => { finish = done; }));
    await renderLoaded();
    await clearDates();
    await save();
    expect(router.replace).not.toHaveBeenCalled();
    const { isCurrent } = mockUpdateTrip.mock.calls[0]![2] as { isCurrent: () => boolean };
    expect(isCurrent()).toBe(true);
    if (what === 'viewer') { mockUserId = 'owner-2'; mockGetTrip.mockResolvedValue({ ...DATED, ownerId: 'owner-2' }); }
    else { mockTripId = 'trip-2'; mockGetTrip.mockResolvedValue({ ...DATED, id: 'trip-2' }); }
    try {
      await screen.rerender(<EditTrip />);
      await act(async () => { finish({ ...TRIP }); });
      expect(isCurrent()).toBe(false);
      expect(router.replace).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Clear trip dates' })).toBeTruthy();
    } finally { mockTripId = 'trip-1'; }
  });

  it('opens and clears each picker through its own named control, and clearing opens neither', async () => {
    await renderLoaded();
    const open = screen.getByRole('button', { name: /^Trip dates: .*2027/ });
    const clear = screen.getByRole('button', { name: 'Clear trip dates' });
    const openPlace = screen.getByRole('button', { name: 'Destination: Lisbon, Portugal' });
    const clearPlace = screen.getByRole('button', { name: 'Clear destination' });
    for (const [outer, inner] of [[open, clear], [openPlace, clearPlace]] as const) {
      for (let node = inner.parent; node; node = node.parent) expect(node).not.toBe(outer);
      expect(StyleSheet.flatten(outer.props.style).minHeight).toBeGreaterThanOrEqual(48);
      expect(StyleSheet.flatten(inner.props.style)).toMatchObject({ width: 48, minHeight: 48 });
    }
    await clearDates();
    await act(async () => { fireEvent.press(clearPlace); });
    expect(mockCalendar.visible).toBe(false);
    expect(mockPlacePicker.visible).toBe(false);
    await save();
    expect(screen.getByText('Destination is required.')).toBeTruthy();
    expect(mockUpdateTrip).not.toHaveBeenCalled();
    await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Trip dates: Add start & end dates' })); });
    await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Destination: Choose a city…' })); });
    expect(mockCalendar.visible).toBe(true);
    expect(mockPlacePicker.visible).toBe(true);
  });

  it('a trip with only an end date says so rather than asking for dates', async () => {
    mockGetTrip.mockResolvedValue({ ...TRIP, endDate: '2027-01-13' });
    await renderLoaded();
    expect(screen.getByRole('button', { name: /^Trip dates: Until .*2027/ })).toBeTruthy();
  });
});
