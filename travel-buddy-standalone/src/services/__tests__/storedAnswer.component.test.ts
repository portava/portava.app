/** An appeal and a review count as sent only when the server names what it stored, as a report does. */
import { submitAppeal } from '../appeals.ts';
import { createEventReview, createReview, updateReview } from '../reviews.ts';
import { errorCopy, UNCONFIRMED_CHANGE } from '../../lib/errorCopy.ts';

// NOTE: exhaustive. A real Supabase client starts native auth and storage at import.
jest.mock('../../lib/supabase.ts', () => ({ isSupabaseConfigured: true, supabase: {} }));
jest.mock('../apiToken.ts', () => ({ ...jest.requireActual('../apiToken.ts'), freshToken: async () => 'synthetic' }));

const original = globalThis.fetch, server = jest.fn();
beforeEach(() => { globalThis.fetch = server; });
afterEach(() => { globalThis.fetch = original; });
const answer = (status: number, json: () => Promise<unknown>) => server.mockResolvedValueOnce({ ok: status < 300, status, json });

describe.each([
  ['an appeal', () => submitAppeal({ targetType: 'post', targetId: 't', reason: 'It was not me.' })],
  ['a review', () => createReview({ entityType: 'trip', entityId: 't', rating: 5 })],
  ['an edited review', () => updateReview('r', { rating: 4 })],
  ['a review of an event', () => createEventReview({ eventId: 'e', rating: 5 })],
])('%s', (_what, send) => {
  it('was sent when the answer names it', async () => {
    answer(201, async () => ({ id: 'stored', rating: 5 }));
    expect(await send()).toEqual({ id: 'stored', rating: 5 });
  });

  it.each([
    ['is empty', async () => ({})],
    ['is nothing', async () => null],
    ['names it with nothing', async () => ({ id: '' })],
    ['is no JSON, such as the page of a hotel network', async () => { throw new SyntaxError('Unexpected token <'); }],
  ])('is not confirmed when a good answer %s', async (_answer, json) => {
    answer(200, json);
    const error = await send().then(() => null, (e: Error) => e);
    expect(errorCopy(error, 'Not sent.')).toBe(UNCONFIRMED_CHANGE);
  });

  it('was not sent when the server refuses it, and the reason is passed on', async () => {
    answer(400, async () => ({ error: 'invalid_payload', message: 'That photo or video is someone else\'s upload.' }));
    await expect(send()).rejects.toMatchObject({ code: 'invalid_payload', message: 'That photo or video is someone else\'s upload.' });
  });
});
