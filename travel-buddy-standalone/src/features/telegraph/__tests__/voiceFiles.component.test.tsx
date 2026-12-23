/**
 * the sound file of a voice message goes from the phone when nobody needs it any more:
 * discarded, sent, closed away, too short, or after a change of login. One that is being
 * uploaded, or that waits to be sent again, keeps its file.
 *
 * The real sheet and the real keeping; the file system, the microphone and the server are synthetic.
 */
import '../../../services/__tests__/configuredSupabaseEnvFixture.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
const CACHE = 'file:///data/cache/';
/** Path below the cache -> when it was last written, in seconds. */
const mockFiles = new Map<string, number>();
// NOTE: exhaustive for what recordingFiles.ts uses; a folder that does not exist cannot be read, as on a phone.
jest.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///data/cache/',
  deleteAsync: async (uri: string) => { mockFiles.delete(uri); },
  readDirectoryAsync: async (folder: string) => {
    const names = [...mockFiles.keys()].filter((uri) => uri.startsWith(folder)).map((uri) => uri.slice(folder.length));
    if (names.length === 0) throw new Error('no such folder');
    return names;
  },
  getInfoAsync: async (uri: string) => (mockFiles.has(uri) ? { exists: true, modificationTime: mockFiles.get(uri) } : { exists: false }),
}));

import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';
import { VoiceRecorderSheet } from '../voice/VoiceRecorderSheet.tsx';
import { holdRecording, sweepRecordings } from '../voice/recordingFiles.ts';

const signIn = (id: string) => { seedObservedOwnerSession(id, 'session'); setDiscoveryViewerFromSession(id); };
const press = (label: string) => act(async () => { fireEvent.press(screen.getByLabelText(label)); });
const UPLOADED = { ok: true, data: { url: 'u', mimeType: 'audio/mp4', sizeBytes: 9 } };
const upload = jest.fn(), send = jest.fn();
let alert: jest.SpyInstance;
let made = 0;

beforeEach(() => {
  mockFiles.clear();
  signIn(`me-${(made += 1)}`);
  upload.mockReset().mockResolvedValue(UPLOADED);
  send.mockReset().mockResolvedValue({ ok: true, data: { id: 'm' } });
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => { alert.mockRestore(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); });

/** Records in a sheet of its own. The file is there from the moment the microphone starts. */
async function record({ millis = 4000, folder = 'AV/', stop = true, thread = 't' } = {}) {
  const uri = `${CACHE}${folder}recording-${(made += 1)}.m4a`;
  let tick!: (status: unknown) => void;
  const recorder = { stopAndUnloadAsync: async () => null, getURI: () => uri, setProgressUpdateInterval() {}, setOnRecordingStatusUpdate(cb: typeof tick) { tick = cb; } };
  const sheet = (visible = true) => <VoiceRecorderSheet visible={visible} threadId={thread} encrypted={false} onClose={() => {}} upload={upload} send={send}
    createRecorder={async () => { mockFiles.set(uri, 1); return { ok: true, recorder }; }} />;
  const view = await render(sheet());
  await press('Start recording');
  await act(async () => { tick({ durationMillis: millis, metering: -20 }); });
  if (stop) await press('Stop recording');
  expect(mockFiles.has(uri)).toBe(true); // CONTROL
  return { view, sheet, uri, close: () => view.rerender(sheet(false)), open: () => view.rerender(sheet()), there: () => mockFiles.has(uri) };
}
const heldUpload = () => { let end!: (v: unknown) => void; upload.mockReturnValueOnce(new Promise((resolve) => { end = resolve; })); return (v: unknown) => act(async () => { end(v); }); };

it.each(['AV/', 'Audio/'])('Discard deletes exactly this file (%s)', async (folder) => {
  mockFiles.set(`${CACHE}${folder}recording-other.m4a`, 1); mockFiles.set(`${CACHE}photo.jpg`, 1);
  const { there } = await record({ folder });
  await press('Discard recording');
  expect(there()).toBe(false);
  expect([...mockFiles.keys()]).toEqual([`${CACHE}${folder}recording-other.m4a`, `${CACHE}photo.jpg`]);
});

it('one that is too short goes, and so does one that is closed away, while it records or after', async () => {
  const short = await record({ millis: 200 });
  await press('Send voice message');
  expect(short.there()).toBe(false);
  await short.view.unmount();
  for (const stop of [true, false]) {
    const it = await record({ stop });
    await it.close();
    await act(async () => {});
    expect(it.there()).toBe(false);
    await it.view.unmount();
  }
});

it('so does one whose sheet is closed while the microphone starts, or while the recording is being saved', async () => {
  for (const when of ['starts', 'saves'] as const) {
    const uri = `${CACHE}AV/recording-${(made += 1)}.m4a`;
    let goOn!: () => void;
    const wait = () => new Promise<void>((resolve) => { goOn = resolve; });
    const recorder = { stopAndUnloadAsync: async () => { if (when === 'saves') await wait(); return null; }, getURI: () => uri, setProgressUpdateInterval() {}, setOnRecordingStatusUpdate() {} };
    const sheet = (visible: boolean) => <VoiceRecorderSheet visible={visible} threadId="t" encrypted={false} onClose={() => {}} upload={upload} send={send}
      createRecorder={async () => { mockFiles.set(uri, 1); if (when === 'starts') await wait(); return { ok: true, recorder }; }} />;
    const view = await render(sheet(true));
    await press('Start recording');
    if (when === 'saves') await press('Stop recording');
    await view.rerender(sheet(false));
    expect(mockFiles.has(uri)).toBe(true); // CONTROL: the recorder still has it
    await act(async () => { goOn(); });
    await act(async () => {});
    expect([when, mockFiles.has(uri)]).toEqual([when, false]);
    await view.unmount();
  }
});

it('a sent one goes, but only when the answer is there', async () => {
  const { close, there } = await record();
  const end = heldUpload();
  await press('Send voice message');
  await close();
  expect(there()).toBe(true); // it is being uploaded
  await end(UPLOADED);
  expect(send).toHaveBeenCalledTimes(1);
  expect(there()).toBe(false);
});

it('one that is not confirmed, or was not sent, keeps its file until it is discarded or sent', async () => {
  for (const why of [{ ok: false, error: 'network', unconfirmed: true }, { ok: false, error: '429', message: 'Slow down.' }]) {
    for (const how of ['Discard recording', 'Send voice message']) {
      const it = await record();
      const end = heldUpload();
      await press('Send voice message');
      await it.close();
      send.mockResolvedValueOnce(why);
      await end(UPLOADED);
      await it.open(); await it.close();
      expect(it.there()).toBe(true);
      await it.open();
      await press(how);
      await it.close();
      expect(it.there()).toBe(false);
      await it.view.unmount();
    }
  }
});

it('a change of login deletes what waited, and what is still being uploaded as soon as that has ended', async () => {
  const waiting = await record();
  send.mockResolvedValueOnce({ ok: false, error: 'network', unconfirmed: true });
  await press('Send voice message');
  await waiting.view.unmount();
  const running = await record({ thread: 'another chat' });
  const end = heldUpload();
  await press('Send voice message');
  await running.view.unmount();
  expect([waiting.there(), running.there()]).toEqual([true, true]);
  await act(async () => { signIn('somebody-else'); });
  expect([waiting.there(), running.there()]).toEqual([false, true]);
  await end({ ok: false, error: 'cancelled' });
  expect(running.there()).toBe(false);
});

it('one place that lets go twice does not take the file from another one; what is no recording is never deleted', async () => {
  const uri = `${CACHE}AV/recording-two.m4a`;
  mockFiles.set(uri, 1);
  const one = holdRecording(uri), other = holdRecording(uri);
  one(); one();
  await act(async () => {});
  expect(mockFiles.has(uri)).toBe(true);
  other();
  await act(async () => {});
  expect(mockFiles.has(uri)).toBe(false);
  const others = [`${CACHE}AV/song.m4a`, `${CACHE}AV/../photo.jpg`, `${CACHE}AV/recording-1/../../photo.jpg`, `${CACHE}recording-1.m4a`, 'file:///data/files/AV/recording-1.m4a'];
  for (const path of others) { mockFiles.set(path, 1); holdRecording(path)(); }
  await act(async () => {});
  expect([...mockFiles.keys()]).toEqual(others);
});

it('the start of the app removes older recordings, and nothing else', async () => {
  const start = 1_000_000;
  const inUse = `${CACHE}AV/recording-in-use.m4a`;
  for (const [path, at] of [['AV/recording-old.m4a', 10], ['Audio/recording-old2.m4a', 10], ['AV/recording-in-use.m4a', 10], ['AV/recording-new.m4a', 2000], ['AV/keep.txt', 10], ['photo.jpg', 10]] as const) mockFiles.set(CACHE + path, at);
  const letGo = holdRecording(inUse);
  await sweepRecordings(start);
  expect([...mockFiles.keys()].map((uri) => uri.slice(CACHE.length))).toEqual(['AV/recording-in-use.m4a', 'AV/recording-new.m4a', 'AV/keep.txt', 'photo.jpg']);
  letGo();
  mockFiles.clear();
  await sweepRecordings(start); // CONTROL: no folders, no error
});

// A component test cannot mount the root layout (rootLayout.sheetPresentation.component.test.ts), so this reads it.
it('the root layout does that once, at the start', () => {
  const layout = readFileSync(join(__dirname, '../../../../app/_layout.tsx'), 'utf8');
  const setup = /function PlaybackAudioModeSetup\(\) \{\n\s*useEffect\(\(\) => \{(.*?)\}, \[\]\);/.exec(layout)?.[1];
  expect(setup).toContain('void sweepRecordings(Date.now());');
  expect(layout).toContain('<PlaybackAudioModeSetup />');
});
