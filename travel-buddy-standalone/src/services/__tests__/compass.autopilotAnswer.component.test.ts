/** How the answer to a suggestion about a plan is read: somebody else was first, or it is being carried out just now. */
process.env.EXPO_PUBLIC_SUPABASE_URL ??= 'https://test.supabase.co';
process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ??= 'test-anon-key';
process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test';

const realFetch = globalThis.fetch;
afterAll(() => { globalThis.fetch = realFetch; });

it.each([
  [409, { error: 'already_resolved', status: 'pending' }, 'under_way'],
  [409, { error: 'already_resolved', status: 'confirmed' }, 'http_409'],
  [409, 'no JSON', 'http_409'],
  [503, { error: 'service_unavailable', status: 'pending' }, 'http_503'],
])('%s %j is %s', async (status, body, error) => {
  const { resolveAutopilotProposal, _setTestAuthToken } = require('../compass.ts') as typeof import('../compass.ts');
  _setTestAuthToken('test-token');
  globalThis.fetch = (async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })) as typeof fetch;
  expect(await resolveAutopilotProposal('p1', 'decline')).toEqual({ ok: false, error });
});
