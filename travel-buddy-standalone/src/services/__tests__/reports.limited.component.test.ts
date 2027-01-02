import { reportContent } from '../reports.ts';
import { fetchOwnedApi } from '../ownedApiRequest.ts';

// NOTE: the server's answer is supplied; no report is sent.
jest.mock('../ownedApiRequest.ts', () => ({ fetchOwnedApi: jest.fn() }));
// NOTE: no sign-in is needed when the caller supplies its session.
jest.mock('../../lib/supabase.ts', () => ({ isSupabaseConfigured: true, supabase: {} }));

const base = process.env.EXPO_PUBLIC_API_BASE_URL;
beforeEach(() => { process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test'; });
afterEach(() => { if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = base; });

it.each([[429, true], [403, false]])('tells a reached limit (%s) from another refusal', async (status, limited) => {
  jest.mocked(fetchOwnedApi).mockResolvedValue({ ok: false, status, json: async () => ({ message: 'refused' }) });
  const result = await reportContent({ target_type: 'user', target_id: 'synthetic', reason_code: 'other' }, {} as never);
  expect(result).toMatchObject({ ok: false, limited, error: 'refused' });
});
