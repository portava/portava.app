import React from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { act, cleanup, render, screen } from '@testing-library/react-native';
import { setDiscoveryViewerFromSession } from '../../src/services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, emitObservedAuthEvent, observedOwnerAccessToken, disposeObservedOwnerSession, observedOwnerSession } from '../../src/services/__tests__/observedOwnerSessionFixture.ts';
import { bumpSocialVersion } from '../../src/hooks/useSocialVersion.ts';
import Circle from '../circle.tsx';
import { TripMembersSheet } from '../../src/components/TripMembersSheet.tsx';

// NOTE: intentionally exhaustive — synthetic auth SDK events.
jest.mock('../../src/lib/supabase.ts', () => require('../../src/services/__tests__/observedAuthStub.ts'));
jest.mock('../../src/services/apiToken.ts', () => ({ ...jest.requireActual('../../src/services/apiToken.ts'), freshToken: () => mockToken() }));
// NOTE: intentionally exhaustive — identity held independently of auth events.
jest.mock('../../src/context/SessionContext.tsx', () => ({ useSession: () => ({userId: me, isAuthed:true, configured:true}) }));
// NOTE: intentionally exhaustive — simulate direct trip metadata reads.
jest.mock('../../src/services/trips.ts', () => ({ getTrip: () => Promise.resolve(mockTrip) }));
// NOTE: intentionally exhaustive — fixed block graph.
jest.mock('../../src/context/BlockedIdsContext.tsx', () => ({ useBlockedIds: () => mockBlocks }));
jest.mock('react-native', () => {
  const native = jest.requireActual('react-native');
  return new Proxy(native, {get: (t,k) => k === 'Pressable' ? t.View : Reflect.get(t,k)});
});
// NOTE: intentionally exhaustive — the trip is a router parameter.
jest.mock('expo-router', () => ({router:{push:jest.fn(),back:jest.fn()},useLocalSearchParams: () => ({tripId: mockTripId})}));
// NOTE: intentionally exhaustive — no network for avatars.
jest.mock('../../src/components/ui/Avatar', () => ({ Avatar: () => null }));
// NOTE: intentionally exhaustive — Circle Chat is not opened here.
jest.mock('../../src/services/messaging', () => ({ openCircleChat: jest.fn() }));
// NOTE: intentionally exhaustive — age settings are read and left closed.
jest.mock('../../src/services/circleAgeSettings', () => ({
  getMyCircleAgeSettings: jest.fn(() => Promise.resolve({ ok: true, data: null })),
  updateCircleAgeSettings: jest.fn(),
}));
// NOTE: intentionally exhaustive — no availability in these cases.
jest.mock('../../src/services/availability', () => ({
  getCircleAvailability: jest.fn(() => Promise.resolve({ ok: true, data: { members: [] } })),
}));
// NOTE: intentional stub — header chrome is not under test.
jest.mock('../../src/components/ui/AppHeader', () => ({ AppHeader: () => null }));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentional stub — availability UI is not under test.
jest.mock('../../src/components/AvailabilityGrid', () => ({ AvailabilityGrid: () => null }));
// NOTE: intentional stub — availability UI is not under test.
jest.mock('../../src/components/BestDaysBanner', () => ({ BestDaysBanner: () => null }));
// NOTE: intentional stub — the meetup sheet stays closed.
jest.mock('../../src/components/MeetupCreationSheet', () => ({ MeetupCreationSheet: () => null }));
// NOTE: intentional stub — highlight rings read the API.
jest.mock('../../src/components/HighlightRing', () => ({ HighlightRing: () => null }));
// NOTE: intentional stub — the highlight viewer stays closed.
jest.mock('../../src/components/HighlightViewer', () => ({ HighlightViewer: () => null }));
// NOTE: intentionally exhaustive — no highlight rings.
jest.mock('../../src/hooks/useHighlightRingState', () => ({ useHighlightRingState: () => ({ rings: {}, seen: new Set(), markSeen: jest.fn() }) }));
// NOTE: intentional stub — the row's interactive name/avatar/menu are not under test.
jest.mock('../../src/components/interaction/UserAvatarButton', () => ({ UserAvatarButton: () => null }));
// NOTE: intentional stub — the row's interactive name/avatar/menu are not under test.
jest.mock('../../src/components/interaction/UserNameButton', () => {
  const { Text } = jest.requireActual('react-native');
  return { UserNameButton: ({ displayName, handle }: { displayName?: string; handle?: string }) => <Text>{displayName ?? handle}</Text> };
});
// NOTE: intentional stub — the row's interactive name/avatar/menu are not under test.
jest.mock('../../src/components/interaction/UserOverflowMenu', () => ({ UserOverflowMenu: () => null }));
// NOTE: intentionally exhaustive — the nav-bar collapse needs Reanimated internals.
jest.mock('../../src/hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => jest.fn(), NavBarFiller: () => null }));
// NOTE: intentionally exhaustive — a fixed inset.
jest.mock('../../src/hooks/useBottomInset', () => ({ usePlainBottomInset: () => 0 }));
// NOTE: intentional stub — the members panel reads the API.
jest.mock('../../src/components/circle/MyCircleMembersPanel', () => ({ MyCircleMembersPanel: () => null }));


const me = '11111111-1111-4111-8111-111111111111';
const guest = {id: '22222222-2222-4222-8222-222222222222', name:'Guest',handle:'guest',avatarUrl:null};
const trip = '33333333-3333-4333-8333-333333333333';
const mockBlocks = {blockedIds: new Set<string>(), blockerIds:new Set<string>(),loadFailed:false,isLoading:false};
let mockToken: () => Promise<string>;
let mockTripId: string;
let mockTrip: { id: string; ownerId: string; status: string; title:string; endDate?:string; timezone?:string } | null;
let members: typeof guest[];
let invited: typeof guest[];
let candidates: typeof guest[];
let followers: typeof guest[];
let roster: () => unknown;
let send: () => unknown;
const posts: RequestInit[] = [];
const response = (body:unknown, status = 200) => ({ok:status < 300, status, json:async () => body});
const original = global.fetch;
const base = process.env.EXPO_PUBLIC_API_BASE_URL;
const listeners = new Set<(s:AppStateStatus) => void>();
function deferred() {
  let resolve!: (v:unknown) => void;
  const promise = new Promise<unknown>(r => {resolve=r;});
  return { promise, resolve };
}
function button(text:string) {
  let node: ReturnType<typeof screen.getByText> | null = screen.getByText(text);
  while (node && typeof node.props.onPress !== 'function') node = node.parent;
  if (!node) throw new Error('Missing button ' + text);
  return node.props.onPress as () => void;
}
beforeEach(() => {
  jest.clearAllMocks();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  setDiscoveryViewerFromSession(me);
  seedObservedOwnerSession(me,'first');
  mockToken = async () => observedOwnerAccessToken(me,'first');
  mockTripId = trip;
  mockTrip = {id:trip,ownerId:me,status:'active',title:'Lisbon'};
  mockBlocks.blockedIds.clear();
  mockBlocks.blockerIds.clear();
  mockBlocks.loadFailed = false;
  posts.length = 0;
  members = [];
  invited = [];
  candidates = [guest];
  followers = candidates;
  roster = () => response({members,invited});
  send = () => response({status:'invited',userId:guest.id,tripId:trip},201);
  global.fetch = jest.fn(async (url,init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/invite')) { posts.push(init); return send(); }
    if (path.endsWith('/invitable-users')) return response({groupMembers:members,otherFollowers:candidates});
    if (path.endsWith('/members')) return roster();
    if (path.endsWith('/followers')) return response({users:followers});
    if (path.endsWith('/following')) return response({users:candidates});
    throw new Error('Unexpected path ' + path);
  }) as unknown as typeof fetch;
  jest.spyOn(AppState,'addEventListener').mockImplementation((_,cb) => {
    listeners.add(cb);
    return {remove:() => { listeners.delete(cb); }};
  });
});
afterEach(async () => {
  await cleanup();
  jest.restoreAllMocks();
  jest.useRealTimers();
  listeners.clear();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  global.fetch = original;
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = base;
});

function renderSurface(circle:boolean) {
  return render(circle ? <Circle/> : <TripMembersSheet type="trip" id={mockTripId} onDismiss={() => {}}/>);
}
async function open(circle:boolean) {
  const ui = await renderSurface(circle);
  if (!circle) await act(async () => { button('Invite a friend')(); });
  return ui;
}
async function retire(how:string) {
  mockTrip = null;
  candidates = [];
  await act(async () => {
    if (how === 'audience') return bumpSocialVersion();
    if (how === 'background') { for (const cb of listeners) cb('background'); return; }
    if (how === 'logout') {
      emitObservedAuthEvent('SIGNED_OUT',null);
      setDiscoveryViewerFromSession(null);
      return;
    }
    const user = how === 'switch' ? guest.id : me;
    mockToken = async () => observedOwnerAccessToken(user,'next');
    emitObservedAuthEvent('SIGNED_IN',observedOwnerSession(user,'next'));
    setDiscoveryViewerFromSession(user);
  });
}
it('rechecks a possible send after switching Circle lists mid-request', async () => {
  followers = [];
  const late = deferred();
  send = () => late.promise;
  await open(true);
  await act(async () => {button('Invite')();});
  expect(posts).toHaveLength(1);
  await act(async () => {button('Followers')();});
  expect(screen.queryByText('Invite')).toBeNull();
  invited = [guest];
  await act(async () => {late.resolve(response({status:'invited',tripId:trip,userId:guest.id},201));});
  await act(async () => {button('Following 1')();});
  expect(screen.queryByText('Invite')).toBeNull();
  await act(async () => {button('Check guest list')();});
  expect(screen.getByText('Pending')).toBeTruthy();
  expect(posts).toHaveLength(1);
});

for (const circle of [true,false]) describe(circle ? 'Circle trip invitations' : 'Trip member picker', () => {
  const target = circle ? 'Invite' : 'Guest';
  it.each(['other owner','closed','missing','wrong trip','past last day'])('offers no invite for %s',async condition => {
    if (condition === 'other owner') mockTrip!.ownerId = guest.id;
    if (condition === 'closed') mockTrip!.status = 'cancelled';
    if (condition === 'wrong trip') mockTrip!.id = guest.id;
    if (condition === 'past last day') mockTrip!.endDate = '2000-12-31';
    if (condition === 'missing') mockTrip = null;
    await renderSurface(circle);
    expect(screen.queryByText(circle ? 'Invite' : 'Invite a friend')).toBeNull();
  });
  it.each(['logout','switch','session','audience','background'])('clears a held recipient and retires the handler on %s',async how => {
    await open(circle);
    const press = button(target);
    await retire(how);
    await act(async () => { press(); });
    expect(posts).toHaveLength(0);
    expect(screen.queryByText('Guest')).toBeNull();
  });
  it('does not offer a blocked recipient or leak the name on the picker',async () => {
    mockBlocks.blockerIds.add(guest.id);
    await open(circle);
    expect(screen.queryByText('Guest')).toBeNull();
    expect(screen.queryByText('Invite')).toBeNull();
  });
  it('does not admit a failed roster as an empty guest list',async () => {
    roster = () => response({},503);
    await renderSurface(circle);
    expect(screen.queryByText(circle ? 'Invite' : 'Invite a friend')).toBeNull();
    expect(screen.getByText('Try again')).toBeTruthy();
  });
  it('drops a late roster on an account switch',async () => {
    const late = deferred();
    roster = () => late.promise;
    await renderSurface(circle);
    await retire('switch');
    await act(async () => {late.resolve(response({members:[guest],invited:[]}));});
    expect(screen.queryByText('Guest')).toBeNull();
  });
  it('ignores an old response after the trip changes',async () => {
    const late = deferred();
    send = () => late.promise;
    const ui = await open(circle);
    await act(async () => {button(target)();});
    mockTripId = guest.id;
    mockTrip!.id = guest.id;
    await ui.rerender(circle ? <Circle/> : <TripMembersSheet type="trip" id={mockTripId} onDismiss={() => {}}/>);
    await act(async () => {late.resolve(response({status:'invited',tripId:trip,userId:guest.id},201));});
    expect(screen.queryByText(circle ? 'Invited' : 'Pending')).toBeNull();
  });
  it('waits for a matching receipt and sends once',async () => {
    const late = deferred();
    send = () => late.promise;
    await open(circle);
    const press = button(target);
    await act(async () => {press();press();});
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String(posts[0]?.body))).toEqual({userId:guest.id});
    expect(screen.queryByText(circle ? 'Invited' : 'Pending')).toBeNull();
    await act(async () => {late.resolve(response({status:'invited',tripId:trip,userId:guest.id},201));});
    expect(screen.getByText(circle ? 'Invited' : 'Pending')).toBeTruthy();
    await act(async () => {press();});
    expect(posts).toHaveLength(1);
  });
  it.each(['member','invited'])('excludes an existing %s from new sends', async role => {
    if (role === 'member') members=[guest]; else invited=[guest];
    await open(circle);
    expect(screen.getAllByText('Guest')).toHaveLength(1);
    expect(screen.queryByText('Invite')).toBeNull();
    if (role === 'invited') expect(screen.getByText('Pending')).toBeTruthy();
    expect(posts).toHaveLength(0);
  });
  it('holds a lost acknowledgement until a fresh read and keeps one intent key for retry', async () => {
    send = () => { throw new Error('lost reply'); };
    await open(circle);
    const press = button(target);
    await act(async () => {press();});
    await act(async () => {press();});
    expect(posts).toHaveLength(1);
    await act(async () => {button('Check guest list')();});
    if (!circle) await act(async () => {button('Invite a friend')();});
    send = () => response({status:'invited', tripId:trip, userId:guest.id},201);
    await act(async () => {button(target)();});
    expect(posts).toHaveLength(2);
    const keys = posts.map(p => (p.headers as Record<string,string>)['Idempotency-Key']);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    expect(screen.getByText(circle ? 'Invited' : 'Pending')).toBeTruthy();
  });
  it('retires the invitation at the destination midnight while held open', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-17T04:59:59.000Z'));
    mockTrip!.endDate = '2026-12-16';
    mockTrip!.timezone = 'America/New_York';
    await open(circle);
    const press = button(target);
    await act(async () => {jest.advanceTimersByTime(1000);});
    await act(async () => {press();});
    expect(posts).toHaveLength(0);
    expect(screen.queryByText(target)).toBeNull();
  });
  it('retires a pending dispatch when the audience changes during token renewal', async () => {
    await open(circle);
    const wait = deferred();
    mockToken = async () => String(await wait.promise);
    await act(async () => {button(target)();});
    await retire('audience');
    await act(async () => {wait.resolve(observedOwnerAccessToken(me,'first'));});
    expect(posts).toHaveLength(0);
  });
  it('does not describe an existing participant as a new invite',async () => {
    send = () => response({status:'already_member',role:'member',idempotent:true});
    await open(circle);
    await act(async () => {button(target)();});
    expect(screen.queryByText('Invited')).toBeNull();
    expect(screen.queryByText('Pending')).toBeNull();
    expect(screen.getByText(circle ? 'On trip' : '2 members')).toBeTruthy();
  });
  it.each(['mismatch','timeout','empty'])('requires roster reconciliation for %s', async failure => {
    send = () => {
      if (failure === 'timeout') throw new Error('lost reply');
      return response(failure === 'empty' ? {} : {status:'invited',tripId:guest.id,userId:guest.id});
    };
    await open(circle);
    const press = button(target);
    await act(async () => {press();});
    expect(screen.queryByText('Invited')).toBeNull();
    expect(screen.queryByText('Pending')).toBeNull();
    invited=[guest];
    await act(async () => {button('Check guest list')();});
    expect(screen.getByText('Pending')).toBeTruthy();
    expect(posts).toHaveLength(1);
  });
});
