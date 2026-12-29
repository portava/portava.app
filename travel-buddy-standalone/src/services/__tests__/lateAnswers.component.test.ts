/** What the app sends and understands when an answer was lost or came too late: memories and answers about a report. */
import { createPassportMemory } from '../passportStamps.ts';
import { confirmClaim } from '../intelCapture.ts';

// NOTE: intentional stub — the real module builds a Supabase client from env; only the configured flag is read here.
jest.mock('../../lib/supabase.ts', () => ({ isSupabaseConfigured: true, supabase: null }));
// NOTE: intentional stub — token refresh reaches Supabase auth.
jest.mock('../apiToken.ts', () => ({ freshToken: jest.fn(async () => 'tok'), forceFreshToken: jest.fn(async () => 'tok') }));

function respond(status: number, body: unknown): jest.Mock {
  const send = jest.fn(async () => ({ ok: status < 300, status, json: async () => body }));
  (global as any).fetch = send;
  return send;
}
beforeAll(() => { process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test'; });

it('a memory is sent with the key of its form, and the key is not part of the memory', async () => {
  const send = respond(201, { memory: { id: 'm1', status: 'active' } });
  expect(await createPassportMemory({ title: 'Sunrise', requestKey: 'form-1' })).toMatchObject({ ok: true, data: { id: 'm1' } });
  const [, init] = send.mock.calls[0] as unknown as [string, any];
  expect(init.headers['Idempotency-Key']).toBe('form-1');
  expect(JSON.parse(init.body)).toEqual({ title: 'Sunrise' });
});

it('the answer that stands is handed on', async () => {
  respond(409, { error: 'conflict', message: 'You already answered this, and your first answer stands.', reason: 'other_answer_stands', stance: 'agree' });
  expect(await confirmClaim('c1', 'unsure')).toMatchObject({ ok: false, code: 'conflict', stance: 'agree', reason: 'other_answer_stands' });
});
