/** useRoamWeave — what the grid asks for about the city, whom it leaves out, and that a failed read is no error. */
import React from 'react';
import { act, render } from '@testing-library/react-native';
import { ResolvedLocationContext } from '../../../context/locationContextValue.ts';

const mockListEvents = jest.fn();
// NOTE: intentional stub — the service is an input here; each test sets its answer.
jest.mock('../../../services/events.ts', () => ({ listEvents: (...args: unknown[]) => mockListEvents(...args) }));
const mockGemsAsked: any[] = [];
let mockGems: any[] = [];
const mockRefreshGems = jest.fn();
// NOTE: intentional stub — the gems feed is an input here; each test sets its gems.
jest.mock('../../../hooks/useGemsFeed.ts', () => ({
  useGemsFeed: (options: any) => { mockGemsAsked.push(options); return { items: options.city ? mockGems : [], loading: false, error: null, refresh: mockRefreshGems }; },
}));
let mockBlocked = new Set<string>(), mockBlockers = new Set<string>();
// NOTE: intentional stub — the blocked people are an input here.
jest.mock('../../../context/BlockedIdsContext.tsx', () => ({ useBlockedIds: () => ({ blockedIds: mockBlocked, blockerIds: mockBlockers }) }));
// NOTE: intentional stub — only who the viewer is counts.
jest.mock('../../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: 'me' }) }));
const mockHidden: unknown[] = [];
// NOTE: intentional stub — the viewer has hidden one category; the rule itself has its own suite.
jest.mock('../../../services/hiddenChoices.ts', () => ({
  fromEvent: (event: { category: string }) => ({ category: event.category }), useHiddenChoices: () => mockHidden,
  isHiddenCard: (_: unknown, card: { category?: string | null }) => card.category === 'nightlife',
}));
let mockOwner: object | null;
// NOTE: intentional stub — the signed-in owner is an input here.
jest.mock('../../../services/messagingOwnerRequest.ts', () => ({ captureMessagingOwnerRequest: () => mockOwner }));
let mockFocused = true;
// NOTE: intentional stub — whether the page is in front is an input here.
jest.mock('../../../hooks/useScreenFocused.ts', () => ({ useScreenFocused: () => mockFocused }));

import { useRoamWeave, type RoamWeave } from '../useRoamWeave.ts';

const soon = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const event = (id: string, over: object = {}) => ({
  id, title: id, city: 'Tokyo', timezone: null, startsAt: soon(-10), endsAt: null, category: 'music', coverUrl: null, state: 'open',
  hostId: `host-${id}`, isHost: false, myRsvp: null, isSaved: false, ...over,
});
const gem = (id: string, over: object = {}) => ({ id, gemId: `g-${id}`, tags: [], creator: { id: `maker-${id}` }, location: { placeType: 'view' }, media: [], ...over });

let seen: RoamWeave;
function Probe({ wanted = true, gems = true }: { wanted?: boolean; gems?: boolean }) { seen = useRoamWeave({ wanted, gems }); return null; }
const at = (city: string | null, props: object = {}) => (
  <ResolvedLocationContext.Provider value={{ place: { city } } as unknown as React.ContextType<typeof ResolvedLocationContext>}><Probe {...props} /></ResolvedLocationContext.Provider>
);
const keys = () => seen.extras.map(extra => extra.key);
const answer = (...events: object[]) => mockListEvents.mockResolvedValue({ ok: true, data: { events, page: 1, limit: 20 } });

beforeEach(() => {
  mockListEvents.mockReset(); mockRefreshGems.mockReset(); mockGemsAsked.length = 0; mockGems = []; mockBlocked = new Set(); mockBlockers = new Set();
  mockOwner = { isCurrent: () => true }; mockFocused = true;
});

it('asks the service of the Events tab once, for the city of the viewer, and counts what came', async () => {
  answer(event('a'), event('b', { startsAt: soon(30) }));
  mockGems = [gem('x')];
  const ui = await render(at('Tokyo'));
  expect(mockListEvents).toHaveBeenCalledTimes(1);
  expect(mockListEvents.mock.calls[0][0]).toEqual({ state: 'all', city: 'Tokyo', limit: 20 });
  expect(mockGemsAsked.at(-1)).toMatchObject({ areaMode: 'this_city', category: null, city: 'Tokyo' });
  expect(keys()).toEqual(['event:a', 'event:b', 'gem:x']);
  expect(seen.words).toEqual({ count: 1, words: 'on now in Tokyo', live: true });
  expect(seen.settled).toBe(true);
  await ui.rerender(at('Tokyo'));
  expect(mockListEvents).toHaveBeenCalledTimes(1);
});

it.each([['refused', { ok: false, message: 'no' }], ['unreadable', undefined]])('leaves the events out when the read was %s, and keeps the gems', async (_name, result) => {
  if (result) mockListEvents.mockResolvedValue(result); else mockListEvents.mockRejectedValue(new Error('offline'));
  mockGems = [gem('x')];
  await render(at('Tokyo'));
  expect(keys()).toEqual(['gem:x']);
  expect(seen.words).toBeNull();
  expect(seen.settled).toBe(true);
});

it('leaves out blocked people on both sides and what the viewer hid, but not what is theirs', async () => {
  mockBlocked = new Set(['host-a', 'maker-x']); mockBlockers = new Set(['host-b', 'maker-y']);
  answer(event('a'), event('b'), event('c'), event('hid', { category: 'nightlife' }), event('mine', { category: 'nightlife', isHost: true }), event('said-yes', { category: 'nightlife', myRsvp: 'going' }));
  mockGems = [gem('x'), gem('y'), gem('z'), gem('hid', { location: { placeType: 'nightlife' } }), gem('own', { creator: { id: 'me' }, location: { placeType: 'nightlife' } })];
  await render(at('Tokyo'));
  expect(keys().sort()).toEqual(['event:c', 'event:mine', 'event:said-yes', 'gem:own', 'gem:z']);
});

it.each([
  ['the All view was never open', 'Tokyo', { wanted: false }],
  ['the city is not known', null, {}],
])('asks for nothing while %s, and does not make the posts wait', async (_name, city, props) => {
  await render(at(city, props));
  expect(mockListEvents).not.toHaveBeenCalled();
  expect(mockGemsAsked.every(options => options.city === null)).toBe(true);
  expect(seen.settled).toBe(true);
  expect(keys()).toEqual([]);
});

it('asks for no gems while the Gems page is switched off', async () => {
  answer(event('a'));
  mockGems = [gem('x')];
  await render(at('Tokyo', { gems: false }));
  expect(mockGemsAsked.every(options => options.city === null)).toBe(true);
  expect(keys()).toEqual(['event:a']);
  await act(async () => { seen.refresh(); });
  expect(mockListEvents).toHaveBeenCalledTimes(2);
  expect(mockRefreshGems).not.toHaveBeenCalled();
});

it('shows nothing of the last city in the next one, and drops an answer that comes too late', async () => {
  let late!: (value: unknown) => void;
  mockListEvents.mockImplementationOnce(() => new Promise(resolve => { late = resolve; }));
  const ui = await render(at('Tokyo'));
  answer(event('osaka'));
  await ui.rerender(at('Osaka'));
  expect(keys()).toEqual(['event:osaka']);
  await act(async () => { late({ ok: true, data: { events: [event('tokyo')] } }); });
  expect(keys()).toEqual(['event:osaka']);
  expect(seen.words).toMatchObject({ words: 'on now in Osaka' });
});

it('reads again only when the page is in front', async () => {
  mockFocused = false;
  answer(event('a'));
  const ui = await render(at('Tokyo'));
  expect(mockListEvents).not.toHaveBeenCalled();
  mockFocused = true;
  await ui.rerender(at('Tokyo'));
  expect(mockListEvents).toHaveBeenCalledTimes(1);
});
