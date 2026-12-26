/**
 * A recording that waited more than a day after its upload. The server does not take that upload any more, because the
 * file may be gone. The app uploads it again and sends the same message, and the person notices nothing.
 *
 * The real sheet, the real requests and the real keeping. The server is a small one that keeps the two rules the real
 * one keeps (artifacts/api-server/src/test/voiceRecordingDoors.test.ts): an id is one message, whatever its age, and an
 * upload can be sent for a day. The network, the login and the microphone are synthetic.
 */
import '../../../services/__tests__/configuredSupabaseEnvFixture.ts';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

// NOTE: intentional stub, TESTING.md Rule 6. Only the `Modal` key is replaced.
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
jest.mock('../../../services/apiToken.ts', () => ({ ...jest.requireActual('../../../services/apiToken.ts'), freshToken: async () => mockToken }));

import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, observedOwnerAccessToken, seedObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';
import { VoiceRecorderSheet } from '../voice/VoiceRecorderSheet.tsx';
import { RECORDING_EXPIRED } from '../voice/voiceApi.ts';

const savedFetch = global.fetch, savedBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const OLD_WORDS = 'Uploaded more than a day ago. Press Send once more.';
const FILE_GONE = 'This recording can no longer be opened on this device. Please record it again.';
const GONE_AND_UNCONFIRMED = 'This recording can no longer be opened on this device, and we could not confirm an earlier try. If it is not in the chat, please record it again.';
const WAY_BACK = 'The recording is kept: open Voice in that chat to send it again or discard it. It is lost when you sign out or the app closes.';
const LOST_HERE = /^We could not confirm it\. Your voice message may be in the chat or still arrive\./;
const answer = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body }) as Response;
const signIn = (id: string) => { mockToken = observedOwnerAccessToken(id, 'session'); seedObservedOwnerSession(id, 'session'); setDiscoveryViewerFromSession(id); };
const settled = () => act(async () => { for (let n = 0; n < 40; n += 1) await Promise.resolve(); });
const press = async (label: string) => { await act(async () => { fireEvent.press(screen.getByLabelText(label)); }); await settled(); };
const phase = () => screen.getByTestId('telegraph-voice-recorder-phase').props.children;
const error = () => screen.queryByTestId('telegraph-voice-recorder-error')?.props.children ?? null;

let alert: jest.SpyInstance, person = 0;
let hour: number, fileThere: boolean;
/** What the server has. */
let messages: { id: string; clientId: string; url: string }[], uploads: Map<string, number>, sends: any[];
/** What happens to the next request: when the sound file is read, to an upload, to a message `before` the server has it, or `after` the server has done it. */
type Step = 'read' | 'upload' | 'before' | 'after';
let next: { [step in Step]?: (signal?: AbortSignal) => unknown };
const take = (step: Step, signal?: AbortSignal) => { const does = next[step]; delete next[step]; return does?.(signal); };
const lost = () => { throw new Error('Network request failed'); };
/** The next request stands still at this step, until the returned function is called. One that is stopped fails, as a real one does. */
function hold(step: Step) {
  let goOn!: (answer?: Response | Error) => void;
  next[step] = (signal) => new Promise((done, fail) => { goOn = (answer) => (answer instanceof Error ? fail(answer) : done(answer)); signal?.addEventListener('abort', () => fail(new Error('Aborted'))); });
  return async (instead?: Response | Error) => { await act(async () => { goOn(instead); }); await settled(); };
}

async function server(url: string, init?: { body?: string; signal?: AbortSignal }): Promise<Response> {
  if (url.startsWith('file://')) { await take('read'); if (!fileThere) lost(); return { blob: async () => ({ size: 9 }) } as Response; }
  if (url.endsWith('/api/telegraph/voice/upload')) {
    await take('upload', init?.signal);
    const address = `post-media/me/voice/${uploads.size + 1}.m4a`;
    uploads.set(address, hour);
    return answer(201, { url: address, mimeType: 'audio/mp4', sizeBytes: 9 });
  }
  if (!url.endsWith('/api/threads/t/voice')) return answer(404, {});
  const body = JSON.parse(init!.body!), { payload, clientId, uploadedBefore = [] } = body;
  sends.push(body);
  const instead = await take('before');
  if (instead) return instead as Response;
  const there = messages.find((m) => m.clientId === clientId);
  let said: Response;
  if (there) said = [payload.url, ...uploadedBefore].includes(there.url) ? answer(200, { id: there.id, idempotentReplay: true }) : answer(409, { error: 'conflict', message: 'This message id was already used for a different message.' });
  else if (hour - uploads.get(payload.url)! > 24) said = answer(410, { error: 'recording_expired', message: OLD_WORDS });
  else { messages.push({ id: `m${messages.length + 1}`, clientId, url: payload.url }); said = answer(201, { id: messages.at(-1)!.id }); }
  await take('after');
  return said;
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  [hour, fileThere, messages, uploads, sends, next] = [0, true, [], new Map(), [], {}];
  global.fetch = server as never;
  signIn(`me-${(person += 1)}`);
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => { alert.mockRestore(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); });
afterAll(() => { global.fetch = savedFetch; if (savedBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = savedBase; });

async function record() {
  const did = { onSent: jest.fn(), onUnconfirmed: jest.fn(), onClose: jest.fn() }, chat = { encrypted: false };
  let tick!: (status: unknown) => void;
  const recorder = { stopAndUnloadAsync: async () => null, getURI: () => 'file:///rec.m4a', setProgressUpdateInterval() {}, setOnRecordingStatusUpdate(cb: typeof tick) { tick = cb; } };
  const sheet = (visible = true) => <VoiceRecorderSheet visible={visible} threadId="t" encrypted={chat.encrypted} createRecorder={async () => ({ ok: true, recorder })} {...did} />;
  const view = await render(sheet());
  await press('Start recording');
  await act(async () => { tick({ durationMillis: 4000, metering: -20 }); });
  await press('Stop recording');
  return { ...did, chat, close: async () => { await view.rerender(sheet(false)); await settled(); }, open: async () => { await view.rerender(sheet()); await settled(); }, show: async () => { await view.rerender(sheet()); await settled(); } };
}
/** Sent without an answer, and then a day goes by. `arrived`: the server had it all the same. */
async function aDayAfterALostAnswer(arrived = false) {
  const it = await record();
  next[arrived ? 'after' : 'before'] = lost;
  await press('Send voice message');
  expect([error(), uploads.size, messages.length]).toEqual([expect.stringMatching(LOST_HERE), 1, arrived ? 1 : 0]);
  hour = 25;
  return it;
}
const ids = () => new Set(sends.map((body) => body.clientId)).size;

it('one press of Send uploads it again and sends it once, under the same id, and the person is told nothing', async () => {
  const { onSent, onClose, onUnconfirmed } = await aDayAfterALostAnswer();
  onUnconfirmed.mockClear();
  await press('Send voice message');
  expect(messages.map((m) => m.url)).toEqual(['post-media/me/voice/2.m4a']);
  expect([uploads.size, sends.length, ids()]).toEqual([2, 3, 1]);
  expect(sends[2]).toMatchObject({ uploadedBefore: ['post-media/me/voice/1.m4a'], payload: { durationSeconds: 4, waveform: sends[0].payload.waveform } });
  expect([onSent, onClose, onUnconfirmed, alert].map((f) => f.mock.calls.length)).toEqual([1, 1, 0, 0]);
});

it('CONTROL: within the day the first upload is sent, and nothing is said about another', async () => {
  const { onSent } = await aDayAfterALostAnswer();
  hour = 23;
  await press('Send voice message');
  expect([uploads.size, messages.length, onSent.mock.calls.length, 'uploadedBefore' in sends[1]]).toEqual([1, 1, 1, false]);
});

it('the first try had arrived: it is answered with that message, and nothing is uploaded or sent a second time', async () => {
  const { onSent } = await aDayAfterALostAnswer(true);
  await press('Send voice message');
  expect([uploads.size, messages.length, onSent.mock.calls.length, alert.mock.calls.length]).toEqual([1, 1, 1, 0]);
});

it('the first try arrives while the recording is uploaded again: one message, and no word of a conflict', async () => {
  const { onSent, onClose } = await aDayAfterALostAnswer();
  next.upload = () => { messages.push({ id: 'late', clientId: sends[0].clientId, url: sends[0].payload.url }); };
  await press('Send voice message');
  expect([messages.map((m) => m.id), onSent.mock.calls.length, onClose.mock.calls.length, alert.mock.calls.length]).toEqual([['late'], 1, 1, 0]);
});

it('a first message that leaves late, from an app that was asleep after the upload, needs no second press either', async () => {
  const { onSent } = await record();
  next.before = () => { hour = 25; };
  await press('Send voice message');
  expect([messages.map((m) => m.url), uploads.size, ids(), onSent.mock.calls.length, alert.mock.calls.length]).toEqual([['post-media/me/voice/2.m4a'], 2, 1, 1, 0]);
});

it('one that was refused while the sheet was closed is uploaded again when it is sent from there a day later', async () => {
  const it = await record(), arrive = hold('before');
  await press('Send voice message');
  await it.close();
  await arrive(answer(429, { error: 'rate_limited', message: 'Slow down.' }));
  expect(alert.mock.calls.map((call) => call[0])).toEqual(['Voice message not sent']);
  hour = 30;
  await it.open();
  await press('Send voice message');
  expect([messages.map((m) => m.url), uploads.size, ids(), it.onSent.mock.calls.length]).toEqual([['post-media/me/voice/2.m4a'], 2, 1, 1]);
  await it.close(); await it.open();
  expect(phase()).toBe('Ready'); // nothing waits any more
});

it('the sheet is closed during the second upload: it goes on, and is sent', async () => {
  const it = await aDayAfterALostAnswer(), goOn = hold('upload');
  await press('Send voice message');
  await it.close();
  await goOn();
  expect([messages.length, uploads.size, it.onSent.mock.calls.length, alert.mock.calls.length]).toEqual([1, 2, 1, 0]);
});

it('the sheet is opened again during the second upload: it shows the message on its way, and closes when it is sent', async () => {
  const it = await aDayAfterALostAnswer(), goOn = hold('upload');
  await press('Send voice message');
  await it.close(); await it.open();
  expect(phase()).toBe('Sending…');
  await goOn();
  expect([messages.length, uploads.size, sends.length, it.onSent.mock.calls.length, it.onClose.mock.calls.length]).toEqual([1, 2, 3, 1, 1]);
});

it('Cancel during the second upload stops it; the recording is still there, and the next press sends it once', async () => {
  await aDayAfterALostAnswer();
  const goOn = hold('upload');
  await press('Send voice message');
  expect(phase()).toBe('Sending…');
  await press('Cancel sending');
  const cancelled = ['Ready to send · 0:04', expect.stringMatching(/^We could not confirm this voice message\. .* you can send it again\.$/)];
  expect([phase(), error()]).toEqual(cancelled);
  await goOn();
  expect([phase(), error(), messages.length, sends.length]).toEqual([...cancelled, 0, 2]);
  await press('Send voice message');
  expect([messages.length, ids()]).toEqual([1, 1]);
});

it('Cancel after the message had left: it is not uploaded again behind the back of the person', async () => {
  await record();
  const arrive = hold('before');
  await press('Send voice message');
  await press('Cancel sending');
  expect([phase(), error()]).toEqual(['Sending…', 'It has already left your phone. When we know whether it arrived, you can take it back.']);
  hour = 25;
  await arrive();
  expect([phase(), error(), uploads.size, messages.length]).toEqual(['Ready to send · 0:04', 'Cancelled. Nothing was sent.', 1, 0]);
  await press('Send voice message');
  expect([uploads.size, messages.length]).toEqual([2, 1]);
});

it('the second upload fails: the person is told, and the next press uploads once more for the same message', async () => {
  const { onSent } = await aDayAfterALostAnswer();
  next.upload = lost;
  await press('Send voice message');
  expect([phase(), error(), messages.length]).toEqual(['Ready to send · 0:04', 'The recording could not be uploaded. Check your connection.', 0]);
  await press('Send voice message');
  expect([messages.length, ids(), onSent.mock.calls.length]).toEqual([1, 1, 1]);
  expect(sends.at(-1).uploadedBefore).toEqual(['post-media/me/voice/1.m4a']);
});

it('each upload that became too old is named: whichever of them had arrived, it is that message', async () => {
  const { onSent } = await aDayAfterALostAnswer();
  next.before = () => { next.before = lost; }; // refused for its age, uploaded again, and that answer is lost as well
  await press('Send voice message');
  expect([error(), uploads.size, messages.length]).toEqual([expect.stringMatching(LOST_HERE), 2, 0]);
  hour = 50;
  next.upload = () => { messages.push({ id: 'late', clientId: sends[0].clientId, url: 'post-media/me/voice/1.m4a' }); };
  await press('Send voice message');
  expect(sends.at(-1).uploadedBefore).toEqual(['post-media/me/voice/1.m4a', 'post-media/me/voice/2.m4a']);
  expect([messages.map((m) => m.id), onSent.mock.calls.length, alert.mock.calls.length]).toEqual([['late'], 1, 0]);
});

describe('the phone can no longer open the sound file', () => {
  it('after a lost answer: that is said, also when the sheet is opened again, and nothing is sent', async () => {
    const it = await aDayAfterALostAnswer();
    fileThere = false;
    await press('Send voice message');
    expect([phase(), error(), messages.length]).toEqual(['Ready to send · 0:04', GONE_AND_UNCONFIRMED, 0]);
    await it.close(); await it.open();
    expect([phase(), error()]).toEqual(['Ready to send · 0:04', GONE_AND_UNCONFIRMED]);
  });

  it('the sheet was closed before that was known: the alert does not say that the recording is kept, and the sheet says the same', async () => {
    const it = await record(), read = hold('read');
    await press('Send voice message');
    await it.close();
    fileThere = false;
    await read();
    expect(alert.mock.calls).toEqual([['Voice message not sent', `${FILE_GONE} Open Voice in that chat to discard it.`]]);
    await it.open();
    expect(error()).toBe(FILE_GONE);
  });

  it('it could not be opened only for a moment: the next press sends it, and that is not said again', async () => {
    const it = await record();
    fileThere = false;
    await press('Send voice message');
    expect([error(), uploads.size]).toEqual([FILE_GONE, 0]);
    fileThere = true;
    const arrive = hold('before');
    await press('Send voice message');
    await it.close();
    await arrive(answer(429, { error: 'rate_limited', message: 'Slow down.' }));
    expect(alert.mock.calls).toEqual([['Voice message not sent', `Slow down. ${WAY_BACK}`]]);
    await it.open();
    expect(error()).toBe('This voice message was not sent. You can send it again or discard it.');
    await press('Send voice message');
    expect(messages.length).toBe(1);
  });

  it.each(['the file', 'the chat'])('%s stood in the way the last time, now the network does: only that is said', async (what) => {
    const it = await record();
    if (what === 'the file') fileThere = false; else { it.chat.encrypted = true; await it.show(); }
    await press('Send voice message');
    expect([uploads.size, error()]).toEqual([0, what === 'the file' ? FILE_GONE : expect.stringMatching(/encrypted/)]);
    fileThere = true; it.chat.encrypted = false; await it.show();
    const goOn = hold('upload');
    await press('Send voice message');
    await it.close();
    await goOn(new Error('Network request failed'));
    expect(alert.mock.calls).toEqual([['Voice message not sent', `The recording could not be uploaded. Check your connection. ${WAY_BACK}`]]);
    await it.open();
    expect(error()).toBe('This voice message was not sent. You can send it again or discard it.');
  });
});

it('a server that refuses the new upload as well is asked twice for one press, not for ever, and its words are shown', async () => {
  await record();
  global.fetch = (async (url: string, init: { body?: string }) => (url.endsWith('/voice') ? (sends.push(JSON.parse(init.body!)), answer(410, { error: 'recording_expired', message: OLD_WORDS })) : server(url, init))) as never;
  await press('Send voice message');
  expect([sends.length, uploads.size, phase(), error()]).toEqual([2, 2, 'Ready to send · 0:04', OLD_WORDS]);
});

it('somebody else signs in during the second upload: nothing is sent, and they are told nothing', async () => {
  await aDayAfterALostAnswer();
  next.upload = () => { signIn('somebody-else'); };
  await press('Send voice message');
  expect([messages.length, sends.length, alert.mock.calls.length]).toEqual([0, 2, 0]);
});

it('the app and the server mean the same code', () => {
  const source = readFileSync(resolve(__dirname, '../../../../../artifacts/api-server/src/services/telegraph/voiceUploadNotes.ts'), 'utf8');
  expect(/export const RECORDING_EXPIRED = "([a-z_]+)";/.exec(source)?.[1]).toBe(RECORDING_EXPIRED);
});
