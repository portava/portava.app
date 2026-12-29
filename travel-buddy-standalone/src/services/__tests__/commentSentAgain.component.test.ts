// A comment whose answer was lost and that is sent again has to be recognisable as the same one: the server stores it once
// per Idempotency-Key.
// NOTE: the transport only; the calls and their keys are the real ones.
jest.mock('../ownedApiRequest.ts', () => ({ ...jest.requireActual('../ownedApiRequest.ts'), fetchOwnedApi: jest.fn() }));
jest.mock('../../lib/supabase.ts', () => ({ isSupabaseConfigured: true, supabase: null }));
import { fetchOwnedApi } from '../ownedApiRequest.ts';
import { addComment, addReply } from '../postEngagement.ts';

const server = fetchOwnedApi as jest.Mock;
const answer = (status: number, body: object) => ({ ok: status < 300, status, json: async () => body });
const keys = () => server.mock.calls.map(([, options]) => options.headers?.['Idempotency-Key']);
const stored = answer(201, { ok: true, comment: { id: 'c' }, reply: { id: 'r' }, commentCount: 1 });
beforeEach(() => { server.mockReset(); process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test'; });

describe.each([
  ['comment', (post: string, text: string) => addComment(post, text)],
  ['reply', (post: string, text: string) => addReply(post, 'parent', text)],
] as const)('a %s that is sent again', (kind, send) => {
  it('keeps its key until it is stored, and the same words later are a new one', async () => {
    const post = `post-${kind}`;
    server.mockRejectedValueOnce(new Error('Request timed out. Try again.')).mockResolvedValueOnce(answer(500, {})).mockResolvedValue(stored);
    expect(await send(post, 'Nice')).toBeNull();
    expect(await send(post, ' Nice ')).toBeNull();
    expect(await send(post, 'Nice')).not.toBeNull();
    expect(await send(post, 'Nice')).not.toBeNull();
    const [first, second, third, fourth] = keys();
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect([second, third]).toEqual([first, first]);
    expect(fourth).not.toBe(first);
  });
  it('other words, another post and another place in the talk have keys of their own', async () => {
    server.mockRejectedValue(new Error('Request timed out. Try again.'));
    for (const [post, text] of [['a', 'Nice'], ['a', 'Nicer'], ['b', 'Nice']]) await send(`${post}-${kind}`, text);
    await addReply(`a-${kind}`, 'other parent', 'Nice');
    expect(new Set(keys()).size).toBe(4);
  });
  it('the same words much later are meant as new ones', async () => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    try {
      server.mockRejectedValue(new Error('Request timed out. Try again.'));
      await send(`later-${kind}`, 'Thanks!');
      clock.mockReturnValue(1_000_000 + 9 * 60_000);
      await send(`later-${kind}`, 'Thanks!');
      clock.mockReturnValue(1_000_000 + 11 * 60_000);
      await send(`later-${kind}`, 'Thanks!');
    } finally { clock.mockRestore(); }
    const [first, soon, later] = keys();
    expect(soon).toBe(first);
    expect(later).not.toBe(first);
  });
  it('one that was deleted meanwhile can be written again', async () => {
    server.mockResolvedValueOnce(answer(404, { error: 'not_found' })).mockResolvedValue(stored);
    expect(await send(`gone-${kind}`, 'Nice')).toBeNull();
    expect(await send(`gone-${kind}`, 'Nice')).not.toBeNull();
    expect(new Set(keys()).size).toBe(2);
  });
});
