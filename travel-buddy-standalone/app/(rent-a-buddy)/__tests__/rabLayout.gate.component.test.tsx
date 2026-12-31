/**
 * (rent-a-buddy)/_layout — OFF is a named gate, UNREADABLE is an error
 * (testing mode, lane tm-rab).
 *
 * The layout showed the same COMING SOON screen when `rent_buddy_enabled` was
 * off and when the flags could not be read at all. Now:
 *   off      → the gate state names rent_buddy_enabled and says an admin turns
 *              it on in Admin → Feature flags;
 *   unknown  → an error with retry, and NO gate card (it is not "off");
 *   on       → the stack renders.
 *
 * Run: pnpm --dir travel-buddy-standalone test:component
 */
import React from 'react';
import { Alert } from 'react-native';
import { act,fireEvent,render,screen,waitFor } from '@testing-library/react-native';

// NOTE: intentional stub — only Stack (rendered when on) and router (Back) are read.
jest.mock('expo-router', () => ({
  Stack: () => { const { Text: T } = require('react-native'); return <T>STACK</T>; },
  router: { push: jest.fn(), back: jest.fn(), canGoBack: () => true },
}));

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

let mockState: 'loading' | 'on' | 'off' | 'unknown' = 'on';
let mockTransportFailed=false;
let mockUserId:string|null='traveler';
const mockDisk=new Map<string,string>();
jest.mock('expo-secure-store',()=>({
  ...jest.requireActual('expo-secure-store'),
  getItemAsync:async(k:string)=>mockDisk?.get(k)??null,
  setItemAsync:async(k:string,v:string)=>{mockDisk.set(k,v);},
  deleteItemAsync:async(k:string)=>{mockDisk.delete(k);},
}));
jest.mock('../../../src/context/SessionContext',()=>({
  ...jest.requireActual('../../../src/context/SessionContext'),
  useSession:()=>({userId:mockUserId,accountStatus:'active'}),
}));
const mockRetry = jest.fn();
jest.mock('../../../src/hooks/useRentABuddyFlag', () => ({
  ...jest.requireActual('../../../src/hooks/useRentABuddyFlag'),
  useRentABuddyGate: () => ({ state: mockState, retry: mockRetry, transportFailed:mockTransportFailed }),
}));

// Observe whether either gate branch mounts the marketplace.
jest.mock('../index', () => () => {
  const { Text } = require('react-native');
  return <Text>Buddy marketplace</Text>;
});

jest.mock('../../../src/services/adminApi.ts', () => ({ ...jest.requireActual('../../../src/services/adminApi.ts'), freshToken: async () => 'synthetic' }));

import RentABuddyLayout from '../_layout';
import RentABuddyTab from '../../(tabs)/rab';

it('only opens the RAB tab marketplace when its existing gate allows it', async () => {
  mockState = 'off';
  const view = await render(<RentABuddyTab />);
  expect(screen.getByTestId('rab-layout-gate')).toBeTruthy();
  expect(screen.queryByText('Buddy marketplace')).toBeNull();
  mockState = 'on';
  await view.rerender(<RentABuddyTab />);
  expect(screen.getByText('Buddy marketplace')).toBeTruthy();
});

describe('(rent-a-buddy) layout gate', () => {
  it('off: plain words first; the gate and the unblock are one tap away', async () => {
    mockState = 'off';
    const { getByTestId, queryByTestId, getByText, queryByText } = await render(<RentABuddyLayout />);
    getByText('Rent a Buddy is not available right now');
    expect(queryByText(/rent_buddy_enabled|Admin →|feature flag/)).toBeNull();
    await fireEvent.press(getByTestId('rab-layout-gate-details'));
    expect(getByTestId('rab-layout-gate-gate').props.children).toBe('rent_buddy_enabled');
    expect(getByTestId('rab-layout-gate-unblock').props.children).toMatch(/Admin → Feature flags/);
    await fireEvent.press(getByTestId('rab-layout-gate-details'));
    expect(queryByTestId('rab-layout-gate-gate')).toBeNull();
  });

  it('unknown: an error with retry, not the off state', async () => {
    mockState = 'unknown';
    const { getByRole, getByText, queryByTestId } = await render(<RentABuddyLayout />);
    // The headline: its last word hangs on its own, and it is read as one sentence.
    expect(getByRole('header', { name: 'Can’t reach Rent a Buddy' })).toBeTruthy();
    await fireEvent.press(getByText('Try again'));
    expect(mockRetry).toHaveBeenCalledTimes(1);
    expect(queryByTestId('rab-layout-gate')).toBeNull();
  });

  it('leads back when the switch could not be read, and when reading it takes long', async () => {
    const back = jest.requireMock('expo-router').router.back as jest.Mock;
    const leave = async () => { back.mockClear(); await fireEvent.press(screen.getByText('← Back')); expect(back).toHaveBeenCalledTimes(1); };
    mockState = 'unknown';
    const view = await render(<RentABuddyLayout />);
    await leave();
    jest.useFakeTimers();
    try {
      mockState = 'loading';
      await view.unmount();
      await render(<RentABuddyLayout />);
      expect(screen.queryByText('← Back')).toBeNull(); // it would only flash up
      await act(async () => { await jest.advanceTimersByTimeAsync(2_100); });
      await leave();
    } finally { jest.useRealTimers(); }
  });

  it('on: the stack renders', async () => {
    mockState = 'on';
    const { getByText, queryByTestId } = await render(<RentABuddyLayout />);
    expect(getByText('STACK')).toBeTruthy();
    expect(queryByTestId('rab-layout-gate')).toBeNull();
  });
});


describe('the alert to the safety team while the product cannot be used', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; mockUserId = 'traveler'; });
  it.each(['off', 'unknown'] as const)('%s: a person who is signed in has it, with the call; it is sent without a booking', async (state) => {
    mockState = state; mockUserId = 'traveler';
    const sent: string[] = [];
    global.fetch = (async (url: string) => { sent.push(url); return { ok: true, status: 200, headers: new Headers(), json: async () => ({ ok: true, about: null }) }; }) as never;
    const said = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await render(<RentABuddyLayout />);
    expect(screen.getByTestId('emergency-call')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('safety-alert-button'));
    const [, text, buttons] = said.mock.calls.at(-1)!;
    expect(text).toMatch(/We cannot say when they will read it/);
    await act(async () => { buttons!.find((b) => b.text === 'Notify safety team')!.onPress!(); });
    await waitFor(() => expect(said.mock.calls.at(-1)![0]).toBe('Safety team notified'));
    expect(sent.filter((u) => /safety/.test(u))).toEqual([expect.stringMatching(/rent-a-buddy\/safety\/alert$/)]);
    said.mockRestore();
  });
  it('while the switch is being read it comes after two seconds, and it goes when the switch is read', async () => {
    jest.useFakeTimers();
    try {
      mockState = 'loading'; mockUserId = 'traveler';
      const view = await render(<RentABuddyLayout />);
      await act(async () => { await jest.advanceTimersByTimeAsync(1_900); });
      expect(screen.queryByTestId('safety-alert-panel')).toBeNull();
      await act(async () => { await jest.advanceTimersByTimeAsync(200); });
      expect(screen.getByTestId('safety-alert-button')).toBeTruthy();
      expect(screen.getByTestId('emergency-call')).toBeTruthy();
      mockState = 'on';
      await view.rerender(<RentABuddyLayout />);
      expect(screen.queryByTestId('safety-alert-panel')).toBeNull();
    } finally { jest.useRealTimers(); mockState = 'on'; }
  });
  it('nobody is signed in: there is no alert to send', async () => {
    mockState = 'off'; mockUserId = null;
    await render(<RentABuddyLayout />);
    expect(screen.queryByTestId('safety-alert-panel')).toBeNull();
  });
});

it('reads the minimal saved receipt on a fresh offline mount only for its owner',async()=>{
  const store=jest.requireActual('../../../src/services/rabMeetingCard');
  mockDisk.clear();
  mockState='unknown';mockTransportFailed=true;mockUserId='traveler';
  const booking={id:'booking-a',requestId:'family',generation:1,quoteVersion:2,meetingCardViewerId:'traveler',
    viewerIsTraveler:true,travelerId:'traveler',status:'scheduled',meetingPlace:'Central Station',timeZone:'UTC',
    startsAt:new Date(Date.now()+3600000).toISOString(),durationH:2,notes:'private notes',totalMinor:8800,
    meetupCode:'private code',coordinates:[11,12]};
  expect(await store.updateMeetingCard('traveler',booking,true)).toBe(true);
  const saved=JSON.parse([...mockDisk.values()][0]!);
  expect(Object.keys(saved).sort()).toEqual(['bookingId','requestId','generation','place','zone','startsAt','checkedAt','expiresAt'].sort());
  expect(await store.updateMeetingCard('different',booking,true)).toBe(false);
  // New module instance, same simulated device vault. Process memory supplies no card.
  await jest.isolateModulesAsync(async()=>{
    const fresh=jest.requireActual('../../../src/services/rabMeetingCard');
    expect(await fresh.readMeetingCard('traveler')).toEqual(saved);
    expect(await fresh.readMeetingCard('different')).toBeNull();
  });
  const v=await render(<RentABuddyLayout/>);
  expect(await screen.findByText('Central Station')).toBeTruthy();
  expect(screen.queryByText('STACK')).toBeNull();
  mockUserId='different';
  await v.rerender(<RentABuddyLayout/>);
  expect(screen.queryByText('Central Station')).toBeNull();
  mockUserId='traveler';mockTransportFailed=false;
  await v.rerender(<RentABuddyLayout/>);
  expect(screen.queryByText('Central Station')).toBeNull();
  mockState='off';await v.rerender(<RentABuddyLayout/>);
  await waitFor(()=>expect(mockDisk.size).toBe(0));
  const now=Date.now();
  await store.updateMeetingCard('traveler',booking,true);
  await store.updateMeetingCard('traveler',{...booking,status:'cancelled'});
  expect(await store.readMeetingCard('traveler')).toBeNull();
  await store.updateMeetingCard('traveler',booking,true);
  const clock=jest.spyOn(Date,'now').mockReturnValue(Date.parse(booking.startsAt)+7200000);
  try {expect(await store.readMeetingCard('traveler')).toBeNull();}finally{clock.mockRestore();}
  expect(now).toBeLessThan(Date.parse(booking.startsAt));
});

it('asks again by itself while the switch could not be read, and leaves the page as it is meanwhile', async () => {
  jest.useFakeTimers();
  try {
    mockRetry.mockClear(); mockUserId = 'traveler'; mockTransportFailed = false; mockState = 'unknown';
    const view = await render(<RentABuddyLayout />);
    await act(async () => { await jest.advanceTimersByTimeAsync(1_900); });
    expect(mockRetry).not.toHaveBeenCalled();
    await act(async () => { await jest.advanceTimersByTimeAsync(200); });
    expect(mockRetry).toHaveBeenCalledTimes(1);
    mockState = 'loading';
    await view.rerender(<RentABuddyLayout />);
    expect(screen.getByText('Try again')).toBeTruthy(); // no spinner in the middle of a sentence
    expect(screen.queryByLabelText('Loading')).toBeNull();
    // It waits longer after each failure.
    mockState = 'unknown';
    await view.rerender(<RentABuddyLayout />);
    await act(async () => { await jest.advanceTimersByTimeAsync(3_900); });
    expect(mockRetry).toHaveBeenCalledTimes(1);
    await act(async () => { await jest.advanceTimersByTimeAsync(200); });
    expect(mockRetry).toHaveBeenCalledTimes(2);
    mockState = 'on';
    await view.rerender(<RentABuddyLayout />);
    expect(screen.getByText('STACK')).toBeTruthy();
    await act(async () => { await jest.advanceTimersByTimeAsync(60_000); });
    expect(mockRetry).toHaveBeenCalledTimes(2);
  } finally { jest.useRealTimers(); mockState = 'on'; }
});
