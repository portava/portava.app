/**
 * A card of a trip's saved places that stands for a crewmate's save: whose it
 * is, who may remove it, and that no second tap reaches it by accident. The
 * real section, hook and trip sync, over a list the test's own server keeps.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { TripSavedPlacesSection } from '../../components/TripPage.tsx';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { _setTestDeps, applyTripSaveToggle } from '../../features/trips/savedPlaces/tripSavedPlacesSync.ts';

let mockFocus: () => void = () => {};
jest.mock('expo-router', () => {
  const React = require('react');
  return {
    router: { push: jest.fn() },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useFocusEffect: (cb: () => void) => { mockFocus = cb; React.useEffect(() => { cb(); }, []); },
  };
});
jest.mock('../../services/discoveryBookmarks.ts', () => ({
  ...jest.requireActual('../../services/discoveryBookmarks.ts'),
  listSaved: jest.fn(async () => []), listLocalSaved: jest.fn(async () => []), removeSavedFromList: jest.fn(async () => undefined),
  clearAllSaved: jest.fn(async () => undefined),
}));
jest.mock('../../services/trips.ts', () => ({ ...jest.requireActual('../../services/trips.ts'), getTrip: jest.fn() }));
jest.mock('../../features/trips/shared/auth.ts', () => ({
  ...jest.requireActual('../../features/trips/shared/auth.ts'), isConfigured: () => true, apiBase: () => 'http://api.test', bearerToken: async () => 'token',
}));
jest.mock('../../features/trips/shared/tripApi.ts', () => ({
  ...jest.requireActual('../../features/trips/shared/tripApi.ts'), readTripJson: jest.fn(), sendTripWrite: jest.fn(),
}));

const trip = (jest.requireMock('../../services/trips.ts') as { getTrip: jest.Mock }).getTrip;
const api = jest.requireMock('../../features/trips/shared/tripApi.ts') as { readTripJson: jest.Mock; sendTripWrite: jest.Mock };
const row = (id: string, placeId: string, user: string) =>
  ({ id, place_id: placeId, place_name: 'Noodles', place_type: 'food', lat: null, lng: null, notes: null, user_id: user, saved_at: '2026-09-20T00:00:00Z' });
const bookmarks = jest.requireMock('../../services/discoveryBookmarks.ts') as Record<string, jest.Mock>;
/** What the device itself holds of the place. */
const copy = { id: 'p', name: 'Noodles', category: 'food', type: null, address: null, savedAt: 1, listId: 't1' };
const X = 'saved-place-remove-p';
const CREW = 'Saved by a crewmate';
const DONE = { state: 'done', data: null, status: 204 };

let alertSpy: jest.SpyInstance;
const sent = () => api.sendTripWrite.mock.calls.map(([method, path]) => `${method} ${String(path).split('/').at(-1)}`);
const answer = (text: string) => act(async () => {
  (alertSpy.mock.calls.at(-1)![2] as Array<{ text: string; onPress?: () => void }>).find((b) => b.text === text)!.onPress?.();
});
async function show(rows: unknown[], as: 'owner' | 'member') {
  api.readTripJson.mockResolvedValue({ state: 'ok', data: { savedPlaces: rows } });
  trip.mockResolvedValue({ id: 't1', ownerId: as === 'owner' ? 'me' : 'ann' });
  await render(<TripSavedPlacesSection tripId="t1" />);
  await waitFor(() => expect(screen.getAllByText('Noodles').length).toBeGreaterThan(0));
}

beforeEach(() => {
  jest.clearAllMocks();
  setDiscoveryViewerFromSession('me');
  _setTestDeps({
    accountId: async () => 'me', getItem: async () => null, setItem: async () => {}, removeLocal: async () => {}, ensureLocal: async () => {},
  });
  api.sendTripWrite.mockResolvedValue(DONE);
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => { alertSpy.mockRestore(); _setTestDeps(null); setDiscoveryViewerFromSession(null); });

it('the owner taps X twice: their own save goes, and the card says that a crewmate\'s is left', async () => {
  let finish!: () => void;
  api.sendTripWrite.mockReturnValueOnce(new Promise((done) => { finish = () => done(DONE); }));
  await show([row('e-own', 'p', 'me'), row('e-crew', 'p', 'crew')], 'owner');
  expect(screen.queryByText(CREW)).toBeNull();
  await fireEvent.press(screen.getByTestId(X));
  expect(await screen.findByText(CREW)).toBeTruthy();
  await fireEvent.press(await screen.findByTestId(X));
  expect(alertSpy).not.toHaveBeenCalled();
  await act(async () => { finish(); });
  expect(sent()).toEqual(['DELETE e-own']);
});

it('a later tap asks the owner first, and deletes the crewmate\'s save only on "Remove"', async () => {
  await show([row('e-crew', 'p', 'crew')], 'owner');
  expect(screen.getByText(CREW)).toBeTruthy();
  await fireEvent.press(await screen.findByTestId(X));
  expect(alertSpy.mock.calls[0]!.slice(0, 2)).toEqual([
    "Remove a crewmate's save?", 'A crewmate saved Noodles to this trip. If you remove it, their save is deleted.',
  ]);
  await answer('Cancel');
  expect(sent()).toEqual([]);
  await fireEvent.press(screen.getByTestId(X));
  await answer('Remove');
  expect(sent()).toEqual(['DELETE e-crew']);
  await waitFor(() => expect(screen.queryByText('Noodles')).toBeNull());
  expect(bookmarks.removeSavedFromList).not.toHaveBeenCalled(); // A copy here would be the owner's own save, not sent yet.
});

it('nothing is deleted for somebody who signed in while the question was open', async () => {
  await show([row('e-crew', 'p', 'crew')], 'owner');
  await fireEvent.press(await screen.findByTestId(X));
  setDiscoveryViewerFromSession('ben');
  await answer('Remove');
  expect(sent()).toEqual([]);
});

it('a member who is not the owner removes their own save, and gets no X on what is left', async () => {
  await show([row('e-own', 'p', 'me'), row('e-crew', 'p', 'crew')], 'member');
  await fireEvent.press(screen.getByTestId(X));
  expect(await screen.findByText(CREW)).toBeTruthy();
  await waitFor(() => expect(trip).toHaveBeenCalledWith('t1'));
  await act(async () => {});
  expect(screen.queryByTestId(X)).toBeNull();
  expect(sent()).toEqual(['DELETE e-own']);
  expect(alertSpy).not.toHaveBeenCalled();
});

it('offers no X on a crewmate\'s save while it is not known who owns the trip, and does not ask when every save is one\'s own', async () => {
  await show([row('e-own', 'p', 'me')], 'owner');
  expect(screen.getByTestId(X)).toBeTruthy();
  expect(trip).not.toHaveBeenCalled();
  await screen.unmount();
  api.readTripJson.mockResolvedValue({ state: 'ok', data: { savedPlaces: [row('e-crew', 'p', 'crew')] } });
  trip.mockRejectedValue(new Error('offline'));
  await render(<TripSavedPlacesSection tripId="t1" />);
  expect(await screen.findByText(CREW)).toBeTruthy();
  await act(async () => {});
  expect(screen.queryByTestId(X)).toBeNull();
  // The person comes back to the page, and now the trip can be read.
  trip.mockResolvedValue({ id: 't1', ownerId: 'me' });
  await act(async () => { mockFocus(); });
  expect(await screen.findByTestId(X)).toBeTruthy();
});

it('two questions about one save, both answered "Remove", do not hide the save of the next crewmate', async () => {
  await show([row('e-crew', 'p', 'crew'), row('e-cat', 'p', 'cat')], 'owner');
  await fireEvent.press(await screen.findByTestId(X));
  await fireEvent.press(screen.getByTestId(X));
  expect(alertSpy).toHaveBeenCalledTimes(2);
  const remove = alertSpy.mock.calls.map((call) => (call[2] as Array<{ text: string; onPress?: () => void }>)[1]!.onPress!);
  await act(async () => { remove[0]!(); });
  api.sendTripWrite.mockResolvedValue({ state: 'refused', status: 404, reason: 'not_found', detail: 'Saved place not found' });
  await act(async () => { remove[1]!(); });
  expect(sent()).toEqual(['DELETE e-crew', 'DELETE e-crew']);
  expect(screen.getByText(CREW)).toBeTruthy();
});

describe('a removal whose answer is long in coming', () => {
  const save = [row('e-own', 'p', 'me')];
  const comeBack = () => act(async () => { mockFocus(); });
  const xState = () => screen.getByTestId(X).props.accessibilityState;
  /** Reads what the device holds, and holds the answer of the trip's list. */
  const comeBackSlowly = async () => {
    let read!: (list: unknown) => void;
    api.readTripJson.mockReturnValueOnce(new Promise((done) => { read = done; }));
    await comeBack();
    return (list: unknown) => act(async () => { read(list); });
  };
  const list = (...rows: unknown[]) => ({ state: 'ok', data: { savedPlaces: rows } });
  const TEA = { ...row('e-2', 'q', 'crew'), place_name: 'Tea' };
  /** The device's own list and its acknowledgements, as they are on a phone. Tells what is acknowledged, and what a sync dropped. */
  const keepOnDevice = (...copies: unknown[]) => {
    const [stored, dropped]: [Map<string, string>, string[]] = [new Map(), []];
    _setTestDeps({
      accountId: async () => 'me', getItem: async (k) => stored.get(k) ?? null, setItem: async (k, v) => { stored.set(k, v); },
      removeLocal: async (id) => { dropped.push(id); }, ensureLocal: async () => {},
    });
    bookmarks.listLocalSaved!.mockResolvedValue(copies);
    return { dropped, acked: () => [...stored.values()].flatMap((ids) => JSON.parse(ids)) };
  };
  const clearAll = async () => {
    await fireEvent.press(screen.getByText('Clear all'));
    await answer('Clear all');
  };
  afterEach(() => { bookmarks.listLocalSaved!.mockResolvedValue([]); });
  /** Holds the answer of the next change to the trip. */
  const holdChange = () => {
    let finish!: (w: unknown) => void;
    api.sendTripWrite.mockReturnValueOnce(new Promise((done) => { finish = done; }));
    return (w: unknown) => act(async () => { finish(w); });
  };
  const removeSlowly = async () => {
    const finish = holdChange();
    await fireEvent.press(screen.getByTestId(X));
    return finish;
  };

  it('shows the X at work when the card is back, says after a time that it failed, and can then be tried again', async () => {
    await show(save, 'owner');
    jest.useFakeTimers();
    try {
      await removeSlowly();
      expect(screen.queryByText('Noodles')).toBeNull();
      await comeBack(); // The server still holds the save.
      expect(screen.getByText('Noodles')).toBeTruthy();
      expect(xState()).toEqual({ disabled: true, busy: true });
      expect(screen.getByLabelText('Still removing a save of Noodles')).toBeTruthy();
      await fireEvent.press(screen.getByTestId(X));
      expect(sent()).toEqual(['DELETE e-own']);
      await act(async () => { await jest.advanceTimersByTimeAsync(29_000); });
      expect(alertSpy).not.toHaveBeenCalled();
      await act(async () => { await jest.advanceTimersByTimeAsync(1_000); });
      expect(alertSpy.mock.calls.map((call) => call[1])).toEqual(["Couldn't remove this place. Please try again."]);
      expect(api.sendTripWrite.mock.calls[0]![3].signal.aborted).toBe(true);
      expect(xState()).toEqual({ disabled: false, busy: false });
      await fireEvent.press(screen.getByTestId(X));
      expect(sent()).toEqual(['DELETE e-own', 'DELETE e-own']);
      expect(screen.queryByText('Noodles')).toBeNull();
    } finally { jest.useRealTimers(); }
  });

  it('takes the place away again when the page had read it back meanwhile, or reads it back from before', async () => {
    const { acked } = keepOnDevice();
    await show(save, 'owner');
    expect(acked()).toEqual(['p']);
    const finish = await removeSlowly();
    await comeBack();
    expect(screen.getByText('Noodles')).toBeTruthy();
    const answerRead = await comeBackSlowly();
    await finish(DONE);
    await answerRead(list(...save));
    expect(screen.queryByText('Noodles')).toBeNull();
    expect(acked()).toEqual([]);
    expect(alertSpy).not.toHaveBeenCalled();
    // Saved again, it is another row.
    api.readTripJson.mockResolvedValue({ state: 'ok', data: { savedPlaces: [row('e-new', 'p', 'me')] } });
    await comeBack();
    expect(screen.getByText('Noodles')).toBeTruthy();
  });

  it('does the same while only the device\'s own copy can be shown', async () => {
    await show(save, 'owner');
    const finish = await removeSlowly();
    bookmarks.listSaved!.mockResolvedValueOnce([copy]);
    api.readTripJson.mockResolvedValueOnce({ state: 'unavailable', detail: 'offline' });
    await comeBack();
    expect(screen.getByText('Noodles')).toBeTruthy();
    expect(screen.getByText('Saved Places')).toBeTruthy();
    expect(screen.getByText('This device only')).toBeTruthy();
    expect(xState()).toEqual({ disabled: true, busy: true });
    bookmarks.listSaved!.mockResolvedValueOnce([copy]);
    const answerRead = await comeBackSlowly();
    await finish(DONE);
    expect(bookmarks.removeSavedFromList).toHaveBeenCalledWith('p', 't1');
    expect(screen.queryByText('Noodles')).toBeNull();
    await answerRead({ state: 'unavailable', detail: 'offline' });
    expect(screen.queryByText('Noodles')).toBeNull();
  });

  it('keeps a place in sight of which only one of two saves could be deleted, also when another place goes', async () => {
    const uuid = '5e000000-0000-4000-8000-0000000000aa';
    await show([row('e1', `place:${uuid}`, 'me'), row('e2', `db/${uuid}`, 'me'), { ...row('e3', 'p', 'me'), place_name: 'Tea' }], 'owner');
    api.sendTripWrite.mockResolvedValueOnce(DONE).mockResolvedValueOnce({ state: 'unavailable', detail: 'offline' });
    await fireEvent.press(screen.getByTestId(`saved-place-remove-place:${uuid}`));
    expect(sent()).toEqual(['DELETE e1', 'DELETE e2']);
    expect(screen.getByText('Noodles')).toBeTruthy();
    await fireEvent.press(screen.getByTestId(X));
    expect(screen.queryByText('Tea')).toBeNull();
    expect(screen.getByText('Noodles')).toBeTruthy();
  });

  it('keeps what was read meanwhile when it fails', async () => {
    await show(save, 'owner');
    const finish = await removeSlowly();
    api.readTripJson.mockResolvedValue(list(...save, TEA));
    await comeBack();
    await finish({ state: 'unavailable', detail: 'offline' });
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Noodles')).toBeTruthy();
    expect(screen.getByText('Tea')).toBeTruthy();
    expect(xState()).toEqual({ disabled: false, busy: false });
  });

  it('does not save the place again from what the device held before', async () => {
    keepOnDevice(copy);
    await show(save, 'owner');
    const finish = await removeSlowly();
    const answerRead = await comeBackSlowly(); // The device still has the place.
    bookmarks.listLocalSaved!.mockResolvedValue([]);
    await finish(DONE);
    await answerRead(list()); // The trip no longer has it.
    expect(sent()).toEqual(['DELETE e-own']);
    expect(screen.queryByText('Noodles')).toBeNull();
    // Saved again, and only on the device so far, it is sent.
    bookmarks.listLocalSaved!.mockResolvedValue([copy]);
    api.readTripJson.mockResolvedValue(list());
    api.sendTripWrite.mockResolvedValueOnce({ state: 'done', data: row('e-new', 'p', 'me'), status: 201 });
    await comeBack();
    expect(sent()).toEqual(['DELETE e-own', 'POST saved-places']);
    expect(screen.getByText('Noodles')).toBeTruthy();
  });

  it('nor when the removal ends before the trip was even asked', async () => {
    keepOnDevice(copy);
    await show(save, 'owner');
    const finish = await removeSlowly();
    let answerWishlist!: (places: unknown[]) => void;
    bookmarks.listSaved!.mockReturnValueOnce(new Promise((done) => { answerWishlist = done; }));
    await comeBack();
    await finish(DONE);
    api.readTripJson.mockResolvedValue(list());
    await act(async () => { answerWishlist([copy]); });
    expect(sent()).toEqual(['DELETE e-own']);
    expect(screen.queryByText('Noodles')).toBeNull();
  });

  it('takes back a save that was still being sent when the picker removed it', async () => {
    keepOnDevice(copy);
    api.sendTripWrite.mockResolvedValueOnce({ state: 'unavailable', detail: 'offline' });
    api.readTripJson.mockResolvedValue(list());
    await render(<TripSavedPlacesSection tripId="t1" />);
    expect(await screen.findByText('Noodles')).toBeTruthy();
    const finish = holdChange();
    await comeBack();
    expect(await applyTripSaveToggle('t1', copy, false)).toEqual({ state: 'synced' }); // The trip does not have it yet.
    expect(sent()).toEqual(['POST saved-places', 'POST saved-places']);
    await finish({ state: 'done', data: row('e-new', 'p', 'me'), status: 201 });
    expect(sent().at(-1)).toBe('DELETE e-new');
    expect(screen.queryByText('Noodles')).toBeNull();
  });

  it('is the same for "Clear all", which leaves a crewmate\'s place in sight', async () => {
    const { acked } = keepOnDevice(copy);
    await show([...save, TEA], 'member');
    const finish = holdChange();
    await clearAll();
    expect(screen.queryByText('Noodles')).toBeNull();
    expect(screen.getByText('Tea')).toBeTruthy();
    await comeBack(); // The server still holds the save.
    expect(xState()).toEqual({ disabled: true, busy: true });
    await finish(DONE);
    expect(bookmarks.clearAllSaved.mock.calls).toEqual([['t1']]); // This trip's list, not every saved place.
    expect(screen.queryByText('Noodles')).toBeNull();
    expect(screen.getByText('Tea')).toBeTruthy();
    expect(acked()).toEqual([]);
    expect(alertSpy).toHaveBeenCalledTimes(1); // Only the question.
  });

  it('and "Clear all" does not save a place again either', async () => {
    keepOnDevice(copy);
    await show(save, 'member');
    const finish = holdChange();
    await clearAll();
    const answerRead = await comeBackSlowly(); // The device still has the place.
    await finish(DONE);
    await answerRead(list());
    expect(sent()).toEqual(['DELETE e-own']);
    expect(screen.queryByText('Noodles')).toBeNull();
  });

  it('keeps away what "Clear all" did remove before it failed, and keeps the rest', async () => {
    const mine = { ...TEA, user_id: 'me' };
    const { dropped } = keepOnDevice(copy, { ...copy, id: 'q', name: 'Tea' });
    await show([...save, mine], 'member');
    api.sendTripWrite.mockResolvedValueOnce(DONE).mockResolvedValueOnce({ state: 'unavailable', detail: 'offline' });
    await clearAll();
    expect(alertSpy.mock.calls.at(-1)![1]).toBe("Couldn't clear your saved places. Please try again.");
    expect(bookmarks.clearAllSaved).not.toHaveBeenCalled();
    expect(screen.queryByText('Noodles')).toBeNull();
    expect(screen.getByText('Tea')).toBeTruthy();
    api.readTripJson.mockResolvedValue(list(mine)); // The device still has a copy of both.
    await comeBack();
    expect(sent()).toEqual(['DELETE e-own', 'DELETE e-2']);
    expect(dropped).toEqual(['p']);
    expect(screen.queryByText('Noodles')).toBeNull();
    expect(screen.getByText('Tea')).toBeTruthy();
  });
});
