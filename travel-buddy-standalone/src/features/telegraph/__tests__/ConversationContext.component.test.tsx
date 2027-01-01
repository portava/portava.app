/** @jest-environment ./src/jest.timeZoneEnv.js */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ConversationContext, currentSharedObjectLink, GroupSharedContext } from '../sharedContext/ConversationContext.tsx';
import { fetchOwnedApi } from '../../../services/ownedApiRequest.ts';
import { resolveShareProjections } from '../sharing/shareApi.ts'; import { markSignInMissing } from '../../../services/signInMissing.ts';

import { router } from 'expo-router'; import { showMeetupDayTime } from '../../../lib/meetupTime.ts';
import { _resetDiscoveryViewerScopeForTests, invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { dayTime } from '../../../lib/dateTime/dayTime.ts';
let mockRail: any;
jest.mock('../sharedContext/SharedContextRail.tsx', () => ({
  ...jest.requireActual('../sharedContext/SharedContextRail.tsx'),
  SharedContextRail: (props: any) => { mockRail = props; return props.row?.(null) ?? null; }, // the rail draws the row it is given under its cards
}));
let mockUser = 'viewer';
// NOTE: synthetic authentication and HTTP boundaries keep this fixture off the network.
jest.mock('../../../services/ownedApiRequest.ts', () => ({ fetchOwnedApi: jest.fn() }));
jest.mock('../../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: mockUser }) }));
jest.mock('../../../services/messagingOwnerRequest.ts', () => ({ captureMessagingOwnerRequest: () => {
  const { currentDiscoveryScope, isCurrentDiscoveryScope } = require('../../../services/discoveryViewerScope.ts');
  const user = mockUser, scope = currentDiscoveryScope(); let valid = true;
  if (scope.viewer === 'anon') return null;
  return { ownerId: user, sessionId: 'session', isCurrent: () => valid && mockUser === user && isCurrentDiscoveryScope(scope), invalidate: () => { valid = false; } };
} }));
// NOTE: source projection responses are controlled separately from the context read.
jest.mock('../sharing/shareApi.ts', () => ({ resolveShareProjections: jest.fn() }));
// NOTE: focus is mounted by the synthetic renderer, with no real navigation container.
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router:{push:jest.fn()}, useFocusEffect: (callback: () => void) => require('react').useEffect(callback, [callback]) }));

const object = { objectType: 'PLAN' as const, objectId: 'plan', title: 'Dinner plan', orderBand: 'UPCOMING' as const, startsAt: '2099-11-05T10:00:00Z', availableActions: [], relationship: 'BOTH_PARTICIPANTS' as const, status: 'active' };
const answer = () => ({ conversationId: 'thread', capabilities: { canCreatePlan: true, canSendMessage: false }, offeredActions: [{ action: 'CREATE_PLAN', capability: 'canCreatePlan' }, { action: 'SHARE_LOCATION', capability: 'canSendMessage' }], degraded: false, inputs: {
  time: { revealed: true, value: { band: 'UPCOMING', nextStartsAt: object.startsAt } }, proximity: { revealed: false, value: null },
  sharedObjects: { revealed: true, value: { incomplete: false, projection: { conversationId: 'thread', generatedAt: '2026-11-05T00:00:00Z', now: [], upcoming: [object], unresolved: [], past: [] } } },
} });
const props = () => ({ threadId: 'thread', expanded: true, onExpanded: jest.fn(), onOpenObject: jest.fn(), actions: { CREATE_PLAN: { label: 'Plan a meetup', run: jest.fn() }, SHARE_LOCATION: { label: 'Share location', run: jest.fn() } } });
beforeEach(() => {
  jest.clearAllMocks(); mockUser = 'viewer';
  jest.mocked(fetchOwnedApi).mockResolvedValue({ ok: true, status: 200, json: async () => answer() });
});

it('does not fetch the context while collapsed', async () => {
  const p = props();
  await render(<ConversationContext {...p} expanded={false} />);
  expect(fetchOwnedApi).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Shared plans & suggestions'));
  expect(p.onExpanded).toHaveBeenCalledWith(true);
});
it('opens revealed shared plans and offers only actions the server permits and the app implements', async () => {
  const p = props();
  await render(<ConversationContext {...p} />);
  await waitFor(() => expect(screen.getByText('Dinner plan')).toBeTruthy());
  expect(screen.queryByText('Share location')).toBeNull();
  await fireEvent.press(screen.getByText('Dinner plan'));
  expect(p.onOpenObject).toHaveBeenCalledWith(object);
  await fireEvent.press(screen.getByText('Plan a meetup'));
  expect(p.actions.CREATE_PLAN.run).toHaveBeenCalledTimes(1);
});
it('never renders a withheld projection even if a stale value accompanies it', async () => {
  const value = answer(); value.inputs.sharedObjects.revealed = false; value.offeredActions = [];
  jest.mocked(fetchOwnedApi).mockResolvedValue({ ok: true, status: 200, json: async () => value });
  await render(<ConversationContext {...props()} />);
  await waitFor(() => expect(screen.getByText('Shared plans are not available right now.')).toBeTruthy());
  expect(screen.queryByText('Dinner plan')).toBeNull();
  expect(screen.queryByText('No shared plans to show yet.')).toBeNull();
});
it('offers retry on failed reads and does not claim an empty conversation', async () => {
  jest.mocked(fetchOwnedApi).mockRejectedValueOnce(new Error('offline'));
  await render(<ConversationContext {...props()} />);
  await waitFor(() => expect(screen.getByText('Retry shared plans')).toBeTruthy());
  expect(screen.queryByText('No shared plans to show yet.')).toBeNull();
  await fireEvent.press(screen.getByText('Retry shared plans'));
  await waitFor(() => expect(screen.getByText('Dinner plan')).toBeTruthy());
});
it('says that the sign-in could not be checked, and does not ask to sign in again', async () => {
  jest.mocked(fetchOwnedApi).mockRejectedValueOnce(markSignInMissing(new Error('Sign in again to continue.')));
  await render(<ConversationContext {...props()} />);
  await waitFor(() => expect(screen.getByText('We could not check your sign-in, so nothing was loaded. Try again.')).toBeTruthy());
  expect(screen.getByText('Retry shared plans')).toBeTruthy();
});
describe('when the answers of Discovery end while the login stays', () => {
  const UNCHECKED = 'We could not check your sign-in, so nothing was loaded. Try again.';
  const spinner = () => screen.queryByLabelText('Loading shared plans');
  const held = () => { let finish!: (value?: unknown) => void, fail!: (why: Error) => void; jest.mocked(fetchOwnedApi).mockReturnValueOnce(new Promise<any>((yes, no) => { finish = yes; fail = no; })); return { finish: () => finish({ ok: true, status: 200, json: async () => answer() }), fail: () => fail(new Error('This request ended.')) }; };
  const observer = Symbol.for('portava.messagingOwnerRequest.observer'), registry = globalThis as unknown as Record<symbol, unknown>;
  beforeEach(() => { setDiscoveryViewerFromSession('viewer'); registry[observer] = { active: true, observed: true, revision: 0, identity: { ownerId: 'viewer', sessionId: 'session' } }; });
  afterEach(() => { delete registry[observer]; _resetDiscoveryViewerScopeForTests(); });

  it('names the reason and offers another try when the token is lost during the read, and reads by itself once there is one', async () => {
    const read = held();
    await render(<ConversationContext {...props()} />);
    expect(spinner()).toBeTruthy();
    await act(async () => { setDiscoveryViewerFromSession(null); read.fail(); });
    expect(spinner()).toBeNull(); expect(screen.getByText(UNCHECKED)).toBeTruthy(); expect(screen.getByText('Retry shared plans')).toBeTruthy();
    await act(async () => { setDiscoveryViewerFromSession('viewer'); });
    expect(await screen.findByText('Dinner plan')).toBeTruthy(); expect(screen.queryByText(UNCHECKED)).toBeNull();
  });

  it('reads again when somebody is muted during the read, and does not show the earlier answer', async () => {
    const read = held(), next = held();
    await render(<ConversationContext {...props()} />);
    await act(async () => { invalidateDiscoveryCaches(); read.finish(); });
    expect(fetchOwnedApi).toHaveBeenCalledTimes(2); expect(jest.mocked(fetchOwnedApi).mock.calls[0]![1]!.signal!.aborted).toBe(true);
    expect(spinner()).toBeTruthy(); expect(screen.queryByText('Dinner plan')).toBeNull();
    await act(async () => { next.finish(); });
    expect(spinner()).toBeNull(); expect(screen.getByText('Dinner plan')).toBeTruthy();
  });

  it('shows the plans again when somebody is muted after they were loaded', async () => {
    await render(<ConversationContext {...props()} />);
    expect(await screen.findByText('Dinner plan')).toBeTruthy();
    await act(async () => { invalidateDiscoveryCaches(); });
    expect(await screen.findByText('Dinner plan')).toBeTruthy(); expect(fetchOwnedApi).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['before its answer', () => { throw new Error('This request ended.'); }],
    ['while its answer is read', () => ({ ok: true, status: 200, json: async () => answer() }) as any],
  ])('ends the spinner and names the reason when the owner of the read ends for any other cause, %s', async (_when, reply) => {
    jest.mocked(fetchOwnedApi).mockImplementationOnce(async (_path, options) => { options!.owner!.invalidate(); return reply(); });
    await render(<ConversationContext {...props()} />);
    expect(await screen.findByText(UNCHECKED)).toBeTruthy(); expect(spinner()).toBeNull(); expect(screen.getByText('Retry shared plans')).toBeTruthy();
  });
});
it('cancels an old account read and cannot display its delayed context', async () => {
  let finish!: (value: any) => void;
  jest.mocked(fetchOwnedApi).mockReturnValueOnce(new Promise(done => { finish = done; }));
  const view = await render(<ConversationContext {...props()} />);
  await waitFor(() => expect(finish).toBeDefined());
  const old = jest.mocked(fetchOwnedApi).mock.calls[0][1]!;
  mockUser = 'other';
  const next = answer(); next.inputs.sharedObjects.value.projection.upcoming = [];
  jest.mocked(fetchOwnedApi).mockResolvedValue({ ok: true, status: 200, json: async () => next });
  await view.rerender(<ConversationContext {...props()} />);
  await act(async () => finish({ ok: true, status: 200, json: async () => answer() }));
  await waitFor(() => expect(screen.getByText('No shared plans to show yet.')).toBeTruthy());
  expect(screen.queryByText('Dinner plan')).toBeNull();
  expect(old.signal?.aborted).toBe(true);
});
it('rechecks source access before opening and rejects a withdrawn or external destination', async () => {
  const result = (available: boolean, link = '/plan/plan') => ({ ok: true as const, data: { threadId: 'thread', unsupported: [], projections: [{ available, objectType: 'PLAN', objectId: 'plan', actions: [], projection: object, deepLink: link }] } } as any);
  jest.mocked(resolveShareProjections).mockResolvedValueOnce(result(true)).mockResolvedValueOnce(result(false)).mockResolvedValueOnce(result(true, 'https://elsewhere.test'));
  expect(await currentSharedObjectLink('thread', object)).toBe('/plan/plan');
  await expect(currentSharedObjectLink('thread', object)).rejects.toThrow('no longer available');
  await expect(currentSharedObjectLink('thread', object)).rejects.toThrow('cannot be opened');
});
it('does not navigate after the account changes during the source recheck', async () => {
  let finish!: (value: any) => void;
  jest.mocked(resolveShareProjections).mockReturnValue(new Promise(done => { finish = done; }));
  const link = currentSharedObjectLink('thread', object);
  mockUser = 'other'; finish({ ok: true, data: { projections: [{ available: true, objectType: 'PLAN', objectId: 'plan', deepLink: '/plan/plan' }] } });
  expect(await link).toBeNull();
});

it('opens group context on demand and discards an old thread’s source reply', async () => {
  const push = jest.spyOn(router, 'push').mockImplementation(() => {});
  const answerLink = {ok:true, data:{threadId:'thread', projections:[{...object,available:true,actions:[],projection:object,deepLink:'/plan/plan'}]}} as any;
  const view = await render(<GroupSharedContext threadId="thread" />);
  expect(fetchOwnedApi).not.toHaveBeenCalled();
  await act(async () => mockRail.onSeeAll());
  expect(await screen.findByText('Dinner plan')).toBeTruthy();
  jest.mocked(resolveShareProjections).mockResolvedValueOnce(answerLink);
  await act(async () => mockRail.onOpenObject(object));
  expect(push).toHaveBeenCalledWith('/plan/plan');
  let finish!: () => void;
  jest.mocked(resolveShareProjections).mockImplementationOnce(() => new Promise(resolve => {finish = () => resolve(answerLink);}));
  void mockRail.onOpenObject(object);
  await view.rerender(<GroupSharedContext threadId="elsewhere" />);
  await act(async () => { finish(); });
  expect(push).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Dinner plan')).toBeNull();
  push.mockRestore();
});
it("shows a meetup's start as the hour its people chose, and an event's as the moment it is", async () => {
  const value = answer() as any;
  value.inputs.sharedObjects.value.projection.upcoming = [
    { ...object, objectType: 'MEETUP', objectId: 'm1', title: 'Dinner', startsAt: '2031-05-10T19:30:00+00:00' },
    { ...object, objectType: 'EVENT', objectId: 'e1', title: 'Concert', startsAt: '2031-05-11T03:00:00+00:00' },
    { ...object, objectType: 'EVENT', objectId: 'e2', title: 'Night market', startsAt: '2031-05-11T03:00:00+00:00', timezone: 'Asia/Tokyo' },
  ];
  jest.mocked(fetchOwnedApi).mockResolvedValue({ ok: true, status: 200, json: async () => value });
  await render(<ConversationContext {...props()} />);
  await waitFor(() => expect(screen.getByText(`upcoming · ${showMeetupDayTime('2031-05-10T19:30:00')}`)).toBeTruthy());
  expect(screen.getByText(`upcoming · ${dayTime(Date.UTC(2031, 4, 11, 3))}`)).toBeTruthy();
  expect(screen.getByText(/^upcoming · Sun, May 11, 2031, 12:00\sPM \(Tokyo time\)$/)).toBeTruthy();
});
it("shows a meetup's hour as chosen when this phone's clocks skip it, and Cancelled in place of its band", async () => {
  const value = answer() as any;
  value.inputs.sharedObjects.value.projection.upcoming = [
    // 14 March 2027, 02:30 does not exist in Los Angeles, where this phone is.
    { ...object, objectType: 'MEETUP', objectId: 'm1', title: 'Night walk', startsAt: '2027-03-14T02:30:00+00:00' },
    { ...object, objectType: 'MEETUP', objectId: 'm2', title: 'Dinner', startsAt: '2031-05-10T19:30:00+00:00', status: 'cancelled' },
  ];
  jest.mocked(fetchOwnedApi).mockResolvedValue({ ok: true, status: 200, json: async () => value });
  await render(<ConversationContext {...props()} />);
  await waitFor(() => expect(screen.getByText(/^upcoming · .*14.* 0?2:30/)).toBeTruthy());
  expect(screen.getByText(/^Cancelled · .*10.* 0?7:30/)).toBeTruthy();
  expect(screen.queryAllByText(/upcoming/)).toHaveLength(1);
});
