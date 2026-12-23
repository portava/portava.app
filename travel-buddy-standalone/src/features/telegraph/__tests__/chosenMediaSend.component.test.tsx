/**
 * A photo or video from the message field whose answer was lost was told as
 * "Failed to send" with the words of an earlier text, and Send made a second
 * message. The real hook and the real request; network and login are synthetic.
 */
import '../../../services/__tests__/configuredSupabaseEnvFixture.ts';
import { act, renderHook } from '@testing-library/react-native';

// NOTE: intentional SDK transport stub: it records the listeners that observedOwnerSessionFixture signs in with.
jest.mock('@supabase/supabase-js', () => {
  const listeners = new Set();
  return { ...jest.requireActual('@supabase/supabase-js'), createClient: () => ({ auth: {
    listeners, getSession: jest.fn(), refreshSession: jest.fn(),
    onAuthStateChange: (listener: unknown) => { listeners.add(listener); return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } }; },
  } }) };
});
jest.mock('../../../services/apiToken.ts', () => ({ ...jest.requireActual('../../../services/apiToken.ts'), freshToken: async () => 'token' }));

// NOTE: intentional stubs of the transfer and the phone's photo library; the picker and its state are the real ones.
const mockTransfer = jest.fn();
jest.mock('../../../services/media.ts', () => ({ ...jest.requireActual('../../../services/media.ts'), uploadMediaResumable: (...args: unknown[]) => mockTransfer(...args) }));
const mockLibrary = jest.fn();
jest.mock('expo-image-picker', () => ({ ...jest.requireActual('expo-image-picker'),
  requestMediaLibraryPermissionsAsync: async () => ({ granted: true }), launchImageLibraryAsync: () => mockLibrary() }));
jest.mock('../../../lib/media/normalizeUpload.ts', () => ({ ...jest.requireActual('../../../lib/media/normalizeUpload.ts'), normalizeForUpload: async (asset: unknown) => asset }));

import { Alert } from 'react-native';
import { useMessageMediaPicker, type MediaUploadResult, type PendingMediaAttachment } from '../../../hooks/useMessageMediaPicker.ts';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';
import { useChosenMediaSend, type ChosenMediaSend } from '../media/useChosenMediaSend.ts';

const LOST = { ok: false, why: { state: 'unconfirmed', title: 'Not confirmed', message: 'We could not confirm it. Look in the chat before sending again.' } };
const file = (localUri: string, mediaType: 'image' | 'video' = 'image'): PendingMediaAttachment => ({ localUri, mediaType, mimeType: 'image/jpeg' });
const stored = (url: string, mediaType: 'image' | 'video' = 'image'): MediaUploadResult => ({ url, mediaType, thumbnailUrl: null, durationSeconds: null });
const answer = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body }) as Response;
const request = jest.fn();
const saved = { fetch: global.fetch, base: process.env.EXPO_PUBLIC_API_BASE_URL };
const signIn = (id: string) => { seedObservedOwnerSession(id, 'session'); setDiscoveryViewerFromSession(id); };
const bodies = () => request.mock.calls.map(([, init]) => JSON.parse(init.body));
const ids = () => bodies().map((body) => body.clientId);

beforeEach(() => { process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test'; global.fetch = request as never; signIn('me'); });
afterEach(() => { request.mockReset(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); jest.useRealTimers(); });
afterAll(() => { global.fetch = saved.fetch; if (saved.base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = saved.base; });

type Field = Parameters<typeof useChosenMediaSend>[0];
async function field(first: Partial<Field> = {}) {
  let now: Field = { media: file('a.jpg'), uploadResult: stored('post-media/me/a.jpg'), upload: jest.fn(async () => null), onItsWay: { current: null }, ...first };
  const view = await renderHook((props: Field) => useChosenMediaSend(props), { initialProps: now });
  return {
    view,
    set: async (next: Partial<Field>) => { now = { ...now, ...next }; await view.rerender(now); },
    send: async (caption = '', thread = 't') => {
      let result: ChosenMediaSend | null = null;
      await act(async () => { result = await view.result.current.send(thread, caption); });
      return result as ChosenMediaSend | null;
    },
  };
}

it.each([
  ['a lost connection', () => request.mockRejectedValueOnce(new Error('Network request failed'))],
  ['a broken connection', () => request.mockRejectedValueOnce(new Error('socket hang up'))],
  ['408', () => request.mockResolvedValueOnce(answer(408, {}))],
  ['500', () => request.mockResolvedValueOnce(answer(500, { error: 'db_error', message: 'Insert failed' }))],
  ['504 without words', () => request.mockResolvedValueOnce(answer(504, null))],
  ['an answer that breaks off', () => request.mockResolvedValueOnce({ ok: true, status: 201, json: async () => { throw new Error('Unexpected end'); } })],
])('%s: not confirmed, and the same file keeps its id until the server confirms it', async (_, fail) => {
  const { send } = await field();
  fail();
  expect(await send('Look')).toEqual(LOST);
  request.mockResolvedValue(answer(200, { id: 'm' }));
  expect(await send('Look')).toEqual({ ok: true });
  expect(bodies()[1]).toEqual(bodies()[0]);
  expect(ids()[0]).toMatch(/^[A-Za-z0-9._:-]{8,64}$/);
  await send('Look');
  expect(ids()[2]).not.toBe(ids()[0]); // confirmed: once more is a new message
});

it('no answer at all: after half a minute that is said, and the field is free again', async () => {
  const { view, send } = await field();
  jest.useFakeTimers();
  request.mockImplementation(() => new Promise(() => {}));
  let result: unknown;
  await act(async () => { void view.result.current.send('t', '').then((r) => { result = r; }); });
  await act(async () => { await jest.advanceTimersByTimeAsync(29_000); });
  expect([result, view.result.current.sending]).toEqual([undefined, true]);
  await act(async () => { await jest.advanceTimersByTimeAsync(1_500); });
  expect([result, view.result.current.sending]).toEqual([LOST, false]);
  jest.useRealTimers();
  request.mockReset().mockResolvedValue(answer(200, { id: 'm' }));
  expect(await send()).toEqual({ ok: true });
});

it('a refused repetition stays not confirmed; changed words with the file keep the id', async () => {
  const { send } = await field();
  request.mockRejectedValueOnce(new Error('Network request failed'));
  await send('Look');
  request.mockResolvedValueOnce(answer(409, { error: 'conflict', message: 'Something else was sent.' }));
  expect(await send('Look here')).toEqual(LOST);
  expect(ids()[1]).toBe(ids()[0]);
});

it('a file chosen anew, or another chat, is a new message', async () => {
  const { send, set } = await field();
  request.mockRejectedValue(new Error('Network request failed'));
  await send();
  await set({ media: file('a.jpg'), uploadResult: stored('post-media/me/b.jpg') });
  await send(); await send('', 't2');
  expect(new Set(ids()).size).toBe(3);
});

it('CONTROL: a decided no is told as such with the server\'s reason, and the next try is new', async () => {
  const { send } = await field({ uploadResult: stored('post-media/me/a.mp4', 'video') });
  request.mockResolvedValueOnce(answer(403, { error: 'forbidden', message: 'You cannot write here.' }));
  expect(await send()).toEqual({ ok: false, why: { state: 'failed', title: 'Video not sent', message: 'You cannot write here.' } });
  request.mockResolvedValueOnce(answer(503, { error: 'degraded_unavailable' }));
  expect(await send()).toEqual({ ok: false, why: { state: 'failed', title: 'Video not sent', message: 'Please try again.' } });
  expect(new Set(ids()).size).toBe(2);
});

it('one that was removed from the chat meanwhile: nothing was sent now, and the next one is new', async () => {
  const { send } = await field();
  request.mockRejectedValueOnce(new Error('Network request failed'));
  await send();
  request.mockResolvedValue(answer(200, { id: 'm', deleted: true, body: null, mediaUrl: null }));
  expect(await send()).toEqual({ ok: false, why: { state: 'refused', title: 'Photo not sent',
    message: 'This photo was sent here before and then removed from the chat, so nothing was sent now. To send it as a new message, press Send again.' } });
  await send();
  const [a, b, c] = ids();
  expect([b === a, c === a]).toEqual([true, false]);
});

it('two presses are one upload and one message; an upload that ends without a file says nothing', async () => {
  let finish!: (value: MediaUploadResult | null) => void;
  const upload = jest.fn(() => new Promise<MediaUploadResult | null>((done) => { finish = done; }));
  const { view, set, send } = await field({ uploadResult: null, upload });
  request.mockResolvedValue(answer(201, { id: 'm' }));
  let both!: Promise<unknown[]>;
  await act(async () => { both = Promise.all([view.result.current.send('t', ''), view.result.current.send('t', '')]); });
  expect([upload.mock.calls.length, view.result.current.sending]).toEqual([1, true]);
  await act(async () => { finish(stored('post-media/me/a.jpg')); });
  expect(await both).toEqual([{ ok: true }, null]);
  expect(request).toHaveBeenCalledTimes(1);

  await set({ upload: jest.fn(async () => null) });
  expect(await send()).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
});

it('a file taken out of the field during its upload holds nothing up', async () => {
  const { view, set } = await field({ uploadResult: null, upload: () => new Promise(() => {}) });
  await act(async () => { void view.result.current.send('t', ''); });
  expect(view.result.current.sending).toBe(true);
  await set({ media: null });
  expect(view.result.current.sending).toBe(false);
});

it('somebody else who signed in is told nothing, and sends nothing of it', async () => {
  let finish!: (value: MediaUploadResult) => void;
  const { view } = await field({ uploadResult: null, upload: () => new Promise((done) => { finish = done; }) });
  let result: unknown;
  await act(async () => { void view.result.current.send('t', '').then((r) => { result = r; }); });
  await act(async () => { signIn('other'); finish(stored('post-media/me/a.jpg')); });
  expect(result).toEqual({ ok: false, why: { state: 'ended' } });
  expect(request).not.toHaveBeenCalled();
});

describe('a file taken out of the field, and another one chosen', () => {
  type Finish = (result: unknown) => void;
  let uploads: Array<{ name: string; finish: Finish; cancelled: () => boolean }>;
  beforeEach(() => {
    uploads = [];
    mockTransfer.mockReset().mockImplementation((media: { uri: string }, _id, _opts, _progress, cancelled) => new Promise((finish) => { uploads.push({ name: media.uri, finish, cancelled }); }));
  });
  /** The two hooks as the message field of both chats joins them. */
  async function chat() {
    const { result } = await renderHook(() => { const picker = useMessageMediaPicker(); return { picker, media: useChosenMediaSend(picker) }; });
    const view = { get picker() { return result.current.picker; }, get sending() { return result.current.media.sending; } };
    return {
      view,
      choose: async (uri: string, type: 'image' | 'video' = 'image') => {
        mockLibrary.mockResolvedValueOnce({ canceled: false, assets: [{ uri, type, mimeType: type === 'video' ? 'video/mp4' : 'image/jpeg', fileSize: 9, width: 1, height: 1, duration: type === 'video' ? 5000 : null }] });
        await act(async () => { await (type === 'video' ? result.current.picker.pickVideo() : result.current.picker.pickFromLibrary()); });
      },
      remove: () => act(async () => { result.current.picker.clearMedia(); }),
      press: async () => {
        const said: { answer?: ChosenMediaSend | null } = {};
        await act(async () => { void result.current.media.send('t', '').then((answer) => { said.answer = answer; }); });
        return said;
      },
      finish: (n: number) => act(async () => { uploads[n]!.finish({ ok: true, url: `post-media/me/${uploads[n]!.name}`, mediaType: 'image/jpeg', thumbnailUrl: null }); }),
    };
  }
  const posted = () => bodies().map((body) => body.mediaUrl);

  it('during the upload: only the file chosen instead is sent, whichever upload ends first', async () => {
    for (const order of [[0, 1], [1, 0]]) {
      uploads = []; request.mockReset().mockResolvedValue(answer(201, { id: 'm' }));
      const { view, choose, remove, press, finish } = await chat();
      await choose('a.jpg'); const a = await press();
      await remove(); await choose('b.jpg'); const b = await press();
      expect(uploads.map((u) => [u.name, u.cancelled()])).toEqual([['a.jpg', true], ['b.jpg', false]]);
      for (const n of order) await finish(n);
      expect(posted()).toEqual(['post-media/me/b.jpg']);
      expect([a.answer, b.answer]).toEqual([null, { ok: true }]);
      expect(view.picker.media?.localUri).toBe('b.jpg'); // the screen clears it, because B is what was sent
    }
  });

  it('during the upload, and the other one is not sent yet: it stays as it was chosen', async () => {
    const { view, choose, remove, press, finish } = await chat();
    await choose('a.jpg'); await press();
    await remove(); await choose('b.jpg');
    await finish(0);
    expect(request).not.toHaveBeenCalled();
    expect([view.picker.media?.localUri, view.picker.state, view.picker.uploadResult]).toEqual(['b.jpg', 'previewing', null]);
  });

  it.each([
    ['it arrived', () => answer(201, { id: 'm' }), { ok: true, removed: { title: 'The photo was sent', message: 'You removed this photo while it was being sent, but it had already gone out and is in the chat. To take it back, delete the message there.' } }],
    ['nobody knows', () => answer(504, null), { ok: false, why: { ...LOST.why, message: 'You removed this photo while it was being sent, and we could not confirm whether it arrived. Look in the chat.' } }],
    ['it was refused', () => answer(403, { error: 'forbidden' }), null],
  ])('after the message had gone out, %s: that is said, and the other file stays', async (_what, end, said) => {
    const { view, choose, remove, press, finish } = await chat();
    let give!: (value: Response) => void;
    request.mockReturnValueOnce(new Promise<Response>((done) => { give = done; }));
    await choose('a.jpg'); const a = await press(); await finish(0);
    expect(posted()).toEqual(['post-media/me/a.jpg']); // CONTROL: on its way
    await remove(); await choose('b.jpg');
    await act(async () => { give(end()); });
    expect(a.answer).toEqual(said);
    expect(view.picker.media?.localUri).toBe('b.jpg');
    request.mockResolvedValue(answer(201, { id: 'm2' }));
    const b = await press(); await finish(1);
    expect(b.answer).toEqual({ ok: true });
    expect(new Set(ids()).size).toBe(2);
  });

  it('chosen while the first one is still in the field: that is said before the library opens', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const { view, choose } = await chat();
    await choose('a.jpg');
    mockLibrary.mockClear();
    await act(async () => { await view.picker.pickVideo(); await view.picker.pickFromLibrary(); await view.picker.pickFromCamera(); });
    expect(mockLibrary).not.toHaveBeenCalled();
    expect(alert.mock.calls).toEqual(Array(3).fill(['One file at a time', 'Remove the attached photo or video first, then choose another one.']));
    expect(view.picker.media?.localUri).toBe('a.jpg');
    alert.mockRestore();
  });

  it.each([['image', 'photo'], ['video', 'video']] as const)('chosen while the %s is being uploaded or sent: nobody is told to remove it, and it arrives', async (type, what) => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const { view, choose, press, finish } = await chat();
    let give!: (value: Response) => void;
    request.mockReturnValueOnce(new Promise<Response>((done) => { give = done; }));
    const other = () => act(async () => { await view.picker.pickFromLibrary(); });
    await choose('a.jpg', type); const a = await press();
    await other(); // during the upload
    await finish(0); await other(); // the message is on its way
    expect(alert.mock.calls).toEqual(Array(2).fill(['Still sending', `Your ${what} is still being sent. Choose the next one when it is in the chat.`]));
    await act(async () => { give(answer(504, null)); });
    expect(a.answer).toEqual(LOST);
    await other(); // CONTROL: answered, and still in the field
    expect(alert.mock.calls[2]![0]).toBe('One file at a time');
    alert.mockRestore();
  });

  it('CONTROL: the same file after a failed upload is uploaded again and sent once', async () => {
    const { view, choose, press, finish } = await chat();
    request.mockResolvedValue(answer(201, { id: 'm' }));
    await choose('a.jpg'); await press();
    await act(async () => { uploads[0]!.finish({ ok: false, url: null, mediaType: null, message: 'No connection.' }); });
    expect([view.picker.state, view.picker.uploadError]).toEqual(['failed', 'No connection.']);
    const again = await press(); await finish(1);
    expect(again.answer).toEqual({ ok: true });
    expect(posted()).toEqual(['post-media/me/a.jpg']);
  });
});
