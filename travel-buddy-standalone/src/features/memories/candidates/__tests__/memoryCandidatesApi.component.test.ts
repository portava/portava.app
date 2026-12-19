/**
 * memoryCandidatesApi — the three answers a read can have stay apart:
 * candidates, `not_deployed` (404 feature_disabled), and a failure. A 404 that
 * is NOT feature_disabled is `not_found`, never "not deployed"; a confirm
 * carries an Idempotency-Key so a retry is the same command.
 *
 * Run with: pnpm test:component
 */
// NOTE: intentionally exhaustive — use the application's observer with a synthetic SDK session.
jest.mock('../../../../lib/supabase.ts', () => require('../../../../services/__tests__/observedAuthStub.ts'));
// NOTE: intentionally exhaustive — token refresh is held at the test login.
jest.mock('../../../../services/apiToken.ts', () => ({ freshToken: async () => mockToken }));
import { disposeObservedOwnerSession, seedObservedOwnerSession } from '../../../../services/__tests__/observedOwnerSessionFixture.ts';
import { setDiscoveryViewerFromSession } from '../../../../services/discoveryViewerScope.ts';
const account = '11111111-1111-4111-8111-111111111111';
let mockToken = '';
const initialBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const initialFetch = globalThis.fetch;
beforeEach(() => {
  setDiscoveryViewerFromSession(account);
  mockToken = seedObservedOwnerSession(account, 'one').access_token;
});
afterEach(() => {
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
});
afterAll(() => {
  globalThis.fetch = initialFetch;
  if (initialBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = initialBase;
});

import { listMemoryCandidates, confirmMemoryCandidate, rejectMemoryCandidate, detectMemoryCandidates } from '../memoryCandidatesApi.ts';

const realFetch = globalThis.fetch;
let calls: Array<{ url: string; init: RequestInit | undefined }> = [];
function respond(status: number, body: unknown) {
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
  }) as typeof fetch;
}
beforeEach(() => { calls = []; process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test'; });
afterEach(() => { globalThis.fetch = realFetch; });

it('404 feature_disabled is not_deployed; a plain 404 is not_found; 503 is unavailable', async () => {
  respond(404, { error: 'feature_disabled', message: 'Memory suggestions are not available yet.' });
  expect(await listMemoryCandidates()).toEqual({ ok: false, kind: 'not_deployed', message: 'Memory suggestions are not available yet.' });
  respond(404, { error: 'not_found', message: 'Suggestion not found' });
  expect((await rejectMemoryCandidate('ep-1') as { kind?: string }).kind).toBe('not_found');
  respond(503, { error: 'degraded_unavailable', message: 'x' });
  expect((await listMemoryCandidates() as { kind?: string }).kind).toBe('unavailable');
});

it('a malformed 200 is unavailable, never an empty inbox', async () => {
  respond(200, { candidates: 'nope' });
  const r = await listMemoryCandidates();
  expect(r.ok).toBe(false);
});

it('confirm sends an Idempotency-Key and reports the Memory; detect sends the trip', async () => {
  respond(200, { ok: true, episodeId: 'ep-1', memoryId: account, state: 'confirmed' });
  const r = await confirmMemoryCandidate('ep-1', null, 'op-123');
  expect(r).toEqual({ ok: true, memoryId: account });
  expect((calls[0]!.init!.headers as Record<string, string>)['Idempotency-Key']).toBe('op-123');
  respond(200, { report: { tripId: 'trip-9', capturesRead: 0, capturesWithoutTime: 0, capturesAlreadyInMemories: 0, candidates: [] } });
  expect((await detectMemoryCandidates('trip-9')).ok).toBe(true);
  expect(JSON.parse(String(calls[1]!.init!.body))).toEqual({ tripId: 'trip-9' });
});

it('409 is conflict', async () => {
  respond(409, { error: 'conflict', message: 'This suggestion has already been decided.' });
  expect((await confirmMemoryCandidate('ep-1', null) as { kind?: string }).kind).toBe('conflict');
});

it('every Keep of one candidate carries the SAME key — a second tap or a retry is the same command', async () => {
  respond(200, { ok: true, episodeId: 'ep-7', memoryId: account, state: 'confirmed' });
  await confirmMemoryCandidate('ep-7', null);
  await confirmMemoryCandidate('ep-7', null);
  const keys = calls.map((c) => (c.init!.headers as Record<string, string>)['Idempotency-Key']);
  expect(keys).toEqual(['memory-candidate:ep-7', 'memory-candidate:ep-7']);
});

it.each([
  ['mismatched keep', () => confirmMemoryCandidate('ep-1', null), { ok: true, episodeId: 'other', state: 'confirmed', memoryId: account }],
  ['refused keep', () => confirmMemoryCandidate('ep-1', null), { ok: false, episodeId: 'ep-1', state: 'confirmed', memoryId: account }],
  ['redirect', () => confirmMemoryCandidate('ep-1', null), { ok: true, episodeId: 'ep-1', state: 'confirmed', memoryId: '../private' }],
  ['dismissal', () => rejectMemoryCandidate('ep-1'), { ok: true, episodeId: 'other', state: 'rejected' }],
  ['detection', () => detectMemoryCandidates('t'), { report: {} }],
  ['inbox', listMemoryCandidates, { candidates: [null] }],
] as const)('refuses a malformed or mismatched %s response', async (_, action, reply) => {
  respond(200, reply);
  expect((await action()).ok).toBe(false);
});
