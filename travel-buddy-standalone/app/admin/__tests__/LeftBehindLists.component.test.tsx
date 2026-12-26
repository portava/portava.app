/** The lists of trips and events whose organizer or host deleted the account, over the real services and a mocked server. */
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';
import TripsWithoutOrganizerScreen from '../trips-without-organizer.tsx';
import EventsWithoutHostScreen from '../events-without-host.tsx';
import { dayTime } from '../../../src/lib/dateTime/dayTime.ts';

let mockRole: string | null = 'admin';
// NOTE: The screen is tested at the admin/session and transport boundaries; native auth is not constructed.
jest.mock('../../../src/hooks/useRequireAdmin.ts', () => ({ useRequireAdmin: () => false }));
jest.mock('../../../src/context/SessionContext.tsx', () => ({ useSession: () => ({ isAuthed: true, userId: 'operator-one', role: mockRole }) }));
jest.mock('../../../src/hooks/usePrivateSurfaceKey.ts', () => ({ usePrivateSurfaceKey: () => 'operator-one' }));
jest.mock('../../../src/services/apiToken', () => ({ ...jest.requireActual('../../../src/services/apiToken'),
  freshToken: jest.fn(async () => require('../../../src/services/__tests__/observedOwnerSessionFixture.ts').observedOwnerAccessToken('operator-one', 'initial')) }));
// NOTE: intentionally exhaustive — synthetic SDK events, real request owner checks.
jest.mock('../../../src/lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners, onAuthStateChange: (listener: unknown) => { listeners.add(listener); return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } }; } } } };
});
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

const uid = (n: number) => 'fa000000-0000-4000-8000-' + String(n).padStart(12, '0');
const TRIP = uid(1), BEN = uid(2), CAM = uid(3), OFFER = uid(4);
const trip = (over: Record<string, unknown> = {}) => ({ id: TRIP, title: 'Synthetic crossing', destination_city: 'Testhaven', start_date: '2031-01-02', end_date: '2031-01-09',
  people: [{ id: CAM, name: 'Cam', handle: 'cam', role: 'co_host' }, { id: BEN, name: null, handle: 'ben', role: 'member' }], asked: null, ...over });
const list = (trips: unknown[], over: Record<string, unknown> = {}) => ({ available: true, deserted: 0, trips, next: null, ...over });
type Reply = { status: number; body: unknown };
let calls: Array<{ method: string; path: string; body: any }> = [], reply: (call: (typeof calls)[number]) => Reply | Promise<Reply>;
const originalFetch = globalThis.fetch, originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;
beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test'; mockRole = 'admin'; calls = []; setDiscoveryViewerFromSession('operator-one'); seedObservedOwnerSession('operator-one', 'initial');
  reply = () => ({ status: 200, body: list([trip()]) });
  globalThis.fetch = jest.fn(async (input, init) => {
    const url = new URL(String(input)), call = { method: init?.method ?? 'GET', path: url.pathname + url.search, body: init?.body ? JSON.parse(String(init.body)) : undefined }; calls.push(call);
    const answer = await reply(call); return { ok: answer.status < 300, status: answer.status, headers: { get: () => null }, json: async () => answer.body } as unknown as Response;
  });
});
afterEach(async () => { await cleanup(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); globalThis.fetch = originalFetch; process.env.EXPO_PUBLIC_API_BASE_URL = originalBase; });
const posts = () => calls.filter(call => call.method === 'POST');
const posting = (answer: (call: (typeof calls)[number]) => Reply | Promise<Reply>, trips = [trip()]) => { reply = call => (call.method === 'POST' ? answer(call) : { status: 200, body: list(trips) }); };
const said = (call: (typeof calls)[number], told = true): Reply => ({ status: 200, body: { offer: call.body.command, successor: call.body.successor, told } });
async function giveReason() { await fireEvent.changeText(screen.getByLabelText('Reason'), ' Their crew wrote to us '); await fireEvent.press(screen.getByLabelText('Confirm')); }

it('asks for nothing when somebody else than an administrator opens it', async () => {
  mockRole = 'user'; await render(<TripsWithoutOrganizerScreen />); expect(calls).toEqual([]);
});
it('asks somebody on the trip only with a reason and a confirmation, and says that nothing changes until they agree', async () => {
  let finish!: (value: Reply) => void; posting(() => new Promise(resolve => { finish = resolve; }));
  await render(<TripsWithoutOrganizerScreen />); await screen.findByText('Synthetic crossing');
  expect(calls[0]!.path).toBe('/api/admin/trips/without-organizer'); expect(screen.getByLabelText('Ask Cam (co-host)')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Ask @ben')); expect(screen.getByText('Ask @ben to organize “Synthetic crossing”?')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Confirm')); expect(posts()).toEqual([]);
  await giveReason(); await waitFor(() => expect(posts()).toHaveLength(1)); await fireEvent.press(screen.getByLabelText('Saving…')); expect(posts()).toHaveLength(1);
  expect(posts()[0]).toEqual({ method: 'POST', path: `/api/admin/trips/${TRIP}/organizer-offer`, body: { successor: BEN, reason: 'Their crew wrote to us', command: expect.stringMatching(/^[0-9a-f-]{36}$/) } });
  await act(async () => { finish(said(posts()[0]!)); });
  await screen.findByText('@ben is asked. Nothing changes until they say yes.'); expect(screen.getByText('@ben was asked and has not answered yet.')).toBeTruthy(); expect(screen.getByLabelText('Stop asking @ben')).toBeTruthy();
});
it('says when the notice could not be sent', async () => {
  posting(call => said(call, false)); await render(<TripsWithoutOrganizerScreen />); await fireEvent.press(await screen.findByLabelText('Ask @ben')); await giveReason();
  await screen.findByText(/is asked, but the notice could not be sent/);
});
it('sends the same question again after a lost answer, so that nobody is asked twice', async () => {
  let first = true; posting(call => { if (first) { first = false; throw new Error('interrupted'); } return said(call); });
  await render(<TripsWithoutOrganizerScreen />); await fireEvent.press(await screen.findByLabelText('Ask @ben')); await giveReason();
  await waitFor(() => expect(screen.getByLabelText('Confirm')).toBeTruthy()); expect(screen.queryByText(/is asked\\./)).toBeNull(); await fireEvent.press(screen.getByLabelText('Confirm'));
  await screen.findByText('@ben is asked. Nothing changes until they say yes.'); expect(posts()).toHaveLength(2); expect(posts()[1]!.body).toEqual(posts()[0]!.body);
});
it('keeps the question and the reason after a refusal, and shows why', async () => {
  posting(() => ({ status: 409, body: { error: 'conflict', message: 'You cannot ask yourself. Another administrator has to. Nothing was changed.' } }));
  await render(<TripsWithoutOrganizerScreen />); await fireEvent.press(await screen.findByLabelText('Ask @ben')); await giveReason();
  await screen.findByText(/Another administrator has to/); expect(screen.getByLabelText('Reason').props.value).toBe(' Their crew wrote to us ');
});
it('takes a question back', async () => {
  posting(() => ({ status: 200, body: { withdrawn: true } }), [trip({ asked: { offer: OFFER, successor: BEN } })]);
  await render(<TripsWithoutOrganizerScreen />); await fireEvent.press(await screen.findByLabelText('Stop asking @ben')); await giveReason();
  await screen.findByText('@ben is not asked any more.'); expect(posts()[0]).toMatchObject({ path: `/api/admin/trips/${TRIP}/organizer-offer/withdraw`, body: { offer: OFFER, successor: BEN } }); expect(screen.getByLabelText('Ask @ben')).toBeTruthy();
});
it('loads the rest, and says how many trips nobody is left on', async () => {
  reply = call => ({ status: 200, body: call.path.includes('after=') ? list([trip({ id: uid(9), title: 'Second crossing' })], { deserted: 2 }) : list([trip()], { next: TRIP, deserted: 2 }) });
  await render(<TripsWithoutOrganizerScreen />); await fireEvent.press(await screen.findByLabelText('Load more')); await screen.findByText('Second crossing');
  expect(calls[1]!.path).toBe(`/api/admin/trips/without-organizer?after=${TRIP}`); expect(screen.getByText('Synthetic crossing')).toBeTruthy(); expect(screen.getByText('2 more trips have nobody left who could take over.')).toBeTruthy();
});
it('does not look like good news while it is not available, or did not load', async () => {
  reply = () => ({ status: 200, body: list([], { available: false }) }); await render(<TripsWithoutOrganizerScreen />); await screen.findByTestId('takeover-not-available'); expect(screen.queryByText('No trip waits for a new organizer.')).toBeNull(); await cleanup();
  reply = () => ({ status: 500, body: { error: 'db_error', message: 'Synthetic' } }); await render(<TripsWithoutOrganizerScreen />); await screen.findByLabelText('Try again'); expect(screen.queryByText('No trip waits for a new organizer.')).toBeNull();
  reply = () => ({ status: 200, body: list([]) }); await fireEvent.press(screen.getByLabelText('Try again')); await screen.findByText('No trip waits for a new organizer.');
});

const START = '2031-01-02T18:00:00+00:00';
const event = (over: Record<string, unknown> = {}) => ({ id: TRIP, title: 'Synthetic walk', city: 'Testhaven', starts_at: START, ends_at: null, state: 'open', others: 0, asked: null,
  people: [{ id: CAM, name: 'Cam', handle: 'cam', role: 'moderator' }, { id: BEN, name: null, handle: 'ben', role: 'guest' }], ...over });
const events = (rows: unknown[], over: Record<string, unknown> = {}) => ({ available: true, deserted: 0, events: rows, next: null, ...over });
it('events: asks somebody who is part of it, and says who will see it after a yes', async () => {
  reply = call => (call.method === 'POST' ? said(call) : { status: 200, body: events([event({ others: 2 })], { deserted: 1 }) });
  await render(<EventsWithoutHostScreen />); await screen.findByText('Synthetic walk'); expect(calls[0]!.path).toBe('/api/admin/events/without-host');
  for (const text of [`Testhaven · ${dayTime(START)}`, '2 more people are going.', 'One more event has nobody left who could take over.']) expect(screen.getByText(text)).toBeTruthy();
  expect(screen.getByLabelText('Ask Cam (moderator)')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Ask @ben')); expect(screen.getByText('Ask @ben to host “Synthetic walk”?')).toBeTruthy(); expect(screen.getByText(/only the people who are part of it can see it, until the new host opens it/)).toBeTruthy();
  await giveReason(); await screen.findByText('@ben is asked. Nothing changes until they say yes.');
  expect(posts()[0]).toEqual({ method: 'POST', path: `/api/admin/events/${TRIP}/host-offer`, body: { successor: BEN, reason: 'Their crew wrote to us', command: expect.stringMatching(/^[0-9a-f-]{36}$/) } });
});
it('events: a question can be taken back also from somebody who is not among the first twenty', async () => {
  reply = call => (call.method === 'POST' ? { status: 200, body: { withdrawn: true } } : { status: 200, body: events([event({ state: 'draft', asked: { offer: OFFER, successor: uid(8), name: 'Far Down', handle: null } })]) });
  await render(<EventsWithoutHostScreen />); await screen.findByText('Far Down was asked and has not answered yet.'); expect(screen.getByText('Testhaven · Postponed')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Stop asking Far Down')); await giveReason(); await screen.findByText('Far Down is not asked any more.');
  expect(posts()[0]).toEqual({ method: 'POST', path: `/api/admin/events/${TRIP}/host-offer/withdraw`, body: { offer: OFFER, successor: uid(8), reason: 'Their crew wrote to us' } });
});
