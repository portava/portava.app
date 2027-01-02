/**
 * MeetingPointCard with a screen reader. Its four icon buttons had no name and no role, and nothing said
 * what the venue row does, or that a save was still running.
 *
 * Every button is found by role and name and then used, and each press is checked by what comes of it.
 * The card, its sheet, the place search and the service are the real ones. Played are the network, the maps
 * app and the phone itself (iphoneSheets.tsx). What reaches a browser is in the webrender test beside this one.
 */
import React from 'react';
import { Alert, Linking } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { expectSeparateAction } from '../../../__fixtures__/accessibilityGroup.ts';
import type { MeetingPoint } from '../../../services/circle.ts';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';
import { MOVE_MS, phone, wait } from '../../__tests__/iphoneSheets.tsx';
import { MeetingPointCard } from '../MeetingPointCard.tsx';

// NOTE: intentional stub — sheets as an iPhone shows them.
jest.mock('react-native/Libraries/Modal/Modal', () => ({ __esModule: true, default: require('../../__tests__/iphoneSheets.tsx').IphoneModal }));
jest.mock('../../../lib/supabase.ts', () => require('../../../services/__tests__/observedAuthStub.ts'));
jest.mock('../../../services/apiToken.ts', () => ({ ...jest.requireActual('../../../services/apiToken.ts'), freshToken: async () => 'token' }));
// NOTE: intentional stub — the shared entry for a place needs the server; without it the place goes on as it was found.
jest.mock('../../../lib/location/resolveCanonical.ts', () => ({ resolveCanonicalPlace: async (place: unknown) => place }));

const POINT: MeetingPoint = {
  id: 'p', venueLabel: 'Old Bar', approximateLabel: 'Makati CBD', description: null, lat: 14.55, lng: 121.02,
  createdAt: '2030-01-01T00:00:00Z', updatedAt: '2030-01-01T00:00:00Z',
};
const ADDRESS = 'https://api.test/api/circle/contexts/trip/trip-1/meeting-point';
const SAVE = 'Save meeting point';
const CLOSE = 'Close meeting point editor';

const button = (name: string) => screen.getByRole('button', { name });
const press = async (name: string) => { await act(async () => { fireEvent.press(button(name)); }); };
const inState = (name: string, state: { busy: boolean; disabled: boolean }) => screen.queryByRole('button', { name, ...state }) !== null;
/** Only what is drawn in a sheet that is really on the screen is found. */
const searching = () => screen.queryByLabelText('Close place picker') !== null;
const editing = () => screen.queryByRole('button', { name: CLOSE }) !== null;
const phoneNow = () => [phone.page.up?.state ?? 'none', phone.frozen];

let sent: { method?: string; url: string; body: unknown }[];
let answer: (status: number, body: object) => Promise<void>;
let loseConnection: () => Promise<void>;
let openMaps: jest.SpyInstance;
let told: jest.SpyInstance;
const realFetch = globalThis.fetch;
const realBase = process.env.EXPO_PUBLIC_API_BASE_URL;

function Page({ first }: { first: MeetingPoint | null }) {
  const [point, setPoint] = React.useState(first);
  return <MeetingPointCard meetingPoint={point} contextType="trip" contextId="trip-1" onUpdate={setPoint} showUpdateAction />;
}
const show = (first: MeetingPoint | null) => render(
  <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 44, bottom: 34, left: 0, right: 0 } }}><Page first={first} /></SafeAreaProvider>,
);
async function openSheet(first: MeetingPoint | null) {
  await show(first);
  await press(first ? 'Update meeting point' : 'Set meeting point');
  await wait(MOVE_MS + 50);
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  phone.reset();
  setDiscoveryViewerFromSession('owner');
  seedObservedOwnerSession('owner', 'session');
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  openMaps = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
  told = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  sent = [];
  globalThis.fetch = jest.fn((url: unknown, init: RequestInit = {}) => {
    if (!String(url).endsWith('/meeting-point')) return Promise.reject(new Error('offline')); // the place search
    sent.push({ method: init.method, url: String(url), body: JSON.parse(String(init.body)) });
    return new Promise((resolve, reject) => {
      answer = (status, body) => act(async () => { resolve({ status, ok: status < 300, json: async () => body }); });
      loseConnection = () => act(async () => { reject(new Error('Network request failed')); });
    });
  }) as unknown as typeof fetch;
});
afterEach(async () => {
  await cleanup();
  await jest.runOnlyPendingTimersAsync();
  jest.useRealTimers();
  jest.restoreAllMocks();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  globalThis.fetch = realFetch;
  if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
});

describe('on the card', () => {
  it.each([
    ['the pin of a venue', POINT, 'Directions to Old Bar', 'https://maps.google.com/maps?daddr=14.55,121.02'],
    ['an area without a pin', { ...POINT, venueLabel: null, lat: null, lng: null }, 'Directions to Makati CBD', 'https://maps.google.com/?q=Makati%20CBD'],
  ])('directions open the maps app at %s', async (_where, point, name, address) => {
    await show(point);
    expectSeparateAction(button(name));
    await press(name);
    expect(openMaps.mock.calls).toEqual([[address]]);
  });

  it.each([['Update meeting point', POINT], ['Set meeting point', null]])('"%s" opens the sheet of that title', async (name, point) => {
    await show(point);
    const titled = () => screen.queryAllByText(name).length, onThePage = titled(); // the button may say its name in words too
    expect(editing()).toBe(false);
    expectSeparateAction(button(name));
    await press(name);
    await wait(MOVE_MS + 50);
    expect(editing()).toBe(true);
    expect(titled()).toBe(onThePage + 1);
  });
});

describe('in the sheet', () => {
  it('Close closes it and saves nothing', async () => {
    await openSheet(POINT);
    expectSeparateAction(button(CLOSE));
    await press(CLOSE);
    await wait(2 * MOVE_MS);
    expect([editing(), ...phoneNow(), sent.length]).toEqual([false, 'none', false, 0]);
  });

  it.each([
    ['changes the point there is', POINT, 'PATCH', { venueLabel: 'Old Bar', approximateLabel: 'Makati CBD' }],
    ['sets the first one', null, 'POST', { venueLabel: null, approximateLabel: null }],
  ])('Save %s', async (_what, point, method, rest) => {
    await openSheet(point);
    expectSeparateAction(button(SAVE));
    await act(async () => { fireEvent.changeText(screen.getByPlaceholderText('Extra directions or context…'), 'Blue door'); });
    await press(SAVE);
    expect(sent).toEqual([{ method, url: ADDRESS, body: { ...rest, description: 'Blue door' } }]);
    await answer(200, { ...POINT, description: 'Blue door' });
    await wait(2 * MOVE_MS);
    expect([editing(), ...phoneNow()]).toEqual([false, 'none', false]);
    expect(screen.getByText('Blue door')).toBeTruthy();
    expect(button('Update meeting point')).toBeTruthy();
  });

  it('the venue row says what it does and which venue is chosen, and opens the search', async () => {
    await openSheet(null);
    expectSeparateAction(button('Search for a venue'));
    await press('Search for a venue');
    await wait(MOVE_MS + 50);
    expect(searching()).toBe(true);
    await act(async () => { fireEvent.press(screen.getAllByText('Tokyo').at(-1)!); });
    await wait(MOVE_MS + 50);
    expect(searching()).toBe(false);
    await press('Change venue, Tokyo, Japan');
    await wait(MOVE_MS + 50);
    expect(searching()).toBe(true);
  });

  it('the venue row knows the venue of a point that is there, and Directions follow it to a new one', async () => {
    await openSheet(POINT);
    await press('Change venue, Old Bar');
    await wait(MOVE_MS + 50);
    await act(async () => { fireEvent.press(screen.getAllByText('Tokyo').at(-1)!); });
    await wait(MOVE_MS + 50);
    expect(button('Change venue, Tokyo, Japan')).toBeTruthy();
    await press(SAVE);
    await answer(200, { ...POINT, venueLabel: 'Tokyo, Japan', lat: null, lng: null });
    await wait(2 * MOVE_MS);
    await press('Directions to Tokyo, Japan');
    expect(openMaps.mock.calls).toEqual([['https://maps.google.com/maps?daddr=35.689,139.691']]);
  });
});

describe('while a save runs', () => {
  const ROW = 'Change venue, Old Bar';
  const READY = { busy: false, disabled: false };
  const RESTS = { busy: false, disabled: true };
  beforeEach(async () => {
    await openSheet(POINT);
    expect([inState(SAVE, READY), inState(ROW, READY)]).toEqual([true, true]);
    await press(SAVE);
  });

  it('Save keeps its name, says that it is busy and disabled, and sends nothing twice', async () => {
    expect(inState(SAVE, { busy: true, disabled: true })).toBe(true);
    await press(SAVE);
    expect(sent).toHaveLength(1);
  });

  it('the venue row says that it rests, and opens nothing', async () => {
    expect(inState(ROW, RESTS)).toBe(true);
    await press(ROW);
    await wait(MOVE_MS + 50);
    expect(searching()).toBe(false);
  });

  it.each([
    ['refused', () => answer(500, { error: 'db_error' })],
    ['lost on the way', () => loseConnection()],
  ])('when it is %s, both are ready for another try', async (_what, end) => {
    await end();
    expect(told.mock.calls.map(([title]) => title)).toEqual(['Could not save']);
    expect([editing(), inState(SAVE, READY), inState(ROW, READY)]).toEqual([true, true, true]);
    await press(SAVE);
    expect(sent).toHaveLength(2);
  });

  it('when it was changed elsewhere meanwhile, the card shows what is there now', async () => {
    const sending = globalThis.fetch;
    globalThis.fetch = jest.fn(async () => ({ status: 200, ok: true, json: async () => ({ meetingPoint: { ...POINT, venueLabel: 'Gate 4' } }) })) as unknown as typeof fetch;
    await answer(409, { error: 'conflict' });
    await wait(2 * MOVE_MS);
    globalThis.fetch = sending;
    expect(editing()).toBe(false);
    expect(told.mock.calls).toEqual([['Not saved', 'The meeting point was just changed. Take a look before you change it again.']]);
    expect(screen.getByText('Gate 4')).toBeTruthy();
  });

  // The server says 409 when the removal came in between, and 404 when there was no point any more to change.
  it.each([409, 404])('when it was removed elsewhere meanwhile (%d), the card says that there is none', async status => {
    const sending = globalThis.fetch;
    globalThis.fetch = jest.fn(async () => ({ status: 200, ok: true, json: async () => ({ meetingPoint: null }) })) as unknown as typeof fetch;
    await answer(status, { error: 'gone' });
    await wait(2 * MOVE_MS);
    globalThis.fetch = sending;
    expect([editing(), screen.queryByText('Old Bar') === null]).toEqual([false, true]);
    expect(screen.getByText('No meeting point set yet')).toBeTruthy();
    expect(told.mock.calls).toEqual([['Not saved', 'The meeting point was just changed. Take a look before you change it again.']]);
    // The next one is a new point, not a change of the one that is gone.
    await press('Set meeting point');
    await wait(MOVE_MS + 50);
    await press(SAVE);
    expect(sent.map(({ method }) => method)).toEqual(['PATCH', 'POST']);
  });

  it('when what is there now cannot be loaded, the card stays and the notice says so', async () => {
    const sending = globalThis.fetch;
    globalThis.fetch = jest.fn(async () => ({ status: 503, ok: false, json: async () => ({ error: 'db_error' }) })) as unknown as typeof fetch;
    await answer(409, { error: 'conflict' });
    await wait(2 * MOVE_MS);
    globalThis.fetch = sending;
    expect(editing()).toBe(false);
    expect(screen.getByText('Old Bar')).toBeTruthy();
    expect(told.mock.calls).toEqual([['Not saved', 'The meeting point was just changed, and the new one could not be loaded. Refresh this page before you change it again.']]);
  });

  it.each([
    ['went through', 200, []],
    ['is not allowed', 403, ['Not allowed']],
  ])('when it %s, the sheet closes and Save is ready the next time', async (_what, status, words) => {
    await answer(status, POINT);
    await press(SAVE); // the sheet is still going away
    await wait(2 * MOVE_MS);
    expect(editing()).toBe(false);
    expect(told.mock.calls.map(([title]) => title)).toEqual(words);
    await press('Update meeting point');
    await wait(MOVE_MS + 50);
    expect([inState(SAVE, READY), inState(ROW, READY)]).toEqual([true, true]);
    await press(SAVE);
    expect(sent).toHaveLength(2);
  });
});
