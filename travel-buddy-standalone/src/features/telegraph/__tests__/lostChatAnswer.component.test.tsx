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
import { Alert, AppState, Platform } from 'react-native';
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
jest.mock('expo-keep-awake', () => ({ ...jest.requireActual('expo-keep-awake'), activateKeepAwakeAsync: jest.fn(async () => {}), deactivateKeepAwake: jest.fn(async () => {}) }));
let mockToken: string | null = null;
let mockHeldToken: Promise<string> | null = null;
jest.mock('../../../services/apiToken.ts', () => ({ ...jest.requireActual('../../../services/apiToken.ts'), freshToken: async () => mockHeldToken ?? mockToken }));
const mockGif = { id: 'abc', url: 'https://media.giphy.com/media/abc/200w.gif', stillUrl: 'https://media.giphy.com/media/abc/200w_s.gif', title: 'Happy GIF', width: 200, height: 100 };
jest.mock('../gifs/giphyApi.ts', () => ({ ...jest.requireActual('../gifs/giphyApi.ts'), gifProviderKey: () => 'synthetic', searchGifs: async () => ({ ok: true, data: { items: [mockGif], nextOffset: null } }) }));

import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, observedOwnerAccessToken, seedObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { GifPickerSheet } from '../gifs/GifPickerSheet.tsx';
import { sendTypedFromChat } from '../kinds/sendTypedFromChat.ts';
import { fetchDrawer, sendTypedMessage } from '../kinds/kindsApi.ts';
import { tellOtherShares } from '../kinds/otherShares.ts';
import { CHAT_NOT_CHECKED, sendSharedCard } from '../sharing/sendSharedCard.ts';
import { VoiceRecorderSheet } from '../voice/VoiceRecorderSheet.tsx';
import { sendVoiceMessage, uploadVoiceRecording } from '../voice/voiceApi.ts';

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
afterEach(() => { mockHeldToken = null; request.mockReset(); alert.mockRestore(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); });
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
  /** It may be running, so the words name its end and where it can be ended. */
  const lostShare = (minutes: number) => `We could not confirm it. Your location may be shared in the chat now, until ${new Date(Date.now() + minutes * 60_000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} at the latest. Look in the chat before sending again. You can end it there with "End it".`;
  const status = (kind: string) => sendTypedMessage('t', 'SAFETY', { kind });
  beforeEach(() => { request.mockResolvedValue(answer(201, { id: 'm' })); });

  it('a timed location that may be running: the words say so, until when, and where it can be ended', async () => {
    lose();
    expect(await share(240)).toEqual({ state: 'unconfirmed', title: 'Not confirmed', message: lostShare(240) });
    lose();
    expect(await place()).toMatchObject({ state: 'unconfirmed', message: LOOK }); // CONTROL: a place does not run
  });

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
      expect(await share(60)).toEqual({ state: 'unconfirmed', title: 'Not confirmed', message: lostShare(60) });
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

  it('the first one had arrived after all: that is said, the picker stays, and the next press is a new GIF', async () => {
    const { onSent, onClose } = await choose();
    request.mockRejectedValueOnce(new Error('Network request failed'));
    await press('Send selected GIF');
    request.mockResolvedValueOnce(answer(200, { id: 'm', idempotentReplay: true, createdAt: '2026-12-23T10:00:00Z' }));
    await press('Send selected GIF');
    expect(screen.getByText(/^The first one had arrived at .+ and is in the chat, so nothing new was sent now\. To send it once more, press Send again\.$/)).toBeTruthy();
    expect([onSent.mock.calls.length, onClose.mock.calls.length]).toEqual([1, 0]);
    request.mockResolvedValueOnce(answer(201, { id: 'm2' }));
    await press('Send selected GIF');
    expect([onSent.mock.calls.length, onClose.mock.calls.length]).toEqual([2, 1]);
    const [a, b, c] = request.mock.calls.map(([, init]) => JSON.parse(init.body).clientId);
    expect([b === a, c === a]).toEqual([true, false]);
  });

  it.each([
    ["the server's reason", { error: 'forbidden', message: 'You cannot write here.' }, 'You cannot write here.'],
    ['no reason', { error: 'forbidden' }, 'The GIF could not be sent. Try again.'],
  ])('refused with %s: the sheet shows it', async (_what, body, words) => {
    await choose();
    request.mockResolvedValueOnce(answer(403, body));
    await press('Send selected GIF');
    expect(screen.getByText(words)).toBeTruthy();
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
  const MAY_BE_THERE = 'We could not confirm it. Your voice message may be in the chat or still arrive.';
  const LOST_HERE = `${MAY_BE_THERE} Close this and look in the chat before sending again. The recording is kept for this chat until you send it, discard it, sign out or close the app.`;
  const KEPT = 'We could not confirm this voice message. If it is in the chat, discard this recording. If it is not, you can send it again.';
  const NOT_SENT = 'This voice message was not sent. You can send it again or discard it.';
  const WAY_BACK = 'The recording is kept: open Voice in that chat to send it again or discard it. It is lost when you sign out or the app closes.';
  const LOST_AWAY = `${MAY_BE_THERE} Look in the chat before sending again. ${WAY_BACK}`;
  const upload = jest.fn();
  beforeEach(() => { upload.mockReset().mockImplementation(async () => ({ ok: true, data: { url: `post-media/me/voice/${upload.mock.calls.length}.m4a`, mimeType: 'audio/mp4', sizeBytes: 9 } })); });
  async function record(thread = 't') {
    const did = { onSent: jest.fn(), onUnconfirmed: jest.fn(), onClose: jest.fn() };
    let tick!: (status: unknown) => void;
    const recorder = { stopAndUnloadAsync: jest.fn(async () => null), getURI: () => 'file:///rec.m4a', setProgressUpdateInterval() {}, setOnRecordingStatusUpdate(cb: typeof tick) { tick = cb; } };
    const sheet = (visible = true, replyToId: string | null = 'first') => <VoiceRecorderSheet visible={visible} threadId={thread} encrypted={false} replyToId={replyToId}
      createRecorder={async () => ({ ok: true, recorder })} upload={upload} {...did} />;
    const view = await render(sheet());
    await press('Start recording');
    await act(async () => { tick({ durationMillis: 4000, metering: -20 }); });
    await press('Stop recording');
    return { ...did, view, sheet, recorder };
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
    expect(error()).toBe(LOST_HERE);
    expect([onSent.mock.calls.length, onUnconfirmed.mock.calls.length]).toEqual([0, 1]);
    await view.rerender(sheet(true, 'second')); // the open chat changed what is replied to
    request.mockResolvedValueOnce(answer(403, { error: 'forbidden', message: 'You were removed.' }));
    await press('Send voice message');
    expect(error()).toBe(LOST_HERE); // says nothing about the first try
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
    ['lost', (it: ReturnType<typeof held>) => it.lose(new Error('Network request failed')), [0, 1], [['Not confirmed', LOST_AWAY]]],
    ['refused', (it: ReturnType<typeof held>) => it.give(answer(403, { error: 'forbidden', message: 'You were removed.' })), [0, 0], [['Voice message not sent', `You were removed. ${WAY_BACK}`]]],
  ])('%s after the sheet was closed: the person still learns it', async (_what, end, [sent, unconfirmed], told) => {
    const { onSent, onUnconfirmed, onClose, view, sheet } = await record();
    const it = held();
    await press('Send voice message');
    await view.rerender(sheet(false));
    await act(async () => { end(it); });
    expect([onSent.mock.calls.length, onUnconfirmed.mock.calls.length, onClose.mock.calls.length]).toEqual([sent, unconfirmed, 0]);
    expect(alert.mock.calls.map((call) => call.slice(0, 2))).toEqual(told);
    await view.rerender(sheet());
    expect(screen.getByTestId('telegraph-voice-recorder-phase').props.children).toBe(_what === 'sent' ? 'Ready' : 'Ready to send · 0:04'); // one that did not arrive, or may not have, is kept
    if (_what !== 'sent') expect(error()).toBe(_what === 'lost' ? KEPT : NOT_SENT);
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

  const phase = () => screen.getByTestId('telegraph-voice-recorder-phase').props.children;
  const only = (thread = 't', visible = true) => <VoiceRecorderSheet visible={visible} threadId={thread} encrypted={false} onClose={() => {}} upload={upload} />;

  describe('one that is not confirmed waits for this chat and account', () => {
    async function lost() {
      const it = await record();
      request.mockRejectedValueOnce(new Error('Network request failed'));
      await press('Send voice message');
      await it.view.rerender(it.sheet(false));
      return it;
    }

    it('it is there again when the sheet is opened, and Send repeats the same message', async () => {
      const { view, sheet, onSent } = await lost();
      await view.rerender(sheet(true, 'second'));
      expect([phase(), error()]).toEqual(['Ready to send · 0:04', KEPT]);
      request.mockResolvedValueOnce(answer(200, { id: 'm', idempotentReplay: true }));
      await press('Send voice message');
      const [a, b] = bodies();
      expect(b).toEqual(a);
      expect(a.payload).toMatchObject({ durationSeconds: 4 });
      expect(upload).toHaveBeenCalledTimes(1);
      expect(onSent.mock.calls).toEqual([['first']]);
      await view.rerender(sheet(false)); await view.rerender(sheet());
      expect(phase()).toBe('Ready'); // confirmed: nothing waits any more
    });

    it('also when the whole chat was closed; another chat does not get it', async () => {
      const { view } = await lost();
      await view.unmount();
      const other = await render(only('t2'));
      expect(phase()).toBe('Ready');
      await other.unmount();
      await render(only());
      expect(phase()).toBe('Ready to send · 0:04');
    });

    it('Discard removes it for good', async () => {
      const { view, sheet } = await lost();
      await view.rerender(sheet());
      await press('Discard recording');
      expect(phase()).toBe('Ready');
      await view.rerender(sheet(false)); await view.rerender(sheet());
      expect(phase()).toBe('Ready');
    });

    it('it is gone after a sign-out, for the next person and for the same one, also in an open sheet', async () => {
      const me = `me-${person}`;
      const { view, sheet } = await lost();
      await view.rerender(sheet());
      expect(phase()).toBe('Ready to send · 0:04'); // CONTROL
      await act(async () => { signIn('other'); });
      expect(phase()).toBe('Ready');
      await act(async () => { signIn(me); });
      await view.rerender(sheet(false)); await view.rerender(sheet());
      expect(phase()).toBe('Ready');
    });
  });

  describe('one that was not sent after the sheet was closed', () => {
    /** Send, and close the sheet while the upload runs. */
    async function closed() {
      const it = await record();
      let uploaded!: (v: unknown) => void;
      upload.mockReturnValueOnce(new Promise((resolve) => { uploaded = resolve; }));
      await press('Send voice message');
      await it.view.rerender(it.sheet(false));
      return { ...it, uploaded: (v: unknown) => act(async () => { uploaded(v); }) };
    }
    const UPLOADED = { ok: true, data: { url: 'u', mimeType: 'audio/mp4', sizeBytes: 9 } };

    it('the upload failed: the alert names the way back, and there Send uploads and sends once', async () => {
      const { view, sheet, uploaded, onSent, onUnconfirmed } = await closed();
      await uploaded({ ok: false, error: 'network', message: 'The upload took too long, so nothing was sent. Please try again.' });
      expect(alert.mock.calls.map((call) => call.slice(0, 2))).toEqual([['Voice message not sent', `The upload took too long, so nothing was sent. Please try again. ${WAY_BACK}`]]);
      expect(onUnconfirmed).not.toHaveBeenCalled();
      await view.rerender(sheet(true, 'second'));
      expect([phase(), error()]).toEqual(['Ready to send · 0:04', NOT_SENT]);
      request.mockResolvedValueOnce(answer(201, { id: 'm' }));
      await press('Send voice message');
      expect([upload.mock.calls.length, bodies().length, bodies()[0].replyToId]).toEqual([2, 1, 'first']);
      expect(bodies()[0].payload.waveform.length).toBeGreaterThan(0);
      expect(onSent).toHaveBeenCalledTimes(1);
      await view.rerender(sheet(false)); await view.rerender(sheet());
      expect(phase()).toBe('Ready');
    });

    it('the message was refused for now: it waits, is not uploaded again, and stays when it is refused again', async () => {
      const { view, sheet, uploaded } = await closed();
      request.mockResolvedValue(answer(429, { error: 'rate_limited', message: 'Slow down' }));
      await uploaded(UPLOADED);
      expect(alert.mock.calls[0].slice(0, 2)).toEqual(['Voice message not sent', `Slow down. ${WAY_BACK}`]);
      await view.rerender(sheet());
      await press('Send voice message');
      expect([phase(), error()]).toEqual(['Ready to send · 0:04', 'Slow down']);
      expect(upload).toHaveBeenCalledTimes(1);
      await view.rerender(sheet(false)); await view.rerender(sheet());
      expect(phase()).toBe('Ready to send · 0:04');
      await press('Discard recording');
      await view.rerender(sheet(false)); await view.rerender(sheet());
      expect(phase()).toBe('Ready');
    });

    it('it is refused again and then sent, without closing the sheet: it was one message, and nothing waits any more', async () => {
      const { view, sheet, uploaded } = await closed();
      request.mockResolvedValue(answer(429, { error: 'rate_limited', message: 'Slow down' }));
      await uploaded(UPLOADED);
      await view.rerender(sheet());
      await press('Send voice message');
      request.mockResolvedValue(answer(201, { id: 'm' }));
      await press('Send voice message');
      const ids = bodies().map((body) => body.clientId);
      expect(ids).toEqual([ids[0], ids[0], ids[0]]);
      await view.rerender(sheet(false)); await view.rerender(sheet());
      expect(phase()).toBe('Ready');
    });

    it('the chat turned out to be encrypted: the words do not offer to send it there', async () => {
      const it = await record();
      const unknown = (visible: boolean) => React.cloneElement(it.sheet(visible), { encrypted: null });
      await it.view.rerender(unknown(true));
      const asked = held();
      await press('Send voice message');
      await it.view.rerender(unknown(false));
      await act(async () => { asked.give(answer(200, { capabilities: {}, conversation: { isE2ee: true } })); });
      const why = "This chat is encrypted, and this can't be shared there yet. Nothing was sent.";
      expect(alert.mock.calls[0][1]).toBe(`${why} The recording is kept: open Voice in that chat to discard it.`);
      await it.view.rerender(unknown(true));
      expect([phase(), error()]).toEqual(['Ready to send · 0:04', why]);
    });

    it('somebody else signed in: nothing is kept or said', async () => {
      const { view, sheet, uploaded } = await closed();
      const me = `me-${person}`;
      await act(async () => { signIn('other'); });
      expect(upload.mock.calls[0][2].aborted).toBe(true);
      await uploaded({ ok: false, error: 'network' });
      expect(alert).not.toHaveBeenCalled();
      await view.rerender(sheet());
      expect(phase()).toBe('Ready');
      await act(async () => { signIn(me); });
      await view.rerender(sheet(false)); await view.rerender(sheet());
      expect(phase()).toBe('Ready');
    });
  });

  describe('a sheet that is opened again while the recording is being sent', () => {
    const UPLOADED = { ok: true, data: { url: 'u', mimeType: 'audio/mp4', sizeBytes: 9 } };
    /** One that waits is sent again, and the sheet is closed over the upload. Then it is opened again: in the same chat, or in one that was closed too. */
    async function again(chat: 'open' | 'closed too' = 'open') {
      const it = await record();
      let uploaded!: (v: unknown) => void;
      upload.mockResolvedValueOnce({ ok: false, error: 'network' });
      await press('Send voice message');
      upload.mockReturnValueOnce(new Promise((resolve) => { uploaded = resolve; }));
      await press('Send voice message');
      await it.view.rerender(it.sheet(false));
      await act(async () => { uploaded({ ok: false, error: 'network' }); });
      alert.mockClear();
      await it.view.rerender(it.sheet());
      upload.mockReturnValueOnce(new Promise((resolve) => { uploaded = resolve; }));
      await press('Send voice message');
      await it.view.rerender(it.sheet(false));
      const onClose = jest.fn();
      if (chat === 'open') await it.view.rerender(it.sheet());
      else { await it.view.unmount(); await render(<VoiceRecorderSheet visible threadId="t" encrypted={false} onClose={onClose} upload={upload} />); }
      return { ...it, onClose: chat === 'open' ? it.onClose : onClose, uploaded: (v: unknown = UPLOADED) => act(async () => { uploaded(v); }) };
    }

    it.each(['open', 'closed too'] as const)('it says so, and closes when it is sent: one upload, one message (the chat was %s)', async (chat) => {
      const { onSent, onClose, uploaded } = await again(chat);
      expect(phase()).toBe('Sending…');
      expect(screen.queryByTestId('telegraph-voice-recorder-error')).toBeNull();
      expect(screen.queryByLabelText('Send voice message')).toBeNull();
      const uploads = upload.mock.calls.length;
      request.mockResolvedValueOnce(answer(201, { id: 'm' }));
      await uploaded();
      expect([upload.mock.calls.length - uploads, bodies().length, onSent.mock.calls.length, onClose.mock.calls.length, alert.mock.calls.length]).toEqual([0, 1, 1, 1, 0]);
      await screen.unmount(); await render(only());
      expect(phase()).toBe('Ready');
    });

    it.each(['open', 'closed too'] as const)('it is refused, or gets no answer: the sheet shows the recording again (the chat was %s)', async (chat) => {
      const { onClose, uploaded } = await again(chat);
      request.mockResolvedValueOnce(answer(429, { error: 'rate_limited', message: 'Slow down' }));
      await uploaded();
      expect([phase(), error(), onClose.mock.calls.length]).toEqual(['Ready to send · 0:04', NOT_SENT, 0]);
      expect(alert.mock.calls.map((call) => call.slice(0, 2))).toEqual([['Voice message not sent', `Slow down. ${WAY_BACK}`]]);
      request.mockRejectedValueOnce(new Error('Network request failed'));
      await press('Send voice message');
      expect([phase(), error()]).toEqual(['Ready to send · 0:04', LOST_HERE]);
    });

    it('Cancel stops the upload there too, and then it can be discarded for good', async () => {
      const { view, sheet, uploaded } = await again();
      await press('Cancel sending');
      expect([phase(), error()]).toEqual(['Ready to send · 0:04', 'Cancelled. Nothing was sent.']);
      expect(upload.mock.calls.at(-1)?.[2].aborted).toBe(true);
      await view.rerender(sheet(false)); await view.rerender(sheet()); // the stopped upload has not ended yet
      expect([phase(), error()]).toEqual(['Ready to send · 0:04', NOT_SENT]);
      const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 900);
      try { await press('Discard recording'); } finally { now.mockRestore(); }
      await uploaded();
      expect([phase(), request.mock.calls.length, alert.mock.calls.length]).toEqual(['Ready', 0, 0]);
      await view.rerender(sheet(false)); await view.rerender(sheet());
      expect(phase()).toBe('Ready');
    });

    it('the end of an upload that was cancelled there changes nothing in the sheet', async () => {
      const { onClose, uploaded } = await again();
      await press('Cancel sending');
      await uploaded();
      expect([phase(), error(), onClose.mock.calls.length]).toEqual(['Ready to send · 0:04', 'Cancelled. Nothing was sent.', 0]);
    });

    it('the end of the cancelled upload does not hide the one that was started after it', async () => {
      const { view, sheet, uploaded } = await again();
      await press('Cancel sending');
      upload.mockReturnValueOnce(new Promise(() => {}));
      await press('Send voice message');
      await uploaded();
      await view.rerender(sheet(false)); await view.rerender(sheet());
      expect(phase()).toBe('Sending…');
    });

    it('its end closes the sheet the way the screen wants it by then', async () => {
      const { onClose, uploaded } = await again('closed too');
      const newer = jest.fn();
      await screen.rerender(<VoiceRecorderSheet visible threadId="t" encrypted={false} onClose={newer} upload={upload} />);
      request.mockResolvedValueOnce(answer(201, { id: 'm' }));
      await uploaded();
      expect([onClose.mock.calls.length, newer.mock.calls.length]).toEqual([0, 1]);
    });

    it('Cancel after it left the phone: it says so, also when the sheet is opened once more, and it can be taken back', async () => {
      const { view, sheet, uploaded, onClose } = await again();
      const it = held();
      await uploaded();
      await press('Cancel sending');
      await view.rerender(sheet(false)); await view.rerender(sheet());
      expect([phase(), error()]).toEqual(['Sending…', 'It has already left your phone. When we know whether it arrived, you can take it back.']);
      await act(async () => { it.give(answer(201, { id: 'm' })); });
      expect(alert.mock.calls.map((call) => call[0])).toEqual(['Your voice message was sent']);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('somebody else signed in: their sheet does not show it, and is not closed by its end', async () => {
      const { onClose, uploaded } = await again();
      await act(async () => { signIn('other'); });
      expect(phase()).toBe('Ready');
      await uploaded();
      expect([phase(), request.mock.calls.length, alert.mock.calls.length, onClose.mock.calls.length]).toEqual(['Ready', 0, 0, 0]);
    });

    it('the second tap of a double tap on Cancel does not discard', async () => {
      await record();
      upload.mockReturnValueOnce(new Promise(() => {}));
      await press('Send voice message');
      const now = jest.spyOn(Date, 'now');
      const at = Date.now();
      now.mockReturnValue(at);
      try {
        await press('Cancel sending');
        now.mockReturnValue(at + 200);
        await press('Discard recording');
        expect(phase()).toBe('Ready to send · 0:04');
        now.mockReturnValue(at + 900);
        await press('Discard recording');
        expect(phase()).toBe('Ready');
      } finally { now.mockRestore(); }
    });
  });

  describe('while it is being sent', () => {
    it('Close says that it goes on, and Cancel during the upload stops it', async () => {
      const { view, sheet } = await record();
      let uploaded!: (v: unknown) => void;
      upload.mockReturnValueOnce(new Promise((resolve) => { uploaded = resolve; }));
      expect(screen.getByLabelText('Close')).toBeTruthy();
      await press('Send voice message');
      expect(screen.getByLabelText('Close, keep sending')).toBeTruthy();
      await press('Cancel sending');
      expect([phase(), error()]).toEqual(['Ready to send · 0:04', 'Cancelled. Nothing was sent.']);
      expect(upload.mock.calls[0][2].aborted).toBe(true);
      await act(async () => { uploaded({ ok: true, data: { url: 'u', mimeType: 'audio/mp4', sizeBytes: 9 } }); });
      expect(request).not.toHaveBeenCalled();
      request.mockResolvedValueOnce(answer(201, { id: 'm' }));
      await press('Send voice message'); // the recording is still there
      expect(request).toHaveBeenCalledTimes(1);
      await view.rerender(sheet(false));
      expect(alert).not.toHaveBeenCalled();
    });

    it('Cancel after it left the phone: the person learns that it was sent, and can take it back', async () => {
      const { onClose, onSent } = await record();
      const it = held();
      await press('Send voice message');
      await press('Cancel sending');
      expect([phase(), error()]).toEqual(['Sending…', 'It has already left your phone. When we know whether it arrived, you can take it back.']);
      await act(async () => { it.give(answer(201, { id: 'm' })); });
      expect([onSent.mock.calls.length, onClose.mock.calls.length]).toEqual([1, 1]);
      expect(alert.mock.calls.map((call) => call.slice(0, 2))).toEqual([['Your voice message was sent',
        'You cancelled this while it was being sent, but it had already gone out and is in the chat. Taking it back deletes the message for everyone.']]);
      request.mockResolvedValueOnce(answer(200, { id: 'm', deleted: true }));
      await act(async () => { alert.mock.calls[0][2][1].onPress(); });
      expect([request.mock.calls[1][0], request.mock.calls[1][1].method]).toEqual(['https://api.test/api/messages/m', 'DELETE']);
    });

    it('Cancel after it left, and no answer: it is not confirmed, and kept', async () => {
      const { view, sheet } = await record();
      const it = held();
      await press('Send voice message');
      await press('Cancel sending');
      await act(async () => { it.lose(new Error('Network request failed')); });
      expect(error()).toBe(LOST_HERE);
      await view.rerender(sheet(false)); await view.rerender(sheet());
      expect(phase()).toBe('Ready to send · 0:04');
    });
  });

  describe('the microphone', () => {
    async function starting() {
      const stop = jest.fn(async () => null);
      const recorder = { stopAndUnloadAsync: stop, getURI: () => 'file:///rec.m4a', setProgressUpdateInterval() {}, setOnRecordingStatusUpdate() {} };
      let ready!: () => void;
      const createRecorder = jest.fn(() => new Promise<never>((resolve) => { ready = () => resolve({ ok: true, recorder } as never); }));
      const sheet = (visible = true) => <VoiceRecorderSheet visible={visible} threadId="mic" encrypted={false} onClose={() => {}} createRecorder={createRecorder} />;
      const view = await render(sheet());
      await press('Start recording');
      return { stop, view, sheet, createRecorder, ready: () => act(async () => { ready(); }) };
    }

    it('a sheet closed while it starts does not leave it recording', async () => {
      const { stop, view, sheet, ready } = await starting();
      await view.rerender(sheet(false));
      await ready();
      expect(stop).toHaveBeenCalledTimes(1);
      await view.rerender(sheet());
      expect(phase()).toBe('Ready');
    });

    it('nor does a screen that goes away, while it starts or while it records', async () => {
      const early = await starting();
      await early.view.unmount(); await early.ready();
      expect(early.stop).toHaveBeenCalledTimes(1);
      const late = await starting();
      await late.ready();
      expect(phase()).toMatch(/^Recording/); // CONTROL
      await late.view.unmount();
      expect(late.stop).toHaveBeenCalledTimes(1);
    });

    describe('the screen stays on while it records', () => {
      const awake = () => { const n = [(activateKeepAwakeAsync as jest.Mock).mock.calls.length, (deactivateKeepAwake as jest.Mock).mock.calls.length]; return n; };
      beforeEach(() => { (activateKeepAwakeAsync as jest.Mock).mockClear(); (deactivateKeepAwake as jest.Mock).mockClear(); });

      it.each([
        ['Stop', () => press('Stop recording')],
        ['Close', (it: Awaited<ReturnType<typeof starting>>) => it.view.rerender(it.sheet(false))],
        ['the screen goes away', (it: Awaited<ReturnType<typeof starting>>) => it.view.unmount()],
        ['somebody else signs in', () => act(async () => { signIn('other'); })],
      ])('until %s', async (_how, end) => {
        const it = await starting();
        expect(awake()).toEqual([0, 0]);
        await it.ready();
        expect(awake()).toEqual([1, 0]);
        await act(async () => { await end(it); });
        expect(awake()).toEqual([1, 1]);
        expect((deactivateKeepAwake as jest.Mock).mock.calls[0]).toEqual((activateKeepAwakeAsync as jest.Mock).mock.calls[0]);
      });

      it('a browser that refuses it records all the same', async () => {
        (activateKeepAwakeAsync as jest.Mock).mockRejectedValueOnce(new Error('NotAllowedError'));
        const { ready } = await starting();
        await ready();
        expect(phase()).toMatch(/^Recording/);
      });
    });

    describe('the person leaves the app', () => {
      let went: (state: string) => void;
      const { currentState, addEventListener } = AppState;
      const go = (state: string) => act(async () => { (AppState as { currentState: unknown }).currentState = state; went(state); });
      beforeEach(() => {
        const heard = new Set<(state: string) => void>();
        went = (state) => { for (const one of heard) one(state); };
        AppState.addEventListener = ((_type: string, cb: (state: string) => void) => { heard.add(cb); return { remove: () => { heard.delete(cb); } }; }) as never;
      });
      afterEach(() => { Object.assign(AppState, { currentState, addEventListener }); });

      it('the recording ends there, and what was said is ready to send', async () => {
        const { stop, ready } = await starting();
        await ready();
        await go('inactive');
        expect([stop.mock.calls.length, phase()]).toEqual([0, 'Recording · 0:00 · 5:00 left']); // CONTROL: a question of the system over the app
        await go('background');
        expect(stop).toHaveBeenCalledTimes(1);
        expect(phase()).toMatch(/^Ready to send/);
        expect(error()).toBe('The recording ended when the app went to the background. What you said before that is here.');
        await go('active'); await go('background');
        expect(stop).toHaveBeenCalledTimes(1);
      });

      it('CONTROL: a browser records on in another tab', async () => {
        const web = jest.replaceProperty(Platform, 'OS', 'web');
        try {
          const { stop, ready } = await starting();
          await ready();
          await go('background');
          expect([stop.mock.calls.length, phase()]).toEqual([0, 'Recording · 0:00 · 5:00 left']);
        } finally { web.restore(); }
      });

      it('while the microphone starts: it is stopped as soon as it is ready', async () => {
        const { stop, ready } = await starting();
        await go('background');
        await ready();
        expect([stop.mock.calls.length, phase()]).toEqual([1, 'Ready']);
        expect(error()).toBe('You left the app before the microphone was ready, so nothing was recorded.');
      });

      it('CONTROL: the question about the microphone sends an Android app to the background for a moment; the recording starts', async () => {
        const { stop, ready } = await starting();
        await go('background'); await go('active');
        await ready();
        expect([stop.mock.calls.length, phase()]).toEqual([0, 'Recording · 0:00 · 5:00 left']);
      });
    });

    it('a second press while it starts opens it once', async () => {
      const { createRecorder } = await starting();
      await press('Start recording');
      expect(createRecorder).toHaveBeenCalledTimes(1);
    });
  });
});

describe('the time limits of a voice message', () => {
  const payload = { url: 'u', durationSeconds: 4, waveform: [1], mimeType: 'audio/mp4' };
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('an upload without an answer ends after two minutes, with words', async () => {
    request.mockResolvedValueOnce({ blob: async () => 'bytes' }).mockImplementation(() => new Promise(() => {}));
    let result: any;
    void uploadVoiceRecording('file:///rec.m4a').then((r) => { result = r; });
    await jest.advanceTimersByTimeAsync(119_000);
    expect(result).toBeUndefined();
    await jest.advanceTimersByTimeAsync(2_000);
    expect(result).toEqual({ ok: false, error: 'network', message: 'The upload took too long, so nothing was sent. Please try again.' });
    expect(request.mock.calls[1][1].signal.aborted).toBe(true);
  });

  it('a long recording on a slow line gets the time it needs, and one without any answer still ends', async () => {
    let arrive!: (r: Response) => void;
    request.mockResolvedValueOnce({ blob: async () => ({ size: 4_800_000 }) }).mockImplementationOnce(() => new Promise((resolve) => { arrive = resolve; }));
    let result: any;
    void uploadVoiceRecording('file:///rec.m4a').then((r) => { result = r; });
    await jest.advanceTimersByTimeAsync(200_000);
    expect([result, request.mock.calls[1][1].signal.aborted]).toEqual([undefined, false]);
    arrive(answer(201, { url: 'u' })); await jest.advanceTimersByTimeAsync(10);
    expect(result).toEqual({ ok: true, data: { url: 'u' } });

    request.mockResolvedValueOnce({ blob: async () => ({ size: 4_800_000 }) }).mockImplementation(() => new Promise(() => {}));
    void uploadVoiceRecording('file:///rec.m4a').then((r) => { result = r; });
    await jest.advanceTimersByTimeAsync(421_000);
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/^The upload took too long/) });
  });

  it('one that is cancelled on the way says so, without the words of the network', async () => {
    const cancel = new AbortController();
    request.mockResolvedValueOnce({ blob: async () => ({ size: 9 }) })
      .mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => { init.signal.addEventListener('abort', () => reject(new Error('Aborted'))); }));
    let result: any;
    void uploadVoiceRecording('file:///rec.m4a', 'audio/mp4', cancel.signal).then((r) => { result = r; });
    await jest.advanceTimersByTimeAsync(10);
    expect([request.mock.calls.length, result]).toEqual([2, undefined]); // CONTROL: it is on its way
    cancel.abort(); await jest.advanceTimersByTimeAsync(10);
    expect(result).toEqual({ ok: false, error: 'cancelled' });
  });

  it("nobody's voice is uploaded under the login of the next person", async () => {
    let give!: (token: string) => void;
    mockHeldToken = new Promise((done) => { give = done; });
    request.mockResolvedValue({ blob: async () => ({ size: 9 }) });
    let result: any;
    void uploadVoiceRecording('file:///rec.m4a').then((r) => { result = r; });
    signIn('next-person');
    give('their-token'); await jest.advanceTimersByTimeAsync(10);
    expect(result).toEqual({ ok: false, error: 'cancelled' });
    expect(request.mock.calls.filter(([url]) => String(url).includes('/voice/upload'))).toEqual([]);
  });

  it('a message that did not leave in time never leaves, and is not told as possibly sent', async () => {
    let give!: (token: string) => void;
    mockHeldToken = new Promise((done) => { give = done; });
    let result: any;
    void sendVoiceMessage('t', payload).then((r) => { result = r; });
    await jest.advanceTimersByTimeAsync(31_000);
    expect(result).toEqual({ ok: false, error: 'network' });
    give('token'); await jest.advanceTimersByTimeAsync(10);
    expect(request).not.toHaveBeenCalled();
  });

  it('CONTROL: one that left is not confirmed', async () => {
    request.mockImplementation(() => new Promise(() => {}));
    let result: any;
    void sendVoiceMessage('t', payload).then((r) => { result = r; });
    await jest.advanceTimersByTimeAsync(31_000);
    expect(result).toEqual({ ok: false, error: 'network', unconfirmed: true });
  });
});

it('the question whether the chat is encrypted ends after a while, and then nothing is sent', async () => {
  jest.useFakeTimers();
  try {
    request.mockImplementation(() => new Promise(() => {}));
    let place: unknown, card: unknown;
    void sendTypedFromChat('t', 'LOCATION', { label: 'x', precision: 'area' }, null).then((r) => { place = r; });
    void sendSharedCard('t', 'body', {}).then((r) => { card = r; });
    await jest.advanceTimersByTimeAsync(14_000);
    expect([place, card]).toEqual([undefined, undefined]);
    await jest.advanceTimersByTimeAsync(2_000);
    expect([place, card]).toEqual([CHAT_NOT_CHECKED, CHAT_NOT_CHECKED]);
    expect(request.mock.calls.filter(([, init]) => init?.method === 'POST')).toEqual([]);
  } finally { jest.useRealTimers(); }
});
