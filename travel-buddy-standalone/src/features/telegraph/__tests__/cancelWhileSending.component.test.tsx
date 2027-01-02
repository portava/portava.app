/**
 * Cancel pressed while a place, a timed location or a Memory Note is being sent.
 * The sheet closed and the share went out all the same, and nobody said so.
 *
 * The real sheet and the real requests, joined as in app/messages/[id].tsx
 * (threadScreenWiring.component.test.ts holds that); the network and the login
 * are synthetic.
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
      if (prop === 'Modal') return ({ children, visible, onRequestClose }: any) => (visible ? require('react').createElement(target.View, { testID: 'modal', onRequestClose }, children) : null);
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
let mockToken: () => Promise<string | null>;
jest.mock('../../../services/apiToken.ts', () => ({ ...jest.requireActual('../../../services/apiToken.ts'), freshToken: () => mockToken() }));
const mockGif = { id: 'abc', url: 'https://media.giphy.com/media/abc/200w.gif', stillUrl: 'https://media.giphy.com/media/abc/200w_s.gif', title: 'Happy GIF', width: 200, height: 100 };
jest.mock('../gifs/giphyApi.ts', () => ({ ...jest.requireActual('../gifs/giphyApi.ts'), gifProviderKey: () => 'synthetic', searchGifs: async () => ({ ok: true, data: { items: [mockGif], nextOffset: null } }) }));

import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, observedOwnerAccessToken, seedObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';
import { TypedComposePrompt, type TypedComposeKind } from '../composer/TypedComposePrompt.tsx';
import { GifPickerSheet } from '../gifs/GifPickerSheet.tsx';
import { tellOtherShares, tellSentAnyway } from '../kinds/otherShares.ts';
import { sendTypedFromChat } from '../kinds/sendTypedFromChat.ts';
import { tellNotSent } from '../sharing/tellNotSent.ts';
import { showAlert } from '../../../lib/showAlert.ts';

const savedFetch = global.fetch, savedBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const request = jest.fn(), reload = jest.fn();
let alert: jest.SpyInstance, person = 0;
const answer = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body }) as Response;
function held<T>() { let give!: (value: T) => void; const promise = new Promise<T>((resolve) => { give = resolve; }); return { promise, give }; }
const signIn = (id: string) => { const token = observedOwnerAccessToken(id, 'session'); mockToken = async () => token; seedObservedOwnerSession(id, 'session'); setDiscoveryViewerFromSession(id); };
const sentTyped = () => request.mock.calls.filter(([url]) => String(url).endsWith('/typed-messages'));
const deleted = () => request.mock.calls.filter(([, init]) => init?.method === 'DELETE').map(([url]) => url);
const said = () => alert.mock.calls.map((call) => call[0]);
const choose = (call: number, label: string) => act(async () => { alert.mock.calls[call][2].find((b: { text: string }) => b.text === label).onPress?.(); });

beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test'; global.fetch = request as never;
  signIn(`me-${(person += 1)}`);
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => { request.mockReset(); reload.mockReset(); alert.mockRestore(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); });
afterAll(() => { global.fetch = savedFetch; if (savedBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = savedBase; });

function Chat({ opens, encrypted }: { opens: TypedComposeKind; encrypted: boolean | null }) {
  const [kind, setKind] = React.useState<TypedComposeKind | null>(opens);
  return <TypedComposePrompt kind={kind} authorId="me" onCancel={() => setKind(null)} onSubmit={async (what, payload, cancelled) => {
    const res = await sendTypedFromChat('chat', what, payload, encrypted, cancelled);
    if (res.state === 'sent') { if (res.earlier) { showAlert('Already in the chat', res.earlier, [{ text: 'OK', onPress: () => tellOtherShares(res.otherShares, reload, false) }]); return false; } if (res.anyway) tellSentAnyway({ ...res, anyway: res.anyway }, what, payload, reload); else tellOtherShares(res.otherShares, reload); return true; }
    tellNotSent(res, 'chat');
    return res.state === 'ended';
  }} />;
}
async function send(opens: TypedComposeKind, encrypted: boolean | null) {
  await render(<Chat opens={opens} encrypted={encrypted} />);
  await fireEvent.changeText(screen.getByTestId('telegraph-typed-compose-input'), 'An Thuong');
  await act(async () => { void fireEvent.press(screen.getByTestId('telegraph-typed-compose-send')); });
}
const cancel = async () => { await fireEvent.press(screen.getByRole('button', { name: 'Cancel' })); expect(screen.queryByTestId('telegraph-typed-compose')).toBeNull(); };
const KINDS = ['LOCATION_SCOPE', 'LOCATION', 'MEMORY_NOTE'] as const;

it('guards a location draft before Send and preserves the words on Keep writing', async () => {
  await render(<Chat opens="LOCATION" encrypted={false} />);
  const input = () => screen.getByTestId('telegraph-typed-compose-input');
  await fireEvent.changeText(input(), 'Private meeting place');
  await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
  expect(said()).toEqual(['Stop writing?']);
  await choose(0, 'Keep writing');
  expect(input().props.value).toBe('Private meeting place');
  await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
  await choose(1, 'Stop');
  expect(screen.queryByTestId('telegraph-typed-compose')).toBeNull();
  expect(request).not.toHaveBeenCalled();
});

describe('it has not left the phone', () => {
  it.each(KINDS)('%s: cancelled while the chat is asked whether it is encrypted, it is never sent', async (kind) => {
    const asked = held<Response>();
    request.mockImplementation((url) => (String(url).endsWith('/capabilities') ? asked.promise : Promise.resolve(answer(201, { id: 'm' }))));
    await send(kind, null);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    await cancel();
    await act(async () => { asked.give(answer(200, { capabilities: {}, conversation: { isE2ee: false } })); });
    expect(sentTyped()).toEqual([]);
    expect(alert).not.toHaveBeenCalled();
  });

  it.each([['encrypted', answer(200, { capabilities: {}, conversation: { isE2ee: true } })], ['not known', answer(503, {})]])('the chat turns out to be %s after Cancel: nothing is said about a share that was taken back', async (_what, found) => {
    const asked = held<Response>();
    request.mockImplementation(() => asked.promise);
    await send('LOCATION', null);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    await cancel();
    await act(async () => { asked.give(found); });
    expect(sentTyped()).toEqual([]);
    expect(alert).not.toHaveBeenCalled();
  });

  it('cancelled while the login is being renewed for it: never sent either', async () => {
    const token = await mockToken(), renewed = held<string | null>();
    mockToken = () => renewed.promise;
    request.mockResolvedValue(answer(201, { id: 'm' }));
    await send('LOCATION_SCOPE', false);
    await cancel();
    await act(async () => { renewed.give(token); });
    expect(request).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
  });

  it('CONTROL: without Cancel both go out, and nothing is said', async () => {
    request.mockImplementation(async (url) => (String(url).endsWith('/capabilities') ? answer(200, { capabilities: {}, conversation: { isE2ee: false } }) : answer(201, { id: 'm' })));
    await send('LOCATION_SCOPE', null);
    await waitFor(() => expect(screen.queryByTestId('telegraph-typed-compose')).toBeNull());
    expect(sentTyped()).toHaveLength(1);
    expect(alert).not.toHaveBeenCalled();
  });
});

describe('it had left the phone', () => {
  /** Sends, cancels while the answer is awaited, then answers. */
  async function late(kind: TypedComposeKind, status: number, body: unknown) {
    const post = held<Response>();
    request.mockReturnValueOnce(post.promise);
    await send(kind, false);
    await waitFor(() => expect(sentTyped()).toHaveLength(1));
    await cancel();
    await act(async () => { post.give(answer(status, body)); });
  }
  const until = () => new Date(JSON.parse(sentTyped()[0]![1].body).payload.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  it.each([
    ['LOCATION_SCOPE', 'Your location was shared'], ['LOCATION', 'Your location was shared'], ['MEMORY_NOTE', 'Your note was sent'],
  ] as const)('%s: that is said, and it can be taken back', async (kind, title) => {
    await late(kind, 201, { id: 'm1' });
    const ends = kind === 'LOCATION_SCOPE' ? ` It runs until ${until()}.` : '';
    expect(alert.mock.calls.map((call) => call.slice(0, 2))).toEqual([[title, `You cancelled this while it was being sent, but it had already gone out and is in the chat.${ends} Taking it back deletes the message for everyone.`]]);
    expect(deleted()).toEqual([]); // nothing is deleted unasked
    request.mockResolvedValueOnce(answer(200, { id: 'm1', deleted: true }));
    await choose(0, 'Take it back');
    expect(deleted()).toEqual(['https://api.test/api/messages/m1']);
    expect([reload.mock.calls.length, alert.mock.calls.length]).toEqual([1, 1]);
  });

  it('kept: an earlier share that still runs is told after that; taken back: too, without calling the new one shared', async () => {
    const first = { id: 'm0', label: 'My Khe', expiresAt: new Date(Date.now() + 3_600_000).toISOString() };
    for (const [button, start] of [['Keep it', 'Your new share is in the chat. '], ['Take it back', 'An earlier timed location of yours, "My Khe", is still in the chat']] as const) {
      request.mockReset(); alert.mockClear();
      await late('LOCATION_SCOPE', 201, { id: 'm1', otherShares: [first] });
      expect(said()).toEqual(['Your location was shared']);
      request.mockResolvedValueOnce(answer(200, { id: 'm1', deleted: true }));
      await choose(0, button);
      expect(said()).toEqual(['Your location was shared', 'An earlier share still runs']);
      expect(alert.mock.calls[1][1].startsWith(start)).toBe(true);
      await screen.unmount();
    }
  });

  it('it could not be taken back: that is said, with its end', async () => {
    await late('LOCATION_SCOPE', 201, { id: 'm1' });
    request.mockRejectedValueOnce(new Error('Network request failed'));
    await choose(0, 'Take it back');
    expect(alert.mock.calls[1].slice(0, 2)).toEqual(['Not confirmed', `We could not confirm that it was taken back. Look in the chat. It ends by ${until()} at the latest.`]);
  });

  it('nobody knows whether it arrived: that is said', async () => {
    await late('LOCATION_SCOPE', 504, null);
    expect(alert.mock.calls.map((call) => call.slice(0, 2))).toEqual([['Not confirmed', `You cancelled this while it was being sent, and we could not confirm whether it arrived. Look in the chat. If it did, it ends by ${until()} at the latest. You can end it there with "End it".`]]);
  });

  it.each(KINDS)('%s: the same words sent again after Cancel are a message of their own, and taking the first one back leaves it', async (kind) => {
    const chat = new Map<string, string>(), posts = [held<Response>(), held<Response>()]; // like the server: one message for each clientId
    let at = 0;
    request.mockImplementation((url, init) => {
      if (init?.method === 'DELETE') { for (const [id, message] of chat) if (String(url).endsWith(`/${message}`)) chat.delete(id); return Promise.resolve(answer(200, { deleted: true })); }
      const { clientId } = JSON.parse(init.body);
      if (!chat.has(clientId)) chat.set(clientId, `m${chat.size + 1}`);
      const id = chat.get(clientId);
      return posts[at++]!.promise.then(() => answer(201, { id }));
    });
    await send(kind, false);
    await waitFor(() => expect(sentTyped()).toHaveLength(1));
    await cancel();
    await screen.unmount();
    await send(kind, false);
    await waitFor(() => expect(sentTyped()).toHaveLength(2));
    await act(async () => { posts[1]!.give(null as never); });
    expect(alert).not.toHaveBeenCalled();
    await act(async () => { posts[0]!.give(null as never); });
    expect(alert).toHaveBeenCalledTimes(1);
    await choose(0, 'Take it back');
    expect(deleted()).toEqual(['https://api.test/api/messages/m1']);
    expect([...chat.values()]).toEqual(['m2']);
  });

  it('CONTROL: the same words after a lost answer still join the first message, also when that one was cancelled', async () => {
    await late('LOCATION', 504, null);
    await screen.unmount();
    request.mockResolvedValue(answer(201, { id: 'm1' }));
    await send('LOCATION', false);
    await waitFor(() => expect(sentTyped()).toHaveLength(2));
    const [first, second] = sentTyped().map(([, init]) => JSON.parse(init.body).clientId);
    expect(second).toBe(first);
  });

  it('refused by the server: nothing is said, it is as the person wants it', async () => {
    await late('LOCATION', 403, { error: 'forbidden', message: 'You cannot write here.' });
    expect(alert).not.toHaveBeenCalled();
  });

  it('refused because its first try is over: it does not go out a second time', async () => {
    await late('LOCATION_SCOPE', 409, { error: 'conflict', reason: 'share_over' });
    expect(sentTyped()).toHaveLength(1);
    expect(said()).toEqual(['Not confirmed']); // the first one is in the chat
  });

  it('somebody else who signed in is told nothing, and takes nothing back', async () => {
    await late('LOCATION', 201, { id: 'm1' });
    signIn('other');
    await choose(0, 'Take it back');
    expect(deleted()).toEqual([]);
  });
});

it('the GIF picker cannot be closed with the back key either while it sends', async () => {
  const post = held<Response>(), onClose = jest.fn();
  await render(<GifPickerSheet visible threadId="chat" encrypted={false} onClose={onClose} onSent={reload} />);
  const back = () => act(async () => { screen.getByTestId('modal').props.onRequestClose(); });
  await back();
  expect(onClose).toHaveBeenCalledTimes(1); // CONTROL: nothing is being sent
  await fireEvent.press(screen.getByLabelText('Browse popular GIFs'));
  await fireEvent.press(await screen.findByLabelText('Select Happy GIF'));
  request.mockReturnValueOnce(post.promise);
  await act(async () => { void fireEvent.press(screen.getByLabelText('Send selected GIF')); });
  await waitFor(() => expect(sentTyped()).toHaveLength(1));
  await back();
  expect(onClose).toHaveBeenCalledTimes(1);
  await act(async () => { post.give(answer(201, { id: 'm' })); });
  expect([onClose.mock.calls.length, reload.mock.calls.length]).toEqual([2, 1]);
});

describe('the first try had arrived after all', () => {
  const at = '2026-12-23T10:00:00.000Z', clock = new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const words = `The first one had arrived at ${clock} and is in the chat, so nothing new was sent now. To send it once more, press Send again.`;
  const again = () => act(async () => { void fireEvent.press(screen.getByTestId('telegraph-typed-compose-send')); });
  const ids = () => sentTyped().map(([, init]) => JSON.parse(init.body).clientId);

  it.each(['LOCATION', 'MEMORY_NOTE'] as const)('%s: that is said, the words stay, and the next press sends a new message', async (kind) => {
    request.mockRejectedValueOnce(new Error('Network request failed'));
    await send(kind, false);
    await waitFor(() => expect(said()).toEqual(['Not confirmed']));
    request.mockResolvedValueOnce(answer(200, { id: 'm1', createdAt: at, idempotentReplay: true }));
    await again();
    expect(alert.mock.calls[1].slice(0, 2)).toEqual(['Already in the chat', words]);
    expect(screen.getByTestId('telegraph-typed-compose-input').props.value).toBe('An Thuong');
    request.mockResolvedValueOnce(answer(201, { id: 'm2' }));
    await again();
    const [first, repeated, fresh] = ids();
    expect([repeated === first, fresh === first]).toEqual([true, false]);
    expect(screen.queryByTestId('telegraph-typed-compose')).toBeNull();
    expect(alert).toHaveBeenCalledTimes(2);
  });

  it('a timed location: also until when it runs, and then which others run', async () => {
    const ends = new Date(Date.now() + 40 * 60_000).toISOString();
    request.mockResolvedValueOnce(answer(200, { id: 'm1', createdAt: at, idempotentReplay: true, otherShares: [{ id: 'm0', label: 'My Khe', expiresAt: ends }] }));
    await send('LOCATION_SCOPE', false);
    expect(alert.mock.calls[0][1]).toMatch(/^The first one had arrived .* press Send again\. It ends by .+ at the latest\.$/);
    await choose(0, 'OK');
    expect(alert.mock.calls[1][1]).toMatch(/^An earlier timed location of yours, "My Khe", is still in the chat and runs until/);
  });
});
