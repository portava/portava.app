/** The list of new accounts of people who were banned before, over the real services and a mocked server. */
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';
import ReturningAccountsScreen from '../returning-accounts.tsx';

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

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', SECOND = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab';
const account = (over: Record<string, unknown> = {}) => ({ id: ID, user_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', offence: 'violence', matched_on: 'email', state: 'open', hold: 'account', start_score: null,
  decided_at: null, created_at: '2026-12-25T00:00:00Z', handle: 'someone', display_name: 'Some One', ...over });
const list = (accounts: unknown[], over: Record<string, unknown> = {}) => ({ enabled: true, ready: true, page: 1, more: false, accounts, ...over });
type Reply = { status: number; body: unknown };
let calls: Array<{ method: string; path: string; body: any }> = [], reply: (call: (typeof calls)[number]) => Reply | Promise<Reply>;
const originalFetch = globalThis.fetch, originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;
beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test'; mockRole = 'admin'; calls = []; setDiscoveryViewerFromSession('operator-one'); seedObservedOwnerSession('operator-one', 'initial');
  reply = () => ({ status: 200, body: list([account()]) });
  globalThis.fetch = jest.fn(async (input, init) => {
    const url = new URL(String(input)), call = { method: init?.method ?? 'GET', path: url.pathname + url.search, body: init?.body ? JSON.parse(String(init.body)) : undefined }; calls.push(call);
    const answer = await reply(call); return { ok: answer.status < 300, status: answer.status, headers: { get: () => null }, json: async () => answer.body } as unknown as Response;
  });
});
afterEach(async () => { await cleanup(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); globalThis.fetch = originalFetch; process.env.EXPO_PUBLIC_API_BASE_URL = originalBase; });

const posts = () => calls.filter(call => call.method === 'POST');
/** Lists `account()`, and answers a decision with `answer`. */
const deciding = (answer: Reply | Promise<Reply>) => { reply = call => (call.method === 'POST' ? answer : { status: 200, body: list([account()]) }); };

it('asks for nothing when somebody else than an administrator opens it', async () => {
  mockRole = 'user'; await render(<ReturningAccountsScreen />); expect(calls).toEqual([]);
});
it('says which of the two lists is shown, not only by the filled button', async () => {
  await render(<ReturningAccountsScreen />); await screen.findByText('Some One');
  const chosen = () => ['Waiting', 'Decided'].filter(label => screen.getByLabelText(label).props.accessibilityState.selected);
  expect(chosen()).toEqual(['Waiting']);
  await fireEvent.press(screen.getByLabelText('Decided')); await screen.findByText('Some One'); expect(chosen()).toEqual(['Decided']);
});
it('says what the ban was for, what fits, and what the person can do meanwhile', async () => {
  reply = () => ({ status: 200, body: list([account(), account({ id: SECOND, offence: 'scam', matched_on: 'phone', hold: 'none', display_name: null })]) });
  await render(<ReturningAccountsScreen />); await screen.findByText('Some One');
  expect(calls[0]!.path).toBe('/api/admin/returning-accounts?state=open&page=1');
  for (const text of [/Banned before for: Violence/, /The same email address/, /Cannot use the app meanwhile/, '@someone', /Banned before for: Scam/, /it can be somebody else/, /Can use everything meanwhile/]) expect(screen.getByText(text)).toBeTruthy();
});
it.each([['let_in', 'Let in', /trust score of 10/, 'Let in with a low score.'], ['not_them', 'Somebody else', /without a low score/, 'The account is open like every new one.'], ['keep_out', 'Ban again', /banned for the same offence/, 'The new account is banned.']] as const)(
  '%s needs a reason and a confirmation, and leaves the list only when it is done', async (decision, label, what, done) => {
    let finish!: (value: Reply) => void; deciding(new Promise(resolve => { finish = resolve; }));
    await render(<ReturningAccountsScreen />); await fireEvent.press(await screen.findByTestId(`${decision}-${ID}`));
    expect(screen.getByText(`${label}: Some One?`)).toBeTruthy(); expect(screen.getByText(what)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Confirm')); expect(posts()).toEqual([]);
    await fireEvent.changeText(screen.getByLabelText('Reason'), ' Spoke to them '); await fireEvent.press(screen.getByLabelText('Confirm'));
    await waitFor(() => expect(posts()).toHaveLength(1)); await fireEvent.press(screen.getByLabelText('Saving…')); expect(posts()).toHaveLength(1);
    expect(posts()[0]).toEqual({ method: 'POST', path: `/api/admin/returning-accounts/${ID}/decide`, body: { decision, reason: 'Spoke to them' } });
    expect(screen.getByTestId(`returning-${ID}`)).toBeTruthy();
    await act(async () => { finish({ status: 200, body: { ok: true, state: decision === 'keep_out' ? 'kept_out' : decision } }); });
    await screen.findByText(done); expect(screen.queryByTestId(`returning-${ID}`)).toBeNull();
  });
it.each([['a refusal', { status: 409, body: { error: 'conflict', message: 'This account is held for another reason as well. Lift that first.' } }, /another reason/], ['an answer about something else', { status: 200, body: { ok: true, state: 'not_them' } }, /could not be confirmed/]] as const)(
  'keeps the account and the reason after %s', async (_, answer, said) => {
    deciding(answer); await render(<ReturningAccountsScreen />); await fireEvent.press(await screen.findByTestId(`let_in-${ID}`)); await fireEvent.changeText(screen.getByLabelText('Reason'), 'Spoke to them');
    await fireEvent.press(screen.getByLabelText('Confirm')); await screen.findByText(said); expect(screen.getByTestId(`returning-${ID}`)).toBeTruthy(); expect(screen.getByLabelText('Reason').props.value).toBe('Spoke to them');
  });
it.each([['switched off', { enabled: false, ready: false }, /switched off. Nobody is recognised/, false], ['without its key', { ready: false }, /key is missing/, true]] as const)('does not look like good news while it is %s', async (_, over, said, empty) => {
  reply = () => ({ status: 200, body: list([], over) }); await render(<ReturningAccountsScreen />); await screen.findByText(said); expect(screen.queryByText('Nobody waits for a decision.') !== null).toBe(empty);
});
it('says when the list did not load, and not that it is empty', async () => {
  reply = () => ({ status: 500, body: { error: 'db_error', message: 'Synthetic' } }); await render(<ReturningAccountsScreen />); await screen.findByLabelText('Try again'); expect(screen.queryByText('Nobody waits for a decision.')).toBeNull();
  reply = () => ({ status: 200, body: list([]) }); await fireEvent.press(screen.getByLabelText('Try again')); await screen.findByText('Nobody waits for a decision.');
});
it('shows what was decided, page by page, without anything to decide', async () => {
  reply = call => ({ status: 200, body: call.path.includes('state=open') ? list([account()]) : call.path.endsWith('page=1') ? list([account({ state: 'started', hold: 'none', start_score: 40 })], { more: true }) : list([account({ id: SECOND, state: 'kept_out', display_name: 'Another' })], { page: 2 }) });
  await render(<ReturningAccountsScreen />); await screen.findByText('Some One'); await fireEvent.press(screen.getByLabelText('Decided')); await screen.findByText(/Began with a low score \(40\)/);
  expect(screen.queryByTestId(`let_in-${ID}`)).toBeNull(); await fireEvent.press(screen.getByLabelText('Load more')); await screen.findByText(/Banned again/); expect(screen.getByText(/Began with a low score/)).toBeTruthy(); expect(screen.queryByLabelText('Load more')).toBeNull();
});
it('does not show an older answer over a newer one', async () => {
  let old!: (value: Reply) => void; reply = call => (call.path.includes('state=open') ? new Promise(resolve => { old = resolve; }) : { status: 200, body: list([]) });
  await render(<ReturningAccountsScreen />); await waitFor(() => expect(old).toBeDefined()); await fireEvent.press(screen.getByLabelText('Decided')); await screen.findByText('Nothing was decided yet.');
  await act(async () => { old({ status: 200, body: list([account()]) }); }); expect(screen.queryByText('Some One')).toBeNull();
});
