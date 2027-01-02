/**
 * Stamps page — "View Journey" in the detail sheet closes the sheet first and opens the journey when it is gone. Both in
 * one tick leave the closing sheet's window on top of the new page on iOS, which then takes no touch (deferredNavigate).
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


// NOTE: intentionally exhaustive — the page uses only the router object.
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true } }));

it('opens the journey of a stamp after its sheet has closed', async () => {
  mockGetMyPassportStamps.mockResolvedValue({ ok: true, data: [{ ...STAMP, tripId: 'trip-1' }], total: 1 });
  const { router } = require('expo-router');
  const StampsPage = require('../stamps.tsx').default;
  await render(<StampsPage />);
  await act(async () => { fireEvent.press(await screen.findByTestId('stamp-Tokyo')); });
  await act(async () => { fireEvent.press(await screen.findByText('View Journey')); });
  expect(screen.queryByText('View Journey')).toBeNull();
  expect(router.push).not.toHaveBeenCalled();
  await waitFor(() => expect(router.push).toHaveBeenCalledTimes(1));
  expect(JSON.stringify(router.push.mock.calls[0][0])).toContain('trip-1');
});
