/** The screens of the five planned countries, over the real services and a mocked server: Request review (signed out), one's own
 * data requests, and the desk of the team. */
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { setDiscoveryViewerFromSession } from '../../src/services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession } from '../../src/services/__tests__/observedOwnerSessionFixture.ts';
import FiveMarketsScreen from '../admin/five-markets.tsx';
import PrivacyRequestsScreen from '../privacy-requests.tsx';
import SafetyReviewScreen from '../safety-review.tsx';

let mockRole = 'admin', mockAuthed = true, mockParams: Record<string, string> = {};
// NOTE: The screens are tested at the session and transport boundaries; native auth is not constructed.
jest.mock('expo-router', () => ({ router: { back: jest.fn(), push: jest.fn(), replace: jest.fn(), canGoBack: () => true }, useLocalSearchParams: () => mockParams }));
jest.mock('../../src/hooks/useRequireAdmin.ts', () => ({ useRequireAdmin: () => false }));
jest.mock('../../src/context/SessionContext.tsx', () => ({ useSession: () => ({ isAuthed: mockAuthed, userId: 'operator-one', role: mockRole }) }));
jest.mock('../../src/hooks/usePrivateSurfaceKey.ts', () => ({ usePrivateSurfaceKey: () => 'operator-one' }));
jest.mock('../../src/services/apiToken', () => ({ ...jest.requireActual('../../src/services/apiToken'), freshToken: jest.fn(async () => require('../../src/services/__tests__/observedOwnerSessionFixture.ts').observedOwnerAccessToken('operator-one', 'initial')) }));
// NOTE: intentionally exhaustive — synthetic SDK events, real request owner checks.
jest.mock('../../src/lib/supabase.ts', () => { const listeners = new Set(); return { isSupabaseConfigured: true, supabase: { auth: { listeners, onAuthStateChange: (listener: unknown) => { listeners.add(listener); return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } }; } } } }; });
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

type Call = { method: string; path: string; body: any; auth: string | null }; type Reply = { status: number; body: unknown };
let calls: Call[] = [], reply: (call: Call) => Reply; const originalFetch = globalThis.fetch, originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;
beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test'; mockRole = 'admin'; mockAuthed = true; mockParams = {}; calls = []; setDiscoveryViewerFromSession('operator-one'); seedObservedOwnerSession('operator-one', 'initial');
  globalThis.fetch = jest.fn(async (input, init) => { const url = new URL(String(input)), headers = new Headers(init?.headers as HeadersInit), call = { method: init?.method ?? 'GET', path: url.pathname + url.search, body: init?.body ? JSON.parse(String(init.body)) : undefined, auth: headers.get('authorization') }; calls.push(call); const answer = reply(call); return { ok: answer.status < 300, status: answer.status, headers: { get: () => null }, json: async () => answer.body } as unknown as Response; });
});
afterEach(async () => { await cleanup(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); globalThis.fetch = originalFetch; process.env.EXPO_PUBLIC_API_BASE_URL = originalBase; });
const posts = () => calls.filter(call => call.method === 'POST'), type = (label: string, text: string) => fireEvent.changeText(screen.getByLabelText(label), text), press = (label: string) => fireEvent.press(screen.getByLabelText(label)), LONG = 'This number belonged to somebody else before';
const ASKED = { received: true, reference: 'RV-0000000001', lookBy: '2027-01-02T00:00:00Z', decideBy: '2027-01-04T00:00:00Z' };

describe('Request review', () => {
  beforeEach(() => { mockAuthed = false; disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); });
  it('sends an objection without any login, with the number from the notice, and says who looks until when', async () => {
    mockParams = { case: 'RS-0123456789' }; reply = () => ({ status: 201, body: ASKED }); await render(<SafetyReviewScreen />); expect(screen.getByLabelText('Case number').props.value).toBe('RS-0123456789');
    await press('Send'); await type('Code', 'ABCDEFGHJKMN'); await type('What happened', 'short'); await press('Send'); expect(calls).toEqual([]); await type('What happened', LONG); await press('Send'); await screen.findByTestId('review-sent');
    expect(calls).toEqual([{ method: 'POST', path: '/api/safety-review', body: { caseNumber: 'RS-0123456789', code: 'ABCDEFGHJKMN', statement: LONG }, auth: null }]); expect(screen.getByText(/RV-0000000001/)).toBeTruthy(); expect(screen.getByLabelText('What happened').props.value).toBe('');
  });
  it('takes somebody without a case number, and tells somebody in danger to call first', async () => {
    reply = () => ({ status: 503, body: { error: 'feature_disabled', message: 'This is not available yet. If somebody is in danger now, call the emergency services.', call: { emergency: { police: '191', note: 3 }, child: null } } }); await render(<SafetyReviewScreen />); await press('Somebody is in danger'); expect(screen.getByRole('alert').props.children).toMatch(/call the emergency services first/);
    await type('How we can reach you', 'me@example.invalid'); await press('Thailand'); await type('What happened', LONG); await press('Send'); await screen.findByText(/not available yet/); expect(screen.getByText('Police: 191')).toBeTruthy(); expect(posts()[0]!.body).toEqual({ kind: 'danger', contact: 'me@example.invalid', statement: LONG, market: 'TH' }); expect(screen.getByLabelText('What happened').props.value).toBe(LONG);
  });
  it('shows where it stands, and an answer that nobody can read is no "received"', async () => {
    reply = () => ({ status: 200, body: { caseNumber: 'RS-0123456789', features: ['hosting'], startsAt: '2027-01-01T00:00:00Z', endsAt: '2027-01-05T00:00:00Z', inForce: false, reviews: [{ reference: 'RV-1', received_at: '2027-01-01T00:00:00Z', look_due_at: '2027-01-02T00:00:00Z', decide_due_at: '2027-01-04T00:00:00Z', delay_reason: null, outcome: 'lifted', outcome_reasons: 'It was somebody else.', decided_at: '2027-01-02T00:00:00Z' }] } });
    await render(<SafetyReviewScreen />); await type('Case number', 'RS-0123456789'); await type('Code', 'ABCDEFGHJKMN'); await press('Where it stands'); await screen.findByTestId('review-status'); expect(screen.getByText(/not in force any more/)).toBeTruthy(); expect(screen.getByText(/The restriction was lifted. It was somebody else./)).toBeTruthy();
    reply = () => ({ status: 201, body: { ok: 1 } }); await type('What happened', LONG); await press('Send'); await screen.findByText(/did not understand the answer/); expect(screen.queryByTestId('review-sent')).toBeNull(); reply = () => { throw new Error('offline'); }; await press('Send'); await screen.findByText(/could not be sent/);
  });
});
describe('Request review, signed in', () => {
  const RID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', QID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', own = (over: object = {}) => ({ questions: [], restrictions: [{ id: RID, caseNumber: 'RS-0123456789', startsAt: '2027-01-01T00:00:00Z', endsAt: '2027-01-05T00:00:00Z', inForce: true, words: [{ title: 'A temporary restriction', body: 'Why: SYNTHETIC. Code: ABCDEFGHJKMN', at: '2027-01-01T00:00:00Z' }], reviews: [] }], ...over });
  it('shows somebody who is held the whole notice, and takes the objection without the code', async () => {
    reply = call => (call.method === 'POST' ? { status: 201, body: ASKED } : { status: 200, body: own() }); await render(<SafetyReviewScreen />); await screen.findByText(/Code: ABCDEFGHJKMN/); await fireEvent.press(screen.getByTestId(`object-${RID}`)); await press('Send this'); expect(posts()).toEqual([]); await type('Why this is wrong', LONG); await press('Send this'); await screen.findByText(/We received your objection/);
    expect(posts()[0]).toMatchObject({ path: '/api/me/safety-restrictions/object', body: { id: RID, statement: LONG } }); expect(posts()[0]!.auth).toMatch(/^Bearer /);
  });
  it('asks the question of the team, and leaves the form below when nothing can be read', async () => {
    reply = call => (call.method === 'POST' ? { status: 200, body: { ok: true } } : { status: 200, body: { restrictions: [], questions: [{ id: QID, askedAt: 'x', answered: false, words: [{ title: 'A question', body: 'Nothing has changed for you.', at: 'x' }] }] } }); const { unmount } = await render(<SafetyReviewScreen />); await screen.findByText('A question'); await fireEvent.press(screen.getByTestId(`answer-${QID}`)); await type('Your answer', LONG); await press('Send this'); await screen.findByText(/A person reads it/); expect(posts()[0]).toMatchObject({ path: '/api/me/safety-restrictions/explain', body: { id: QID, statement: LONG } });
    await unmount(); reply = () => ({ status: 500, body: {} }); await render(<SafetyReviewScreen />); await screen.findByText(/could not be loaded/); expect(screen.getByLabelText('Case number')).toBeTruthy();
  });
});
describe('Your data requests', () => {
  const mine = (over: object = {}) => ({ available: true, requests: [], ...over }), OLD = { reference: 'PR-1', kind: 'erase', received_at: '2027-01-01T00:00:00Z', answer_due_at: '2027-01-03T00:00:00Z', done_due_at: '2027-01-21T00:00:00Z', extension_reason: null, outcome: 'partly', outcome_reasons: 'Everything else is gone.', kept: [{ what: 'one payment record', why: 'tax law', until: '2036-12-31' }], closed_at: '2027-01-05T00:00:00Z' };
  it('sends one with both deadlines in the answer, and shows what was kept, why and until when', async () => {
    reply = call => (call.method === 'POST' ? { status: 201, body: { reference: 'PR-2', answerBy: '2027-01-03T00:00:00Z', doneBy: '2027-01-21T00:00:00Z' } } : { status: 200, body: mine({ requests: [OLD] }) }); await render(<PrivacyRequestsScreen />); await screen.findByText(/Kept until 2036-12-31: one payment record. Why: tax law/); expect(screen.getByText(/Done in part. Everything else is gone./)).toBeTruthy();
    await press('Send'); expect(posts()).toEqual([]); await press('Object to how it is used'); await press('Send'); await screen.findByText(/Reference PR-2/); expect(posts()[0]!.body).toEqual({ kind: 'object' }); expect(posts()[0]!.auth).toMatch(/^Bearer /);
  });
  it('offers no form while it is off, and says when the list did not load', async () => {
    reply = () => ({ status: 200, body: mine({ available: false }) }); const { unmount } = await render(<PrivacyRequestsScreen />); await screen.findByTestId('requests-off'); expect(screen.queryByLabelText('Send')).toBeNull(); await unmount(); reply = () => ({ status: 500, body: {} }); await render(<PrivacyRequestsScreen />); await screen.findByText(/could not be loaded/); expect(screen.queryByTestId('requests-off')).toBeNull();
  });
});
describe('the desk of the team', () => {
  const REVIEW = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', reference: 'RV-1', kind: 'appeal', contact: null, statement: LONG, market: 'TH', received_at: '2027-01-01T00:00:00Z', look_due_at: '2027-01-02T00:00:00Z', decide_due_at: '2027-01-04T00:00:00Z', first_look_at: null, overdue: true, i_imposed_it: false, restriction: { id: 'r', case_number: 'RS-1', features: ['hosting'], reasons: 'Why', facts: 'What', automation: 'None', ends_at: '2027-01-05T00:00:00Z', state: 'active' } };
  const INCIDENT = { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', reference: 'CS-1', source: 'staff', subject_type: 'media_asset', state: 'known', danger_now: true, opened_at: '2027-01-01T00:00:00Z', blocked_at: '2027-01-01T00:00:00Z', preserved_at: null, held: true, files: 2, open_ends: [], markets: ['PH'], duties: [{ duty_id: 'ph_report', kind: 'do', due_at: '2027-01-02T00:00:00Z', ours: false, done_at: null, reference: null, what: 'Report to the DOJ', overdue: true }, { duty_id: 'us_keep', kind: 'keep', due_at: '2028-01-02T00:00:00Z', ours: false, done_at: null, reference: null, what: 'Preserve', overdue: false }] };
  const answers: Record<string, unknown> = { '/api/admin/market-readiness': { status: 'NO-GO', features: [{ feature: 'payments', state: 'off', missing: [{ id: 'provider_agreement', market: 'TH', by: 'provider', why: 'none', what: 'A signed agreement' }, { id: 'provider_agreement', market: 'JP', by: 'provider', why: 'none', what: 'A signed agreement' }] }] }, '/api/admin/safety-reviews?state=open': { enabled: false, reviews: [REVIEW], more: false }, '/api/admin/privacy-requests': { enabled: true, requests: [], more: false }, '/api/admin/child-safety': { enabled: true, incidents: [INCIDENT], contacts: [] } };
  beforeEach(() => { reply = call => (call.method === 'POST' ? { status: 200, body: { ok: true } } : { status: 200, body: answers[call.path] }); });
  it('says NO-GO first, with who has to confirm what for which country, and offers no switch', async () => {
    await render(<FiveMarketsScreen />); expect((await screen.findByTestId('desk-status')).props.children).toMatch(/^NO-GO/); expect(screen.getByText(/A signed agreement \(payment provider: TH, JP\)/)).toBeTruthy(); expect(screen.queryAllByRole('switch')).toEqual([]); expect(posts()).toEqual([]);
  });
  it('answers an objection with reasons, and not one that the same person decided', async () => {
    await render(<FiveMarketsScreen />); await screen.findByTestId('desk-status'); await press('Objections'); await screen.findByText(/LATE. Objection/); expect(screen.getByTestId('desk-off')).toBeTruthy(); await fireEvent.press(screen.getByTestId(`mistaken-${REVIEW.id}`)); await press('Confirm'); await type('Reasons', 'short'); await press('Confirm'); expect(posts()).toEqual([]); await type('Reasons', LONG); await press('Confirm'); await screen.findByText(/The match is gone/);
    expect(posts()[0]).toMatchObject({ path: `/api/admin/safety-reviews/${REVIEW.id}/decide`, body: { outcome: 'lifted', reasons: LONG, mistaken: true } }); answers['/api/admin/safety-reviews?state=open'] = { enabled: true, reviews: [{ ...REVIEW, i_imposed_it: true }], more: false }; await press('Objections'); await screen.findByText(/Somebody else has to answer/); expect(screen.queryByTestId(`lift-${REVIEW.id}`)).toBeNull();
  });
  it('shows danger and late duties, and counts a report only with a number', async () => {
    await render(<FiveMarketsScreen />); await screen.findByTestId('desk-status'); await press('Child safety'); await screen.findByText(/DANGER NOW. CS-1/); expect(screen.getByText(/LATE. By .*Report to the DOJ/)).toBeTruthy(); expect(screen.getByText(/No contact of an authority is confirmed yet/)).toBeTruthy(); expect(screen.queryByLabelText('Close')).toBeNull();
    await fireEvent.press(screen.getByTestId('done-ph_report')); await press('Confirm'); expect(posts()).toEqual([]); await type('Number or note', 'DOJ-1'); await press('Confirm'); await waitFor(() => expect(posts()).toHaveLength(1)); expect(posts()[0]!.body).toEqual({ step: 'done', duty: 'ph_report', reference: 'DOJ-1' });
  });
  it('says when nobody knows whose account it is, and asks where the evidence is', async () => {
    answers['/api/admin/child-safety'] = { enabled: true, contacts: [], incidents: [{ ...INCIDENT, open_ends: ['account'] }] }; await render(<FiveMarketsScreen />); await screen.findByTestId('desk-status'); await press('Child safety'); await screen.findByText(/Not known yet: whose account it is/); await fireEvent.press(screen.getByTestId(`account-${INCIDENT.id}`)); await type('Number of the account', 'short'); await press('Confirm'); expect(posts()).toEqual([]); await type('Number of the account', REVIEW.id); await press('Confirm'); await waitFor(() => expect(posts()).toHaveLength(1)); expect(posts()[0]!.body).toEqual({ step: 'complete', account_id: REVIEW.id });
    await screen.findByText('Noted.'); await fireEvent.press(await screen.findByTestId(`preserve-${INCIDENT.id}`)); await type('Only without a file: where the evidence is', 'CASE-0001, room 3'); await press('Confirm'); await waitFor(() => expect(posts()).toHaveLength(2)); expect(posts()[1]).toMatchObject({ path: `/api/admin/child-safety/${INCIDENT.id}/preserve`, body: { evidence: 'CASE-0001, room 3' } });
  });
  it('closes a data request in part only with what stays, why and until when', async () => {
    const row = { id: REVIEW.id, reference: 'PR-1', kind: 'erase', market: 'VN', statement: null, received_at: 'x', answer_due_at: '2027-01-02T00:00:00Z', done_due_at: '2027-01-20T00:00:00Z', longest_extension_days: 20, answered_at: null, extended_at: null, overdue: false }; answers['/api/admin/privacy-requests'] = { enabled: true, more: false, requests: [row] }; await render(<FiveMarketsScreen />); await screen.findByTestId('desk-status'); await press('Data requests'); await fireEvent.press(await screen.findByTestId(`partly-${row.id}`));
    await type('What was done', LONG); await press('Confirm'); expect(posts()).toEqual([]); await type('What stays', 'one payment record'); await type('Why it stays', 'tax law'); await type('Until when', '2036-12-31'); await press('Confirm'); await waitFor(() => expect(posts()).toHaveLength(1)); expect(posts()[0]!.body).toEqual({ step: 'close', outcome: 'partly', reasons: LONG, kept: [{ what: 'one payment record', why: 'tax law', until: '2036-12-31' }] });
    await fireEvent.press(await screen.findByTestId(`extend-${row.id}`)); await type('Why', LONG); await type('How many days', '5'); await press('Confirm'); await waitFor(() => expect(posts()).toHaveLength(2)); expect(posts()[1]!.body).toEqual({ step: 'extend', days: 5, reason: LONG });
  });
  it('lets a legal hold go only with two people, and says when files are missing', async () => {
    const hold = { id: REVIEW.id, table_name: 'messages', record_ids: ['x'], kind: 'claim', market: 'US', legal_reason: LONG, reference: 'H-1', owner_name: 'Owner', expires_at: '2027-03-01T00:00:00Z', review_due_at: '2027-02-01T00:00:00Z', review_overdue: false, files_missing: 1, release_asked: true, release_asked_by_me: true, release_reason: 'over' }; answers['/api/admin/legal-holds'] = { holds: [hold] }; await render(<FiveMarketsScreen />); await screen.findByTestId('desk-status'); await press('Legal holds'); await screen.findByText(/1 files could not be copied/); expect(screen.queryByTestId(`release-hold-${hold.id}`)).toBeNull(); expect(screen.getByText(/Somebody else has to agree/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId(`copy-hold-${hold.id}`)); await press('Confirm'); await screen.findByText(/Tried again/); expect(posts()).toMatchObject([{ path: `/api/admin/legal-holds/${hold.id}/copy`, body: {} }]); calls = [];
    answers['/api/admin/legal-holds'] = { holds: [{ ...hold, files_missing: null, release_asked_by_me: false }] }; await press('Legal holds'); await screen.findByText(/were not copied yet/); await fireEvent.press(await screen.findByTestId(`release-hold-${hold.id}`)); await type('Why', LONG); await press('Confirm'); await waitFor(() => expect(posts()).toHaveLength(1)); expect(posts()[0]!.body).toEqual({ what: 'release', reason: LONG });
  });
  it('opens an incident and holds records from a form that has to be complete', async () => {
    await render(<FiveMarketsScreen />); await screen.findByTestId('desk-status'); await press('Forms'); await fireEvent.press(await screen.findByTestId('form-incident')); await press('message'); await type('Its number', REVIEW.id); await press('Confirm'); expect(posts()).toEqual([]); await press('yes'); reply = call => (call.method === 'POST' ? { status: 201, body: { id: 'x', reference: 'CS-1', again: false } } : { status: 200, body: answers[call.path] }); await press('Confirm'); await waitFor(() => expect(posts()).toHaveLength(1)); expect(posts()[0]).toMatchObject({ path: '/api/admin/child-safety', body: { subjectType: 'message', subjectId: REVIEW.id, dangerNow: true } });
    await fireEvent.press(await screen.findByTestId('form-hold')); await press('messages'); await type('Their numbers, one per line', `${REVIEW.id}\n${INCIDENT.id}`); await press('order'); await press('PH'); await type('File number', 'F-1'); await type('Who is responsible', 'Owner'); await type('How many days', '90'); await type('The legal reason', LONG); await press('Confirm'); await waitFor(() => expect(posts()).toHaveLength(2)); expect(posts()[1]!.body).toEqual({ table: 'messages', recordIds: [REVIEW.id, INCIDENT.id], kind: 'order', market: 'PH', legalReason: LONG, reference: 'F-1', ownerName: 'Owner', days: 90 });
  });
  it('is nothing for somebody else than an administrator', async () => { mockRole = 'user'; await render(<FiveMarketsScreen />); expect(calls).toEqual([]); });
});
