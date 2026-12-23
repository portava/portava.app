/**
 * a place, a Memory Note, a GIF or a voice message whose answer
 * was lost, or came after something else had ended the screen's snapshot of the
 * person, was told as "could not send". It may be in the chat, and the person
 * sends it a second time.
 *
 * The real sheets and the real requests; the network, the login and the
 * microphone are synthetic.
 */
import '../../../services/__tests__/configuredSupabaseEnvFixture.ts';
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

// NOTE: intentional stub — TESTING.md Rule 6. Only the `Modal` key is replaced.
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  return new Proxy(actual, {
    get(target, prop, receiver) {
      if (prop === 'Modal') return ({ children, visible }: any) => (visible ? require('react').createElement(target.View, null, children) : null);
      return Reflect.get(target, prop, receiver);
    },
  });
});
// NOTE: intentional SDK transport stub: it records the listeners that observedOwnerSessionFixture signs in with.
jest.mock('@supabase/supabase-js', () => {
  const listeners = new Set();
  return { ...jest.requireActual('@supabase/supabase-js'), createClient: () => ({ auth: {
    listeners, getSession: jest.fn(), refreshSession: jest.fn(),
    onAuthStateChange: (listener: unknown) => { listeners.add(listener); return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } }; },
  } }) };
});
let mockToken: string | null = null;
jest.mock('../../../services/apiToken.ts', () => ({ ...jest.requireActual('../../../services/apiToken.ts'), freshToken: async () => mockToken }));
const mockGif = { id: 'abc', url: 'https://media.giphy.com/media/abc/200w.gif', stillUrl: 'https://media.giphy.com/media/abc/200w_s.gif', title: 'Happy GIF', width: 200, height: 100 };
jest.mock('../gifs/giphyApi.ts', () => ({ ...jest.requireActual('../gifs/giphyApi.ts'), gifProviderKey: () => 'synthetic', searchGifs: async () => ({ ok: true, data: { items: [mockGif], nextOffset: null } }) }));

import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, observedOwnerAccessToken, seedObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';
import { GifPickerSheet } from '../gifs/GifPickerSheet.tsx';
import { sendTypedFromChat } from '../kinds/sendTypedFromChat.ts';
import { fetchDrawer, sendTypedMessage } from '../kinds/kindsApi.ts';
import { tellOtherShares } from '../kinds/otherShares.ts';
import { VoiceRecorderSheet } from '../voice/VoiceRecorderSheet.tsx';

const LOOK = 'We could not confirm it. Look in the chat before sending again.';
const savedFetch = global.fetch;
const savedBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const request = jest.fn();
let alert: jest.SpyInstance;
let person = 0;
const answer = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body }) as Response;
function held() {
  let give!: (value: Response) => void; let lose!: (why: Error) => void;
  const promise = new Promise<Response>((resolve, reject) => { give = resolve; lose = reject; });
  request.mockReturnValueOnce(promise);
  return { give, lose };
}
const signIn = (id: string) => { mockToken = observedOwnerAccessToken(id, 'session'); seedObservedOwnerSession(id, 'session'); setDiscoveryViewerFromSession(id); };
const press = (label: string) => act(async () => { fireEvent.press(screen.getByLabelText(label)); });

beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  global.fetch = request as never;
  signIn(`me-${(person += 1)}`); // the tries of one person are remembered from one sheet to the next
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => { request.mockReset(); alert.mockRestore(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); });
afterAll(() => { global.fetch = savedFetch; if (savedBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = savedBase; });

describe('a place or a Memory Note', () => {
  const send = () => sendTypedFromChat('t', 'MEMORY_NOTE', { text: 'x' }, false);
  const UNCONFIRMED = { state: 'unconfirmed', title: 'Not confirmed', message: LOOK };

  it('a mute that completes before the answer does not hide that it was sent', async () => {
    const it = held();
    const sent = send();
    await waitFor(() => expect(request).toHaveBeenCalled());
    invalidateDiscoveryCaches();
    it.give(answer(201, { id: 'm' }));
    expect(await sent).toEqual({ state: 'sent' });
  });

  it('an answer lost after such a change is not confirmed either', async () => {
    const it = held();
    const sent = send();
    await waitFor(() => expect(request).toHaveBeenCalled());
    invalidateDiscoveryCaches();
    it.lose(new Error('Network request failed'));
    expect(await sent).toEqual(UNCONFIRMED);
  });

  it.each([[500, {}], [502, { error: 'bad_gateway' }], [504, null], [408, {}]])('%s says nothing about it: not confirmed', async (status, body) => {
    request.mockResolvedValue(answer(status, body));
    expect(await send()).toEqual(UNCONFIRMED);
  });

  it('CONTROL: a decided no, and a request that never left the phone, were not sent', async () => {
    request.mockResolvedValueOnce(answer(403, { error: 'forbidden', message: 'You cannot write here.' }));
    expect(await send()).toEqual({ state: 'failed', title: 'Could not send', message: 'You cannot write here.' });
    request.mockResolvedValueOnce(answer(503, { error: 'degraded_unavailable', message: 'We could not check this chat right now.' }));
    expect(await send()).toMatchObject({ state: 'failed', message: 'We could not check this chat right now.' });
    mockToken = null; request.mockClear();
    expect(await send()).toMatchObject({ state: 'failed' });
    expect(request).not.toHaveBeenCalled();
  });

  it('CONTROL: a read has nothing to confirm', async () => {
    request.mockResolvedValue(answer(500, {}));
    expect(await fetchDrawer('t')).not.toHaveProperty('unconfirmed');
  });
});

describe('the same words again after a lost answer', () => {
  const bodies = () => request.mock.calls.map(([, init]) => JSON.parse(init.body));
  const ids = () => bodies().map((body) => body.clientId);
  const lose = () => request.mockRejectedValueOnce(new Error('Network request failed'));
  const place = (label = 'An Thuong', thread = 't') => sendTypedFromChat(thread, 'LOCATION', { label, precision: 'area' }, false);
  const share = (minutes: number) => sendTypedFromChat('t', 'LOCATION', { label: 'x', precision: 'area', expiresAt: new Date(Date.now() + minutes * 60_000).toISOString() }, false);
  const note = (text: string, n: number) => sendTypedFromChat('t', 'MEMORY_NOTE', { memoryNoteId: `note-${n}`, authorId: 'me', text, mediaAssetIds: [] }, false);
  const status = (kind: string) => sendTypedMessage('t', 'SAFETY', { kind });
  beforeEach(() => { request.mockResolvedValue(answer(201, { id: 'm' })); });

  it('keep their id until the server confirms them; after that they are a new message', async () => {
    lose();
    expect(await place()).toMatchObject({ state: 'unconfirmed' });
    expect(await place()).toEqual({ state: 'sent' });
    expect(await place()).toEqual({ state: 'sent' });
    const [first, second, third] = ids();
    expect(first).toMatch(/^[A-Za-z0-9._:-]{8,64}$/);
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it('changed words, another chat and another person get another id', async () => {
    lose(); lose(); lose(); lose();
    await place(); await place('My Khe'); await place('My Khe', 't2');
    signIn('other');
    await place('My Khe', 't2');
    expect(new Set(ids()).size).toBe(4);
  });

  it('a Memory Note and a timed location: what the sheet makes new at every press changes nothing', async () => {
    const now = jest.spyOn(Date, 'now');
    const start = Date.now();
    now.mockReturnValue(start);
    lose(); lose();
    await note('Rain', 1); await share(60);
    now.mockReturnValue(start + 40_000);
    await note('Rain', 2); await share(60); await share(15);
    now.mockRestore();
    const [note1, share1, note2, share2, shorter] = bodies();
    expect(note2).toEqual(note1); // the server compares the whole note
    expect(share2.clientId).toBe(share1.clientId);
    expect(Date.parse(share2.payload.expiresAt) - Date.parse(share1.payload.expiresAt)).toBe(40_000);
    expect(shorter.clientId).not.toBe(share1.clientId);
  });

  it('a timed location counts as the same try for 2 minutes only, a place for longer', async () => {
    const start = Date.now(), now = jest.spyOn(Date, 'now');
    for (const send of [() => share(15), () => place()]) {
      for (const minutes of [0, 1.9, 2, 14, 20]) {
        now.mockReturnValue(start + minutes * 60_000);
        lose(); await send();
      }
    }
    now.mockRestore();
    const [a, b, c, d, e, ...pins] = ids();
    expect(b).toBe(a);
    expect(new Set([a, c, d, e]).size).toBe(4);
    expect(new Set(pins).size).toBe(1);
  });

  describe('a timed location whose first message has ended, or ends too early', () => {
    const over = () => request.mockResolvedValueOnce(answer(409, { error: 'conflict', reason: 'share_over', message: 'The earlier share has ended.' }));

    it('goes out once more by itself, as a new message with the end asked for', async () => {
      lose(); await share(60);
      over();
      expect(await share(60)).toEqual({ state: 'sent' });
      const [first, repeated, again] = bodies();
      expect(repeated.clientId).toBe(first.clientId);
      expect(again.clientId).not.toBe(first.clientId);
      expect(again.payload).toEqual(repeated.payload);
      expect(request).toHaveBeenCalledTimes(3);
    });

    it.each([
      ['refused again', () => over()],
      ['refused for another reason', () => { request.mockResolvedValueOnce(answer(403, { error: 'forbidden', message: 'No.' })); }],
      ['lost', () => lose()],
    ])('%s: once only, and the person is told to look', async (_what, second) => {
      over(); second();
      expect(await share(60)).toEqual({ state: 'unconfirmed', title: 'Not confirmed', message: LOOK });
      expect(request).toHaveBeenCalledTimes(2);
    });

    it('somebody else who signed in meanwhile sends nothing', async () => {
      const it = held();
      const sent = share(60);
      await waitFor(() => expect(request).toHaveBeenCalled());
      signIn('other');
      it.give(answer(409, { error: 'conflict', reason: 'share_over' }));
      expect(await sent).toEqual({ state: 'ended' });
      expect(request).toHaveBeenCalledTimes(1);
    });
  });

  describe('other timed locations of the person that still run in the chat', () => {
    const ends = new Date(Date.now() + 40 * 60_000).toISOString();
    const until = new Date(ends).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const first = { id: 'm1', label: 'An Thuong', expiresAt: ends };
    const changed = jest.fn();
    const pressEnd = () => act(async () => { alert.mock.calls[0][2][1].onPress(); });
    beforeEach(() => changed.mockReset());

    it('are named by the answer, and the person can end them', async () => {
      request.mockResolvedValueOnce(answer(201, { id: 'm2', otherShares: [first] }));
      const sent = await share(60);
      expect(sent).toEqual({ state: 'sent', otherShares: [first] });
      tellOtherShares([first], changed);
      expect(alert.mock.calls[0].slice(0, 2)).toEqual(['An earlier share still runs',
        `Your new share is in the chat. An earlier timed location of yours, "An Thuong", is there too and runs until ${until}. Ending it deletes the message for everyone.`]);
      expect(alert.mock.calls[0][2].map((b: { text: string }) => b.text)).toEqual(['Keep it', 'End it']);
      request.mockClear();
      expect(request).not.toHaveBeenCalled(); // nothing ends unasked
      await pressEnd();
      expect(request.mock.calls.map(([url, init]) => [url, init.method])).toEqual([['https://api.test/api/messages/m1', 'DELETE']]);
      expect([changed.mock.calls.length, alert.mock.calls.length]).toEqual([1, 1]);
    });

    it('one that could not be ended is told, with its end', async () => {
      tellOtherShares([first, { ...first, id: 'm0' }], changed);
      lose();
      await pressEnd();
      expect(alert.mock.calls[1].slice(0, 2)).toEqual(['Not confirmed', `We could not confirm that all of them were ended. They end by ${until} at the latest.`]);
      expect(request).toHaveBeenCalledTimes(2);
      expect(changed).toHaveBeenCalledTimes(1);
    });

    it('somebody else who signed in ends nothing', async () => {
      tellOtherShares([first], changed);
      signIn('other');
      await pressEnd();
      expect(request).not.toHaveBeenCalled();
    });

    it('not read by the server: that is said; none, or a server that does not name them: nothing', () => {
      tellOtherShares(undefined); tellOtherShares([]);
      expect(alert).not.toHaveBeenCalled();
      tellOtherShares(null);
      expect(alert.mock.calls).toEqual([['Shared', 'We could not check whether an earlier timed location of yours still runs in this chat. Look in the chat.']]);
    });
  });

  it('a repetition that is refused stays not confirmed: it says nothing about the first try', async () => {
    lose();
    await place();
    request.mockResolvedValueOnce(answer(409, { error: 'conflict', message: 'Something else was sent.' }));
    expect(await place()).toMatchObject({ state: 'unconfirmed' });
    expect(new Set(ids()).size).toBe(1);
  });

  it('CONTROL: after a decided no the next one is new', async () => {
    request.mockResolvedValueOnce(answer(403, { error: 'forbidden' }));
    await place(); await place();
    expect(new Set(ids()).size).toBe(2);
  });

  it('one that was removed from the chat meanwhile: nothing was sent now, and the next one is new', async () => {
    lose();
    await place();
    request.mockResolvedValueOnce(answer(200, { id: 'm', deleted: true }));
    expect(await place()).toEqual({ state: 'failed', title: 'Could not send', message: 'This was sent here before and then removed from the chat, so nothing was sent now. To send it as a new message, send it again.' });
    expect(await place()).toEqual({ state: 'sent' });
    const [first, second, third] = ids();
    expect([second === first, third === first]).toEqual([true, false]);
  });

  it('a safety status: another one in between, or some minutes, make it a new one', async () => {
    for (let i = 0; i < 5; i += 1) lose();
    await status('need_help'); await status('need_help'); await status('check_in'); await status('need_help');
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 3 * 60_000);
    await status('need_help');
    now.mockRestore();
    const [a, b, c, d, e] = ids();
    expect(b).toBe(a);
    expect(new Set([a, c, d, e]).size).toBe(4);
  });
});

describe('a GIF', () => {
  async function choose() {
    const did = { onSent: jest.fn(), onUnconfirmed: jest.fn(), onClose: jest.fn() };
    const sheet = () => <GifPickerSheet visible threadId="t" encrypted={false} {...did} />;
    const view = await render(sheet());
    await press('Browse popular GIFs');
    await press('Select Happy GIF');
    return { ...did, view, sheet };
  }

  it('a lost answer: not confirmed, the choice stays, and the chat is read again', async () => {
    const { onSent, onUnconfirmed } = await choose();
    request.mockRejectedValue(new Error('Network request failed'));
    await press('Send selected GIF');
    expect(screen.getByText(LOOK)).toBeTruthy();
    expect(screen.queryByText(/could not be sent/)).toBeNull();
    expect(screen.getByText('Selected: Happy GIF')).toBeTruthy();
    expect([onSent.mock.calls.length, onUnconfirmed.mock.calls.length]).toEqual([0, 1]);
  });

  it.each([
    ['sent', (it: ReturnType<typeof held>) => it.give(answer(201, { id: 'm' })), [1, 0, 1], []],
    ['lost', (it: ReturnType<typeof held>) => it.lose(new Error('Network request failed')), [0, 1, 0], [['Not confirmed', LOOK]]],
    ['refused', (it: ReturnType<typeof held>) => it.give(answer(403, { error: 'forbidden' })), [0, 0, 0], [['Not sent', 'The GIF could not be sent. Try again.']]],
  ])('%s after a mute had ended the picker: the person still learns it', async (_what, end, [sent, unconfirmed, closed], told) => {
    const { onSent, onUnconfirmed, onClose, view, sheet } = await choose();
    const it = held();
    await press('Send selected GIF');
    await act(async () => { invalidateDiscoveryCaches(); });
    await view.rerender(sheet());
    await act(async () => { end(it); });
    expect([onSent.mock.calls.length, onUnconfirmed.mock.calls.length, onClose.mock.calls.length]).toEqual([sent, unconfirmed, closed]);
    expect(alert.mock.calls.map((call) => call.slice(0, 2))).toEqual(told);
  });

  it('one that was removed from the chat meanwhile: the sheet says that nothing was sent now', async () => {
    const { onSent } = await choose();
    request.mockRejectedValueOnce(new Error('Network request failed'));
    await press('Send selected GIF');
    request.mockResolvedValueOnce(answer(200, { id: 'm', deleted: true }));
    await press('Send selected GIF');
    expect(screen.getByText(/sent here before and then removed from the chat, so nothing was sent now/)).toBeTruthy();
    expect(onSent).not.toHaveBeenCalled();
  });

  it('somebody else who signed in is told nothing', async () => {
    const { onUnconfirmed } = await choose();
    const it = held();
    await press('Send selected GIF');
    await act(async () => { signIn('other'); });
    await act(async () => { it.lose(new Error('Network request failed')); });
    expect(alert).not.toHaveBeenCalled();
    expect(onUnconfirmed).not.toHaveBeenCalled();
  });
});

describe('a voice message', () => {
  const upload = jest.fn();
  beforeEach(() => { upload.mockReset().mockImplementation(async () => ({ ok: true, data: { url: `post-media/me/voice/${upload.mock.calls.length}.m4a`, mimeType: 'audio/mp4', sizeBytes: 9 } })); });
  async function record() {
    const did = { onSent: jest.fn(), onUnconfirmed: jest.fn(), onClose: jest.fn() };
    let tick!: (status: unknown) => void;
    const recorder = { stopAndUnloadAsync: async () => null, getURI: () => 'file:///rec.m4a', setProgressUpdateInterval() {}, setOnRecordingStatusUpdate(cb: typeof tick) { tick = cb; } };
    const sheet = (visible = true, replyToId: string | null = 'first') => <VoiceRecorderSheet visible={visible} threadId="t" encrypted={false} replyToId={replyToId}
      createRecorder={async () => ({ ok: true, recorder })} upload={upload} {...did} />;
    const view = await render(sheet());
    await press('Start recording');
    await act(async () => { tick({ durationMillis: 4000, metering: -20 }); });
    await press('Stop recording');
    return { ...did, view, sheet };
  }
  const error = () => screen.getByTestId('telegraph-voice-recorder-error').props.children;
  const bodies = () => request.mock.calls.map(([, init]) => JSON.parse(init.body));

  it.each([
    ['no answer', () => request.mockRejectedValueOnce(new Error('Network request failed'))],
    ['a gateway that gave up', () => request.mockResolvedValueOnce(answer(504, null))],
  ])('%s: not confirmed, the chat is read again, and the next press repeats the same message', async (_what, lose) => {
    const { onSent, onUnconfirmed, onClose, view, sheet } = await record();
    lose();
    await press('Send voice message');
    expect(error()).toBe(LOOK);
    expect([onSent.mock.calls.length, onUnconfirmed.mock.calls.length]).toEqual([0, 1]);
    await view.rerender(sheet(true, 'second')); // the open chat changed what is replied to
    request.mockResolvedValueOnce(answer(403, { error: 'forbidden', message: 'You were removed.' }));
    await press('Send voice message');
    expect(error()).toBe(LOOK); // says nothing about the first try
    request.mockResolvedValueOnce(answer(200, { id: 'm', idempotentReplay: true }));
    await press('Send voice message');
    expect(onSent.mock.calls).toEqual([['first']]);
    expect(onClose).toHaveBeenCalledTimes(1);
    const [a, b, c] = bodies();
    expect(a).toMatchObject({ clientId: expect.stringMatching(/^[0-9a-f-]{36}$/), replyToId: 'first' });
    expect([b, c]).toEqual([a, a]);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('a refusal is a refusal, and the next try is a new message', async () => {
    const { onUnconfirmed } = await record();
    request.mockResolvedValue(answer(429, { error: 'rate_limited', message: 'Slow down.' }));
    await press('Send voice message');
    expect(error()).toBe('Slow down.');
    expect(onUnconfirmed).not.toHaveBeenCalled();
    await press('Send voice message');
    const [a, b] = bodies();
    expect(b.clientId).not.toBe(a.clientId);
  });

  it('one that was sent and removed since is not sent again unasked', async () => {
    const { onSent } = await record();
    request.mockRejectedValueOnce(new Error('Network request failed'));
    await press('Send voice message');
    request.mockResolvedValueOnce(answer(200, { id: 'm', idempotentReplay: true, deleted: true }));
    await press('Send voice message');
    expect(error()).toMatch(/removed from the chat, so nothing was sent now\. To send it as a new message, press Send again\.$/);
    expect(onSent).not.toHaveBeenCalled();
    request.mockResolvedValueOnce(answer(201, { id: 'm2' }));
    await press('Send voice message');
    expect(onSent).toHaveBeenCalledTimes(1);
    const [a, , c] = bodies();
    expect(c.clientId).not.toBe(a.clientId);
  });

  it.each([
    ['sent', (it: ReturnType<typeof held>) => it.give(answer(201, { id: 'm' })), [1, 0], []],
    ['lost', (it: ReturnType<typeof held>) => it.lose(new Error('Network request failed')), [0, 1], [['Not confirmed', LOOK]]],
    ['refused', (it: ReturnType<typeof held>) => it.give(answer(403, { error: 'forbidden', message: 'You were removed.' })), [0, 0], [['Voice message not sent', 'You were removed.']]],
  ])('%s after the sheet was closed: the person still learns it, and the sheet does not come back', async (_what, end, [sent, unconfirmed], told) => {
    const { onSent, onUnconfirmed, onClose, view, sheet } = await record();
    const it = held();
    await press('Send voice message');
    await view.rerender(sheet(false));
    await act(async () => { end(it); });
    expect([onSent.mock.calls.length, onUnconfirmed.mock.calls.length, onClose.mock.calls.length]).toEqual([sent, unconfirmed, 0]);
    expect(alert.mock.calls.map((call) => call.slice(0, 2))).toEqual(told);
    await view.rerender(sheet());
    expect(screen.getByTestId('telegraph-voice-recorder-phase').props.children).toBe('Ready');
  });

  it('a sheet closed during the upload does not take the sound curve from its recording', async () => {
    const { view, sheet } = await record();
    let uploaded!: (v: unknown) => void;
    upload.mockReturnValueOnce(new Promise((resolve) => { uploaded = resolve; }));
    await press('Send voice message');
    await view.rerender(sheet(false));
    request.mockResolvedValueOnce(answer(201, { id: 'm' }));
    await act(async () => { uploaded({ ok: true, data: { url: 'u', mimeType: 'audio/mp4', sizeBytes: 9 } }); });
    expect(bodies()).toHaveLength(1);
    expect(bodies()[0].payload.waveform.length).toBeGreaterThan(0);
  });

  it('somebody else who signed in meanwhile sends nothing and is told nothing', async () => {
    const { view, sheet } = await record();
    let uploaded!: (v: unknown) => void;
    upload.mockReturnValueOnce(new Promise((resolve) => { uploaded = resolve; }));
    await press('Send voice message');
    await view.rerender(sheet(false));
    await act(async () => { signIn('other'); });
    await act(async () => { uploaded({ ok: true, data: { url: 'u', mimeType: 'audio/mp4', sizeBytes: 9 } }); });
    expect(request).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
  });
});
