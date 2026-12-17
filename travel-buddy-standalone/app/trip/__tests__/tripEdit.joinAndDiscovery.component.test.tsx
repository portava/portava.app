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
 * Run with: npx jest app/trip/__tests__/tripEdit.joinAndDiscovery.component.test.tsx
 */
import React from 'react';
import { render, act, screen, fireEvent, waitFor } from '@testing-library/react-native';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { canGoBack: jest.fn(() => false), push: jest.fn(), back: jest.fn(), replace: jest.fn() },
  useLocalSearchParams: () => ({ id: 'trip-1' }),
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

// NOTE: intentionally exhaustive — the pickers are full modals, closed throughout.
jest.mock('../../../src/components/selectors/GlobalCalendarPicker', () => ({ GlobalCalendarPicker: () => null }));
// NOTE: intentionally exhaustive — the pickers are full modals, closed throughout.
jest.mock('../../../src/components/selectors/GlobalPlacePicker', () => ({ GlobalPlacePicker: () => null }));

import { router } from 'expo-router';
import EditTrip from '../edit.tsx';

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
