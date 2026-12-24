/**
 * PLAT-F33 — react to a story, reply (it reaches the author's chat), save your
 * own story to a highlight.
 *
 * WHAT WAS WRONG.
 *   - `saveToHighlight(storyId, highlightId)` sent a highlightId the route
 *     ignores (`POST /stories/:id/save-to-highlight` CREATES a Highlight from
 *     the story) and answered `{ok}` only, so the 409 that explains WHY a
 *     close-friends story cannot become a Highlight was thrown away.
 *   - `POST /stories/:id/reply` writes `story_replies`, which nothing reads:
 *     the author never saw a reply. The flow says a reply goes to the DM.
 *
 * WHAT IS PINNED.
 *   - saveToHighlight answers the new highlight id, or the server's sentence.
 *   - sendStoryReply runs the story gate first (the route re-checks that the
 *     story is still active and visible to the replier), then delivers the text
 *     into the direct thread through the ordinary send path. The server is asked
 *     first whether the thread is E2EE, and the reply then goes out ENCRYPTED;
 *     without an answer nothing goes out. (It used to try plaintext first, which
 *     left a dead copy in the chat.)
 *   - a reply that is stored for later is not reported as one to send again.
 *   - a failure at any step is reported, never a "Sent".
 *
 * Run with: pnpm test:component
 */

const mockOpen = jest.fn();
const mockSend = jest.fn();

import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession, observedOwnerAccessToken } from './observedOwnerSessionFixture.ts';
jest.mock('../../lib/supabase.ts', () => require('./observedAuthStub.ts'));
jest.mock('../apiToken.ts', () => ({
  ...jest.requireActual('../apiToken.ts'), freshToken: async () => mockToken,
}));
let mockToken = '';
const VIEWER = 'fixture-viewer';
function signIn(id: string, session: string) {
  mockToken = observedOwnerAccessToken(id, session);
  setDiscoveryViewerFromSession(id);
  seedObservedOwnerSession(id, session);
}
const originalOrigin = process.env.EXPO_PUBLIC_API_BASE_URL;
const originalFetch = global.fetch;
beforeEach(() => signIn(VIEWER, 'fixture-session'));
afterEach(() => { disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); });
afterAll(() => {
  global.fetch = originalFetch;
  if (originalOrigin === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = originalOrigin;
});
jest.mock('../messaging.ts', () => ({
  ...jest.requireActual('../messaging.ts'),
  openDirectThread: (...a: unknown[]) => mockOpen(...a),
  sendMessage: (...a: unknown[]) => mockSend(...a),
}));

import { saveToHighlight, reactToStory, getViewers } from '../stories.ts';
import { sendStoryReply } from '../storyReply.ts';

const STORY = '77777777-7777-4777-8777-777777777777';
const OWNER = '88888888-8888-4888-8888-888888888888';

interface Call { url: string; method: string; body: unknown }
let calls: Call[] = [];
let responses: Array<{ status: number; json: unknown } | 'throw'> = [];

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  (globalThis as { fetch: unknown }).fetch = jest.fn((url: string, opts: RequestInit = {}) => {
    calls.push({ url: String(url), method: String(opts.method ?? 'GET'), body: opts.body ? JSON.parse(String(opts.body)) : null });
    const next = responses.shift();
    if (next === 'throw' || next === undefined) return Promise.reject(new TypeError('Network request failed'));
    return Promise.resolve({ ok: next.status < 300, status: next.status, json: async () => next.json } as Response);
  });
});
beforeEach(() => { calls = []; responses = []; mockOpen.mockReset(); mockSend.mockReset(); });

describe('saveToHighlight', () => {
  it('answers the Highlight the server created', async () => {
    responses.push({ status: 201, json: { highlightId: 'h1', linked: true } });
    const r = await saveToHighlight(STORY);
    expect(calls[0]).toMatchObject({ url: `https://api.test/api/stories/${STORY}/save-to-highlight`, method: 'POST' });
    expect(r).toEqual({ ok: true, highlightId: 'h1' });
  });

  it('keeps the server sentence on a 409', async () => {
    responses.push({ status: 409, json: { error: 'conflict', message: 'Close-friends stories cannot become a public Highlight.' } });
    const r = await saveToHighlight(STORY);
    expect(r).toEqual({ ok: false, message: 'Close-friends stories cannot become a public Highlight.' });
  });

  it('a 200 without a highlight id is not a save', async () => {
    responses.push({ status: 200, json: {} });
    const r = await saveToHighlight(STORY);
    expect(r.ok).toBe(false);
  });
});

describe('reactToStory', () => {
  it('POSTs the emoji', async () => {
    responses.push({ status: 200, json: { ok: true } });
    const r = await reactToStory(STORY, '🔥');
    expect(calls[0]).toEqual({ url: `https://api.test/api/stories/${STORY}/react`, method: 'POST', body: { emoji: '🔥' } });
    expect(r.ok).toBe(true);
  });
});

/** What the story route is given in place of the reply (CB88); today's server answers with what it stored. */
const GATE = 'Private reply';

/** GET /threads/:id/capabilities, which says whether the chat is encrypted. */
const chat = (isE2ee: boolean | null) => ({ status: 200, json: { capabilities: {}, conversation: { isE2ee } } });

describe('sendStoryReply', () => {
  it('gates on the story, then delivers into the direct thread', async () => {
    responses.push({ status: 201, json: { id: 'rep1', story_id: STORY, user_id: VIEWER, message: GATE } });
    mockOpen.mockResolvedValue({ ok: true, data: { threadId: 't1', created: false } });
    responses.push(chat(false));
    mockSend.mockResolvedValue({ ok: true, data: { id: 'm1' } });
    const r = await sendStoryReply({ storyId: STORY, ownerId: OWNER, text: 'Looks amazing' });
    expect(calls[0]).toEqual({ url: `https://api.test/api/stories/${STORY}/reply`, method: 'POST', body: { message: GATE } });
    expect(mockOpen).toHaveBeenCalledWith(OWNER, expect.objectContaining({ ownerId: VIEWER })); // its own login, which a mute does not end
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSend.mock.calls[0][0]).toBe('t1');
    expect(String(mockSend.mock.calls[0][1])).toContain('Looks amazing');
    expect(mockSend.mock.calls[0][2]?.isE2ee).toBeUndefined();
    expect(r).toEqual({ ok: true, threadId: 't1' });
  });

  it.each([['encrypted', chat(true)], ['unknown', 'throw' as const], ['plain', chat(false)]])(
    'CB88: no request but the message itself carries the words, chat %s', async (_name, answer) => {
      responses.push({ status: 201, json: { id: 'rep1', story_id: STORY, user_id: VIEWER, message: GATE } }, answer);
      mockOpen.mockResolvedValue({ ok: true, data: { threadId: 't1', created: false } });
      mockSend.mockResolvedValue({ ok: true, data: { id: 'm1' } });
      await sendStoryReply({ storyId: STORY, ownerId: OWNER, text: 'Meet me at the old pier' });
      expect(calls[0]!.url).toBe(`https://api.test/api/stories/${STORY}/reply`); // still the first request
      expect((calls[0]!.body as { message: string }).message.trim().length).toBeGreaterThan(0); // today's server refuses an empty one
      expect(JSON.stringify(calls)).not.toContain('old pier');
      expect(mockSend.mock.calls.every(([, , options]) => _name === 'plain' || options.isE2ee === true)).toBe(true);
      expect(mockSend).toHaveBeenCalledTimes(_name === 'unknown' ? 0 : 1);
    });

  it("CB91: the server's reason for a refusal is shown, and nobody is asked to try again", async () => {
    responses.push({ status: 201, json: { id: 'rep1', story_id: STORY, user_id: VIEWER, message: GATE } }, chat(false));
    mockOpen.mockResolvedValue({ ok: true, data: { threadId: 't1', created: false } });
    mockSend.mockResolvedValue({ ok: false, data: null, errorKind: 'forbidden', retryable: false, message: 'This conversation is archived. New messages cannot be sent into it.' });
    const r = await sendStoryReply({ storyId: STORY, ownerId: OWNER, text: 'hi' });
    expect(r).toEqual({ ok: false, message: expect.stringMatching(/^This conversation is archived\. New messages cannot be sent into it\./) });
    expect(!r.ok && r.message).not.toMatch(/try again/i);
  });

  it('CB90: a mute elsewhere does not drop the reply; only another account hears nothing', async () => {
    responses.push({ status: 201, json: { id: 'rep1', story_id: STORY, user_id: VIEWER, message: GATE } }, chat(false));
    mockOpen.mockImplementationOnce(async () => { invalidateDiscoveryCaches(); return { ok: true, data: { threadId: 't1' } }; });
    mockSend.mockResolvedValue({ ok: true, data: { id: 'm1' } });
    expect(await sendStoryReply({ storyId: STORY, ownerId: OWNER, text: 'hi' })).toEqual({ ok: true, threadId: 't1' });
    responses.push({ status: 201, json: { id: 'rep1', story_id: STORY, user_id: VIEWER, message: GATE } });
    mockOpen.mockImplementationOnce(async () => { signIn('other', 'other-session'); return { ok: true, data: { threadId: 't1' } }; });
    expect(await sendStoryReply({ storyId: STORY, ownerId: OWNER, text: 'hi' })).toMatchObject({ ok: false, ended: true });
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it('a story the replier may no longer see stops before any message is sent', async () => {
    responses.push({ status: 404, json: { error: 'not_found', message: 'Story not found' } });
    const r = await sendStoryReply({ storyId: STORY, ownerId: OWNER, text: 'hi' });
    expect(r.ok).toBe(false);
    expect(mockOpen).not.toHaveBeenCalled();
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('to an E2EE thread the reply goes out encrypted, and never as plain text first', async () => {
    responses.push({ status: 201, json: { id: 'rep1', story_id: STORY, user_id: VIEWER, message: GATE } }, chat(true));
    mockOpen.mockResolvedValue({ ok: true, data: { threadId: 't1', created: false } });
    mockSend.mockResolvedValueOnce({ ok: true, data: { id: 'm1' } });
    const r = await sendStoryReply({ storyId: STORY, ownerId: OWNER, text: 'hi' });
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSend.mock.calls[0][2]).toEqual({ isE2ee: true, clientId: expect.any(String) });
    expect(r).toEqual({ ok: true, threadId: 't1' });
  });

  it.each([['no answer', 'throw' as const], ['an answer without it', chat(null)]])(
    'nothing is sent while it is unknown whether the thread is E2EE: %s', async (_name, answer) => {
      responses.push({ status: 201, json: { id: 'rep1', story_id: STORY, user_id: VIEWER, message: GATE } }, answer);
      mockOpen.mockResolvedValue({ ok: true, data: { threadId: 't1', created: false } });
      expect(await sendStoryReply({ storyId: STORY, ownerId: OWNER, text: 'hi' })).toMatchObject({ ok: false, message: expect.stringContaining('nothing was sent') });
      expect(mockSend).not.toHaveBeenCalled();
    });

  it('a reply that is stored for later is "not sent yet", never "try again"', async () => {
    responses.push({ status: 201, json: { id: 'rep1', story_id: STORY, user_id: VIEWER, message: GATE } }, chat(false));
    mockOpen.mockResolvedValue({ ok: true, data: { threadId: 't1', created: false } });
    mockSend.mockResolvedValueOnce({ ok: false, data: null, errorKind: 'network_unreachable', retryable: true });
    expect(await sendStoryReply({ storyId: STORY, ownerId: OWNER, text: 'hi' })).toMatchObject({ ok: true, threadId: 't1', waiting: { title: 'Not sent yet' } });
  });

  it('an encryption that cannot happen is reported, never downgraded', async () => {
    responses.push({ status: 201, json: { id: 'rep1', story_id: STORY, user_id: VIEWER, message: GATE } }, chat(true));
    mockOpen.mockResolvedValue({ ok: true, data: { threadId: 't1', created: false } });
    mockSend.mockRejectedValueOnce(new Error('no device keys'));
    const r = await sendStoryReply({ storyId: STORY, ownerId: OWNER, text: 'hi' });
    expect(r.ok).toBe(false);
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it('a chat that cannot be opened is reported, not "sent"', async () => {
    responses.push({ status: 201, json: { id: 'rep1', story_id: STORY, user_id: VIEWER, message: GATE } });
    mockOpen.mockResolvedValue({ ok: false, data: null, errorKind: 'forbidden', refused: true, message: 'Cannot message this user' });
    const r = await sendStoryReply({ storyId: STORY, ownerId: OWNER, text: 'hi' });
    // The app's own words, the same for every "no": they do not say that somebody was blocked.
    expect(r).toEqual({ ok: false, message: "You can't start a new chat with this person, so nothing was sent. If you already have a chat with them, use that one." });
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('an author who takes a message request first: the way is named, not the API path', async () => {
    responses.push({ status: 201, json: { id: 'rep1', story_id: STORY, user_id: VIEWER, message: GATE } });
    mockOpen.mockResolvedValue({ ok: false, data: null, errorKind: 'forbidden', refused: true, reason: 'message_request_required', message: 'This user requires a message request first. Use POST /api/users/:userId/message-request.' });
    const r = await sendStoryReply({ storyId: STORY, ownerId: OWNER, text: 'hi' });
    expect(r).toEqual({ ok: false, message: 'This person takes a message request before a new chat, so nothing was sent. You can send one from their profile. If you already have a chat with them, use that one.' });
  });

  it.each([['the connection failed', { errorKind: 'network_unreachable' }], ['the database failed', { errorKind: 'db_error', message: 'relation "x" does not exist' }]])(
    'CONTROL: another try is offered when %s', async (_name, failure) => {
      responses.push({ status: 201, json: { id: 'rep1', story_id: STORY, user_id: VIEWER, message: GATE } });
      mockOpen.mockResolvedValue({ ok: false, data: null, ...failure });
      expect(await sendStoryReply({ storyId: STORY, ownerId: OWNER, text: 'hi' })).toEqual({ ok: false, message: 'Could not open a chat with this person. Please try again.' });
    });

  it('an empty reply is refused locally', async () => {
    const r = await sendStoryReply({ storyId: STORY, ownerId: OWNER, text: '   ' });
    expect(r.ok).toBe(false);
    expect(calls).toHaveLength(0);
  });
});

describe('Story owner continuity', () => {
  const send = () => sendStoryReply({ storyId: STORY, ownerId: OWNER, text: 'Private reply' });
  const accepted = { id: 'rep1', story_id: STORY, user_id: VIEWER, message: 'Private reply' };
  it.each([{story_id:'other'}, {user_id:'other'}, {id:''}, {message:'unrelated'}])(
    'stops before chat for a mismatched story reply receipt %j', async patch => {
      responses.push({ status:201, json:{...accepted,...patch} });
      mockOpen.mockResolvedValue({ok:true,data:{threadId:'t1'}});
      mockSend.mockResolvedValue({ok:true,data:{id:'m1'}});
      expect((await send()).ok).toBe(false);
      expect(mockOpen).not.toHaveBeenCalled();
      expect(mockSend).not.toHaveBeenCalled();
    });

  it('abandons chat delivery when the same viewer signs in again while the thread opens', async () => {
    responses.push({status:201,json:accepted});
    mockOpen.mockImplementation(async () => {
      signIn(VIEWER, 'replacement-session');
      return {ok:true,data:{threadId:'t1'}};
    });
    mockSend.mockResolvedValue({ok:true, data:{id:'m1'}});
    expect((await send()).ok).toBe(false);
    expect(mockOpen).toHaveBeenCalledTimes(1);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('does not retry with another account after a thread refuses plaintext', async () => {
    responses.push({status:201,json:accepted}, chat(false));
    mockOpen.mockResolvedValue({ok:true,data:{threadId:'t1'}});
    mockSend.mockImplementationOnce(async () => {
      signIn('other','other-session');
      return {ok:false,errorKind:'invalid_payload'};
    }).mockResolvedValueOnce({ok:true,data:{id:'m1'}});
    expect((await send()).ok).toBe(false);
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it('does not accept an unrelated successful response as a reaction', async () => {
    responses.push({status:200,json:{ok:false}});
    expect((await reactToStory(STORY,'🔥')).ok).toBe(false);
  });

  it('withholds names on a hidden list and rejects malformed visible lists', async () => {
    responses.push({status:200,json:{hidden:true,viewers:[{userId:'other',name:'Private'}]}},
      {status:200,json:{hidden:false,viewers:[{name:'Missing identity'}]}});
    expect(await getViewers(STORY)).toEqual({ok:true,hidden:true,viewers:[],total:0});
    expect((await getViewers(STORY)).ok).toBe(false);
  });

  it('does not send any interactions after logout', async () => {
    disposeObservedOwnerSession();
    setDiscoveryViewerFromSession(null);
    await Promise.all([getViewers(STORY), reactToStory(STORY,'🔥'), saveToHighlight(STORY), send()]);
    expect(calls).toHaveLength(0);
  });

  it('reuses the highlight operation for a lost answer, distinguishes a different story and keeps the link result', async () => {
    responses.push('throw', {status:201, json:{highlightId:'h1', linked:false}}, {status:200, json:{highlightId:'h2'}});
    expect((await saveToHighlight(STORY)).ok).toBe(false);
    expect(await saveToHighlight(STORY)).toMatchObject({ ok:true, highlightId:'h1', linked:false });
    await saveToHighlight('other-story');
    const keys = jest.mocked(global.fetch).mock.calls.slice(-3).map(([,opts]) =>
      (opts!.headers as Record<string,string>)['Idempotency-Key']);
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });
});
