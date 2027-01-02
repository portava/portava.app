/**
 * Stamps page — the detail sheet's visibility control reaches the route that
 * owns these stamps, offers only what that route accepts, says when a save is
 * refused, and its "Visibility" heading is actually on screen.
 *
 * THE DEFECTS (all on the sheet a traveller opens by tapping a stamp):
 *   1. The ids on this page come from GET /stamps/me (`user_stamps`), but the
 *      save PATCHed /me/passport/stamps/:id — the legacy `passport_stamps`
 *      route — which matched no row and answered 404.
 *   2. The failure was ignored: the tap did nothing, with no word as to why.
 *   3. "Circle" (`circle_only`) was offered; PATCH /stamps/:id/visibility
 *      accepts public | friends_only | private and refuses anything else.
 *   4. The "Visibility" heading used `rowKey`, whose `flex: 1` is meant for the
 *      label/value ROWS. In the sheet's content-sized COLUMN it is a zero
 *      flex-basis, and the heading collapsed to 0pt.
 *
 * The REAL `updateStampVisibility` runs (only `fetch` is faked), so the URL
 * and body asserted below are the ones the app sends.
 *
 * RED on the tree before this change: 2 failed / 0 passed.
 *
 * Two renders only (RNTL v14 + React 19 render-count limit).
 */
import React from 'react';
import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import type { PassportStampNew } from '../../src/services/passportStamps.ts';

// NOTE: intentional stub — Modal's native animation lifecycle corrupts
// actScopeDepth under jest-expo; the Proxy replaces only 'Modal', every other
// react-native export falls through untouched.
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  return new Proxy(actual, {
    get(target, prop, receiver) {
      if (prop === 'Modal') {
        const R = require('react') as typeof import('react');
        return ({ children, visible }: { children: React.ReactNode; visible?: boolean }) =>
          visible ? R.createElement(target.View as React.ComponentType, null, children) : null;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
});

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const mockGetMyPassportStamps = jest.fn();
jest.mock('../../src/services/passportStamps', () => ({
  ...jest.requireActual('../../src/services/passportStamps'),
  getMyPassportStamps: (...args: unknown[]) => mockGetMyPassportStamps(...args),
}));

// NOTE: intentionally exhaustive — the real hook accesses native scroll state.
jest.mock('../../src/hooks/useNavBarCollapse', () => ({
  useNavBarScrollHandler: () => () => {},
  NavBarFiller:           () => null,
}));

// NOTE: intentionally exhaustive — the real AppHeader uses reanimated.
jest.mock('../../src/components/ui/AppHeader', () => ({
  AppHeader: () => null,
}));

// NOTE: intentionally exhaustive — the real PulseFilterRail uses reanimated.
jest.mock('../../src/components/PulseFilterRail', () => ({
  PulseFilterRail: () => null,
}));

// NOTE: intentionally exhaustive. The rail below the stamps reads the collections by a request of its own; here every
// request is about visibility.
// It is tested by itself in src/components/stamps/__tests__/StampsToCollect.component.test.tsx.
jest.mock('../../src/components/stamps/StampsToCollect.tsx', () => ({ StampsToCollect: () => null }));

// NOTE: intentionally exhaustive — the real StampArtwork uses reanimated + SVG;
// a Pressable with the stamp's label is all the sheet needs to open.
jest.mock('../../src/components/StampArtwork', () => ({
  StampArtwork: ({ stamp, onPress }: { stamp: { label: string }; onPress?: () => void }) => {
    const R = require('react');
    const { Pressable } = require('react-native');
    return R.createElement(Pressable, { testID: `stamp-${stamp.label}`, onPress });
  },
}));

const STAMP = {
  id: 'us-1', stampDefinitionId: null, definition: null, stampType: 'city', country: 'JP', city: 'Tokyo',
  neighborhood: null, titleOverride: null, placeId: null, planId: null, tripId: null, sourceType: 'trip',
  verificationLevel: 'gps', visibility: 'public', displayOnPassport: true, isRevoked: false,
  earnedAt: '2026-01-01T00:00:00Z', createdAt: '2026-01-01T00:00:00Z', catalogId: null, activeArtworkUrl: null,
} as unknown as PassportStampNew;

const fetchMock = jest.fn();

import { setDiscoveryViewerFromSession } from '../../src/services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession, observedOwnerAccessToken } from '../../src/services/__tests__/observedOwnerSessionFixture.ts';
jest.mock('../../src/lib/supabase.ts', () => require('../../src/services/__tests__/observedAuthStub.ts'));
jest.mock('../../src/services/apiToken.ts', () => ({
  ...jest.requireActual('../../src/services/apiToken.ts'),freshToken:async()=>mockToken,
}));

let mockToken='';
const savedFetch=global.fetch;
const savedOrigin=process.env.EXPO_PUBLIC_API_BASE_URL;
function signIn(user:string){
  mockToken=observedOwnerAccessToken(user,'s-'+user);
  setDiscoveryViewerFromSession(user);
  seedObservedOwnerSession(user,'s-'+user);
}
beforeEach(()=>{
  process.env.EXPO_PUBLIC_API_BASE_URL='https://api.test';
  signIn('owner');
});
afterEach(async()=>{
  await cleanup();
  jest.restoreAllMocks();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  global.fetch=savedFetch;
  if(savedOrigin===undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL=savedOrigin;
});
function checkButton(name:string) {
  const button=screen.getByRole('button',{name});
  for(let parent=button.parent;parent;parent=parent.parent) expect(parent.props.accessible).not.toBe(true);
  return button;
}
const result=(status:number,data:unknown)=>({status,ok:status>=200&&status<300,json:async()=>data});

beforeEach(() => {
  mockGetMyPassportStamps.mockResolvedValue({ ok: true, data: [STAMP], total: 1 });
  fetchMock.mockReset();
  (globalThis as any).fetch = fetchMock;
});
afterEach(async () => { await act(async () => {}); });

async function openSheet() {
  const StampsPage = require('../stamps.tsx').default;
  await render(<StampsPage />);
  await act(async () => { fireEvent.press(await screen.findByTestId('stamp-Tokyo')); });
  await waitFor(() => expect(screen.getByText('Visibility')).toBeTruthy());
}

describe('Stamps page — the visibility control', () => {
  it('heads the choices with a label that has height, offers only the server enum, and saves through /stamps/:id/visibility', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ id: 'us-1', visibility: 'friends_only' }) });
    await openSheet();

    // 4. A positive `flex` in this content-sized column is a zero flex-basis: 0pt tall.
    const label = StyleSheet.flatten(screen.getByText('Visibility').props.style) ?? {};
    expect(typeof label.flex === 'number' && label.flex > 0).toBe(false);

    // 3. Exactly the server's three, and no "Circle".
    expect(screen.getByText('Public')).toBeTruthy();
    expect(screen.getByText('Friends')).toBeTruthy();
    expect(screen.getByText('Private')).toBeTruthy();
    expect(screen.queryByText('Circle')).toBeNull();

    // 1. The real service sends the save to the route that owns user_stamps.
    await act(async () => { fireEvent.press(screen.getByText('Friends')); });
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.test/api/stamps/us-1/visibility');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body)).toEqual({ visibility: 'friends_only' });
    expect(screen.queryByText(/Not saved/)).toBeNull();
  });

  it('a refused save is said in the sheet, not swallowed', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 404, json: async () => ({ error: 'not_found', message: 'Stamp not found or not yours' }) });
    await openSheet();
    await act(async () => { fireEvent.press(screen.getByText('Private')); });
    await waitFor(() => expect(screen.getByText('Not saved. This stamp keeps its current visibility. Please try again.')).toBeTruthy());
  });
});

test('all stamp audience choices and close stay independently reachable',async()=>{
  await openSheet();
  for(const name of ['Public','Friends','Private']){
    const choice=screen.getByRole('radio',{name,checked:name==='Public'});
    for(let p=choice.parent;p;p=p.parent) expect(p.props.accessible).not.toBe(true);
  }
  await fireEvent.press(checkButton('Close stamp details'));
  expect(screen.queryByText('Visibility')).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});
test.each([{id:'wrong',visibility:'private'},{id:'us-1',visibility:'public'},{}])('a mismatched stamp receipt cannot change the displayed audience (%j)',async reply=>{
  fetchMock.mockResolvedValueOnce(result(200,reply));
  await openSheet();
  await fireEvent.press(screen.getByText('Private'));
  await screen.findByText(/Could not confirm/);
  expect(screen.getByRole('radio',{name:'Public',checked:true})).toBeTruthy();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  fetchMock.mockResolvedValueOnce(result(200,{id:'us-1',visibility:'private'}));
  await fireEvent.press(screen.getByText('Private'));
  expect(screen.getByRole('radio',{name:'Private',checked:true})).toBeTruthy();
});
test('a late stamp decision does not follow a different user',async()=>{
  let release!:(v:unknown)=>void;
  fetchMock.mockImplementationOnce(()=>new Promise(done=>{release=done;}));
  await openSheet();
  await act(async()=>{void fireEvent.press(screen.getByText('Private'));});
  await waitFor(()=>expect(fetchMock).toHaveBeenCalledTimes(1));
  expect(screen.getByRole('radio',{name:'Private',busy:true,disabled:true})).toBeTruthy();
  mockGetMyPassportStamps.mockResolvedValue({ok:true,data:[],total:0});
  await act(async()=>{signIn('other');release(result(200,{id:'us-1',visibility:'private'}));});
  expect(screen.queryByText('Visibility')).toBeNull();
  expect(screen.queryByTestId('stamp-Tokyo')).toBeNull();
});

test('a decision for the previous stamp cannot mark another stamp busy or attach its failure',async()=>{
  mockGetMyPassportStamps.mockResolvedValue({ok:true,total:2,data:[STAMP,{...STAMP,id:'us-2',city:'Osaka'}]});
  let finish!:(v:unknown)=>void;
  fetchMock.mockImplementationOnce(()=>new Promise(done=>{finish=done;}));
  await openSheet();
  const privateOption=screen.getByText('Private');
  await act(async()=>{void fireEvent.press(privateOption);void fireEvent.press(privateOption);});
  await waitFor(()=>expect(fetchMock).toHaveBeenCalledTimes(1));
  await fireEvent.press(checkButton('Close stamp details'));
  await fireEvent.press(screen.getByTestId('stamp-Osaka'));
  expect(screen.getByRole('radio',{name:'Private',busy:false,disabled:false})).toBeTruthy();
  await act(async()=>finish(result(403,{})));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('radio',{name:'Public',checked:true})).toBeTruthy();
});

test('a lost stamp response reads the audience instead of resubmitting',async()=>{
  fetchMock.mockRejectedValueOnce(new Error('connection lost'));
  await openSheet();
  const reads=mockGetMyPassportStamps.mock.calls.length;
  mockGetMyPassportStamps.mockResolvedValue({ok:true,total:1,data:[{...STAMP,visibility:'private'}]});
  await fireEvent.press(screen.getByText('Private'));
  await waitFor(()=>expect(screen.getByRole('radio',{name:'Private',checked:true})).toBeTruthy());
  expect(mockGetMyPassportStamps.mock.calls.length).toBe(reads+1);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test.each([
  [{...STAMP, visibility:undefined}],
  [{...STAMP, visibility:'unknown'}],
  [{...STAMP, visibility:'public'}, {...STAMP, visibility:'private'}],
])('an incomplete read cannot establish a public audience %#',async(...stamps)=>{
  mockGetMyPassportStamps.mockResolvedValue({ok:true,total:1,data:[{...STAMP,visibility:'private'}]});
  await openSheet();
  mockGetMyPassportStamps.mockImplementationOnce(jest.requireActual('../../src/services/passportStamps').getMyPassportStamps);
  fetchMock.mockRejectedValueOnce(new Error('lost')).mockResolvedValueOnce(result(200,{stamps}));
  await fireEvent.press(screen.getByText('Public'));
  expect(screen.getByText(/Could not confirm/)).toBeTruthy();
  expect(screen.getByRole('radio',{name:'Private',checked:true})).toBeTruthy();
  expect(fetchMock.mock.calls.map(([url,init])=>[url,init.method])).toEqual([
    ['https://api.test/api/stamps/us-1/visibility','PATCH'],
    ['https://api.test/api/stamps/me','GET'],
  ]);
});
