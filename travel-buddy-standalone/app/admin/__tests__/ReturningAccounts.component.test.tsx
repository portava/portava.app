/** The list of matches with earlier bans, over the real services and a mocked server. */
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

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', SECOND = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', PERSON = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', LONG = 'Spoke to them, and the photos differ';
const account = (over: Record<string, unknown> = {}) => ({ id: ID, user_id: PERSON, case_ref: 'SC-000000000001', matched_on: 'email', review_priority: 'raised', state: 'review', look_due_at: '2026-12-28T00:00:00Z', expires_at: '2027-12-25T00:00:00Z', overdue: false,
  decided_at: null, created_at: '2026-12-25T00:00:00Z', handle: 'someone', display_name: 'Some One', asked_at: null, explanation: null, explained_at: null, case: { case_ref: 'SC-000000000001', offence: 'violence', finding: 'What was found', authority: 'Rule 3', evidence_ref: 'E-17', decided_at: '2026-11-01T00:00:00Z', appeal_status: 'not_appealed', expires_at: '2027-12-25T00:00:00Z' }, ...over });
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
const deciding = (answer: Reply | Promise<Reply>, over: Record<string, unknown> = {}) => { reply = call => (call.method === 'POST' ? answer : { status: 200, body: list([account(over)]) }); };
const open = async (testID: string) => { await render(<ReturningAccountsScreen />); await fireEvent.press(await screen.findByTestId(testID)); };
const type = (label: string, text: string) => fireEvent.changeText(screen.getByLabelText(label), text), press = (label: string) => fireEvent.press(screen.getByLabelText(label));

it('asks for nothing when somebody else than an administrator opens it', async () => {
  mockRole = 'user'; await render(<ReturningAccountsScreen />); expect(calls).toEqual([]);
});
it('says what fits, what the earlier ruling was, until when to look, and that nothing has changed for them', async () => {
  reply = () => ({ status: 200, body: list([account(), account({ id: SECOND, matched_on: 'phone', display_name: null, overdue: true, case: null })]) });
  await render(<ReturningAccountsScreen />); await screen.findByText('Some One'); expect(calls[0]!.path).toBe('/api/admin/returning-accounts?state=open&page=1');
  for (const text of [/The same email address/, /Earlier ruling: Violence.*What was found.*E-17/, '@someone', /it can be somebody else/, /LATE\. Look by/]) expect(screen.getByText(text)).toBeTruthy();
  expect(screen.getAllByText(/Nothing has changed for them/)).toHaveLength(2); expect(screen.queryByText(/score/i)).toBeNull();
});
it.each([['not_them', 'Somebody else', 'Noted: somebody else.'], ['no_action', 'Nothing needed', 'Noted: nothing needed.']] as const)('%s needs a reason and a confirmation, and leaves the list only when it is done', async (decision, label, done) => {
  let finish!: (value: Reply) => void; deciding(new Promise(resolve => { finish = resolve; })); await open(`${decision}-${ID}`);
  expect(screen.getByText(`${label}: Some One?`)).toBeTruthy(); await press('Confirm'); await type('Reason', 'too short'); await press('Confirm'); expect(posts()).toEqual([]);
  await type('Reason', ` ${LONG} `); await press('Confirm'); await waitFor(() => expect(posts()).toHaveLength(1)); await press('Saving…'); expect(posts()).toHaveLength(1);
  expect(posts()[0]).toEqual({ method: 'POST', path: `/api/admin/returning-accounts/${ID}/decide`, body: { decision, reason: LONG } }); expect(screen.getByTestId(`returning-${ID}`)).toBeTruthy();
  await act(async () => { finish({ status: 200, body: { ok: true, state: decision } }); }); expect(await screen.findByText(done)).toBeTruthy(); expect(screen.queryByTestId(`returning-${ID}`)).toBeNull();
});
it('restricts only with facts, support, the earlier ruling, and the person heard', async () => {
  deciding({ status: 201, body: { caseNumber: 'RS-0000000001', endsAt: '2026-12-31T00:00:00Z' } }, { asked_at: '2026-12-25T00:00:00Z', explanation: 'I got this number last month', explained_at: '2026-12-26T00:00:00Z' }); await open(`restrict-${ID}`); const refused = async () => { await press('Confirm'); expect(posts()).toEqual([]); };
  await type('Reason', LONG); await refused(); await type('Facts the person may read', 'Three reports about messages at night'); await refused(); await type('What supports the match (team only)', 'The same photos as in the earlier case'); await refused(); await press('Hosting'); await refused(); expect(screen.getByText('The person says: I got this number last month')).toBeTruthy(); await press('I have read the earlier ruling');
  await type('Days, 14 at most', '15'); await refused(); await type('Days, 14 at most', '2'); await press('Confirm'); await waitFor(() => expect(posts()).toHaveLength(1));
  expect(posts()[0]).toEqual({ method: 'POST', path: '/api/admin/safety-restrictions', body: { userId: PERSON, matchId: ID, features: ['hosting'], hours: 48, reasons: LONG, facts: 'Three reports about messages at night', corroboration: 'The same photos as in the earlier case', earlierRulingRead: true, urgent: false } });
  expect(await screen.findByText(/The person was told why and how to object/)).toBeTruthy(); expect(screen.queryByTestId(`returning-${ID}`)).toBeNull();
});
it('asks the person first, and does not restrict somebody who was not heard unless it is urgent', async () => {
  deciding({ status: 200, body: { ok: true } }); await open(`ask-${ID}`); expect(await screen.findByText(/They have 72 hours/)).toBeTruthy(); expect(posts()).toEqual([{ method: 'POST', path: `/api/admin/returning-accounts/${ID}/ask`, body: {} }]); expect(screen.queryByTestId(`ask-${ID}`)).toBeNull(); expect(screen.getByText(/No answer yet/)).toBeTruthy();
  await fireEvent.press(screen.getByTestId(`restrict-${ID}`)); await type('Reason', LONG); await type('Facts the person may read', LONG); await type('What supports the match (team only)', LONG); await press('Hosting'); await press('I have read the earlier ruling'); expect(screen.getByText(/Ask first, unless it is urgent/)).toBeTruthy(); await press('Confirm'); expect(posts()).toHaveLength(1);
  reply = () => ({ status: 201, body: { caseNumber: 'RS-0000000002', endsAt: 'x' } }); await press('It is urgent, there was no time to ask'); await press('Confirm'); await waitFor(() => expect(posts()).toHaveLength(2)); expect(posts()[1]!.body.urgent).toBe(true);
});
it('makes a case, lets only somebody else confirm it with words, and ends a wrong one', async () => {
  const one = (over: Record<string, unknown>) => ({ case_ref: 'SC-000000000001', subject_user_id: PERSON, market: 'TH', offence: 'scam', finding: 'What was found', authority: 'Rule 3', evidence_ref: 'E-17', decided_at: '2026-11-01T00:00:00Z', expires_at: '2027-11-01T00:00:00Z', review_due_at: null, state: 'proposed', proposed_by_me: false, reviews: [], ...over });
  reply = call => (call.method === 'POST' ? { status: 200, body: call.path.endsWith('/safety-cases') ? { caseRef: 'SC-000000000003' } : { ok: true } } : call.path.endsWith('/bans-to-review') ? { status: 200, body: { enabled: true, bans: [{ user_id: PERSON, handle: 'old_one', reason: 'SYNTHETIC', banned_at: '2026-01-01T00:00:00Z', ends_at: null, last_look: null, last_note: null }] } } : call.path.includes('/safety-cases?state=proposed') ? { status: 200, body: { enabled: true, more: false, cases: [one({}), one({ case_ref: 'SC-000000000002', proposed_by_me: true })] } } : call.path.includes('/safety-cases') ? { status: 200, body: { enabled: true, more: false, cases: [] } } : { status: 200, body: list([]) });
  await render(<ReturningAccountsScreen />); await screen.findByText('Nobody waits for a look.'); await press('Cases'); await screen.findByTestId('case-SC-000000000001'); expect(screen.queryByTestId('confirm-SC-000000000002')).toBeNull(); await fireEvent.press(screen.getByTestId('confirm-SC-000000000001')); await fireEvent.press(screen.getAllByLabelText('Confirm')[0]!); expect(posts()).toEqual([]); await type('What you looked at', LONG); await fireEvent.press(screen.getAllByLabelText('Confirm')[0]!); await screen.findByText('Confirmed.'); expect(posts()[0]).toEqual({ method: 'POST', path: '/api/admin/safety-cases/SC-000000000001/confirm', body: { note: LONG } });
  await fireEvent.press(screen.getByTestId('mistaken-SC-000000000001')); await fireEvent.press(screen.getAllByLabelText('Confirm')[0]!); await screen.findByText('Ended.'); expect(posts()[1]!.body).toEqual({ why: 'mistaken_identity' });
  await fireEvent.press(await screen.findByTestId(`look-${PERSON}`)); await fireEvent.press(screen.getAllByLabelText('Confirm')[0]!); expect(posts()).toHaveLength(2); await type('What you looked at', LONG); await fireEvent.press(screen.getAllByLabelText('Confirm')[0]!); await screen.findByText(/The next look is in six months/); expect(posts()[2]).toEqual({ method: 'POST', path: `/api/admin/bans-to-review/${PERSON}`, body: { note: LONG } });
  await press('New case'); await type('Number of the banned account', PERSON); await press('Vietnam'); await press('Violence'); await type('What was found', LONG); await type('By which rule', 'Rule 3'); await type('Where the evidence is', 'E-17'); await type('When the person was told, as 2026-12-31', 'yesterday'); await press('Propose'); expect(posts()).toHaveLength(3); await type('When the person was told, as 2026-12-31', '2026-11-02'); await press('Propose'); await screen.findByText(/Somebody else has to confirm it/);
  expect(posts()[3]!.body).toEqual({ userId: PERSON, market: 'VN', offence: 'violence', finding: LONG, authority: 'Rule 3', evidenceRef: 'E-17', noticeGivenAt: '2026-11-02T00:00:00Z' });
});
it.each([['a refusal', { status: 409, body: { error: 'conflict', message: 'Somebody has decided this already.' } }], ['an answer about something else', { status: 200, body: { ok: true, state: 'other' } }]] as const)('keeps the account and the reason after %s', async (_name, answer) => {
  deciding(answer); await open(`not_them-${ID}`); await type('Reason', LONG); await press('Confirm'); await waitFor(() => expect(posts()).toHaveLength(1)); await screen.findByLabelText('Try again');
  expect(screen.getByTestId(`returning-${ID}`)).toBeTruthy(); expect(screen.getByLabelText('Reason').props.value).toBe(LONG);
});
it.each([['switched off', { enabled: false, ready: false }, /Nobody is compared/], ['without its key', { ready: false }, /key is missing/]] as const)('does not look like good news while it is %s', async (_name, over, text) => {
  reply = () => ({ status: 200, body: list([], over) }); await render(<ReturningAccountsScreen />); expect((await screen.findByTestId('returning-not-working')).props.children).toMatch(text); if (!('enabled' in over)) return; expect(screen.queryByText('Nobody waits for a look.')).toBeNull();
});
it('says when the list did not load, and not that it is empty', async () => {
  reply = () => ({ status: 500, body: { error: 'db_error' } }); await render(<ReturningAccountsScreen />); await screen.findByLabelText('Try again'); expect(screen.queryByText('Nobody waits for a look.')).toBeNull();
  reply = () => ({ status: 200, body: list([]) }); await press('Try again'); expect(await screen.findByText('Nobody waits for a look.')).toBeTruthy();
});
it('shows what was decided, page by page, without anything to decide', async () => {
  reply = call => ({ status: 200, body: call.path.includes('state=open') ? list([]) : call.path.endsWith('page=1') ? list([account({ state: 'restricted', decided_at: '2026-12-26T00:00:00Z' })], { more: true }) : list([account({ id: SECOND, state: 'not_them', handle: 'other', display_name: null })], { page: 2 }) });
  await render(<ReturningAccountsScreen />); await screen.findByText('Nobody waits for a look.'); await press('Decided'); expect(await screen.findByText(/Restricted for a time/)).toBeTruthy(); await press('Load more'); expect(await screen.findByText(/Was somebody else/)).toBeTruthy(); expect(screen.getByText('Some One')).toBeTruthy(); expect(screen.queryByTestId(`not_them-${ID}`)).toBeNull();
});
