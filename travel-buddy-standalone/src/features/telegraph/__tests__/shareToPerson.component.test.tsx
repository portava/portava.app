/**
 * Sharing to a person or a new chat from the two share sheets, when something
 * comes between: the chat list is older than the chat's encryption, the chat may
 * not be opened, the people search failed once, or the sign-in ran out.
 *
 * The sheets, messaging.ts, the outbox and the send helpers are the real ones.
 * Only the network, the account and the device's encryption are synthetic.
 */
import React from 'react';
import { Alert } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { disposeObservedOwnerSession, seedObservedOwnerSession, observedOwnerAccessToken } from '../../../services/__tests__/observedOwnerSessionFixture.ts';
import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';

// NOTE: intentionally exhaustive — exercise the real observer against a controlled SDK.
jest.mock('../../../lib/supabase.ts', () => require('../../../services/__tests__/observedAuthStub.ts'));
let mockToken = '';
jest.mock('../../../services/apiToken.ts', () => ({ ...jest.requireActual('../../../services/apiToken.ts'), freshToken: async () => mockToken }));
// NOTE: the native encryption module is unavailable in the test renderer.
jest.mock('../../../lib/e2ee/realPort.ts', () => ({ realCryptoPort: {
  isNative: () => true, hasGroupSession: async () => true,
  encryptForThread: async (_thread: string, _user: string, text: string) => `sealed:${text.length}`,
  initGroupAsInitiator: async () => ({ welcomeB64: 'welcome-only' }),
} }));
// NOTE: the native safe-area provider is unavailable in the test renderer.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentional stub — its own suite covers saving a post.
jest.mock('../../../components/PostSaveDestinationPanel.tsx', () => ({ PostSaveDestinationPanel: () => null }));
let mockPermission = { check: async () => true, isCurrent: () => true };
// NOTE: intentional stub — whether the post may be shared is set by each test.
jest.mock('../../../services/posts.ts', () => ({ capturePostShare: () => mockPermission }));
const mockSearch = jest.fn();
// NOTE: intentional stub — the traveler search has its own suite.
jest.mock('../../../services/follows.ts', () => ({ searchUsers: () => mockSearch() }));

import { DiscoveryShareSheet } from '../../../components/DiscoveryShareSheet.tsx';
import { ShareSheet } from '../../../components/ShareSheet.tsx';
import { usePrivateSurfaceKey } from '../../../hooks/usePrivateSurfaceKey.ts';

const ID = '00000000-0000-4000-8000-000000000001';
const SEARCH = 'Search chats or find someone…';
const bob = { id: 'bob', username: 'bob', displayName: 'Bob', avatarUrl: null };
const NOTHING_SENT = ['Could not send', 'Nothing was sent. Please try again.'];
type Sheet = 'a place' | 'a post';
const both = [['a place'], ['a post']] as [Sheet][];

type Answer = { status: number; json: unknown };
const answer = (json: unknown, status = 200): Answer => ({ status, json });
/** What each request of the person's phone gets; a test replaces the ones it is about. */
let routes: Record<string, () => Answer | Promise<Answer>>;
let requests: { path: string; body: any }[];
let encrypted: boolean; // what the server knows about Bob's chat
const originalOrigin = process.env.EXPO_PUBLIC_API_BASE_URL;
const originalFetch = global.fetch;
let alert: jest.SpyInstance;
const said = () => alert.mock.calls.map((call) => call.slice(0, 2));
const sent = () => requests.filter(({ path, body }) => path === '/api/threads/dm/messages' && body.subtype !== 'e2ee_welcome').map(({ body }) => body);
const asked = () => requests.filter(({ path }) => path.endsWith('/capabilities'));
const chat = (last: { body: string; subtype: string | null } | null = null, isE2ee = encrypted) => ({
  id: 'dm', title: "Bob's chat", threadType: 'direct', otherMembers: [], unreadCount: 0, isE2ee, lastMessagePreview: last,
});

beforeEach(async () => {
  await AsyncStorage.clear();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  mockToken = observedOwnerAccessToken('me', 's');
  setDiscoveryViewerFromSession('me'); seedObservedOwnerSession('me', 's');
  mockPermission = { check: async () => true, isCurrent: () => true };
  mockSearch.mockReset().mockResolvedValue({ ok: true, data: [bob] });
  encrypted = false; requests = [];
  routes = {
    '/api/me/threads': () => answer({ threads: [chat()] }),
    '/api/users/bob/open-thread': () => answer({ threadId: 'dm', created: false }),
    '/api/threads/dm/capabilities': () => answer({ capabilities: {}, conversation: { isE2ee: encrypted } }),
    '/api/threads/dm/e2ee': () => { encrypted = true; return answer({ ok: true }); },
    '/api/threads/dm/messages': () => answer({ id: 'm1' }, 201),
  };
  global.fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
    const path = new URL(String(url)).pathname;
    requests.push({ path, body: init.body ? JSON.parse(String(init.body)) : null });
    const { status, json } = await (path.endsWith('/key-packages/consume') ? answer({ keyPackageB64: 'k', deviceId: 'd' }) : routes[path]!());
    return { ok: status < 300, status, headers: { get: () => null }, json: async () => json };
  }) as unknown as typeof fetch;
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});
afterEach(() => {
  alert.mockRestore(); global.fetch = originalFetch;
  disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null);
  if (originalOrigin === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = originalOrigin;
});

async function open(sheet: Sheet) {
  if (sheet === 'a place') await render(<DiscoveryShareSheet visible onClose={jest.fn()} item={{ sourceId: `db/${ID}`, sourceType: 'place', title: 'Quiet bay', category: 'beach', city: 'Cebu' }} />);
  else { await render(<ShareSheet visible postId={ID} onClose={jest.fn()} />); await fireEvent.press(screen.getByText('Send in a chat')); }
}
const type = (text: string) => fireEvent.changeText(screen.getByPlaceholderText(SEARCH), text);
// Not awaited: a press ends only when the send has ended.
const pressBob = async () => { void fireEvent.press(await screen.findByText('@bob')); };
const pressSend = (sheet: Sheet) => { void fireEvent.press(sheet === 'a place' ? screen.getByRole('button', { name: /send/i }) : screen.getByText('Send')); };
const times = (count: number) => waitFor(() => expect(alert).toHaveBeenCalledTimes(count));

describe('the chat list was loaded while a new chat was being encrypted', () => {
  function onlyEncrypted() {
    expect(sent()).toEqual([expect.objectContaining({ ciphertext: expect.stringMatching(/^sealed:/) })]);
    expect(sent()[0]).not.toHaveProperty('body');
  }

  /** The place sheet loads its list again after a mute, so also while Bob's new chat is being encrypted. */
  async function muteWhileEncrypting() {
    let marked!: () => void;
    const list = routes['/api/me/threads']!;
    routes['/api/me/threads'] = () => { routes['/api/me/threads'] = list; return answer({ threads: [] }); };
    routes['/api/users/bob/open-thread'] = () => answer({ threadId: 'dm', created: true }, 201);
    routes['/api/threads/dm/e2ee'] = () => new Promise((resolve) => { marked = () => { encrypted = true; resolve(answer({ ok: true })); }; });
    await open('a place');
    await type('bob');
    await pressBob();
    await waitFor(() => expect(marked).toBeDefined());
    await act(async () => { invalidateDiscoveryCaches(); });
    await screen.findByText("Bob's chat");
    await act(async () => { marked(); });
    await times(1);
    expect(said()).toEqual([NOTHING_SENT]);
    routes['/api/users/bob/open-thread'] = () => answer({ threadId: 'dm', created: false });
  }

  it.each([['the person', pressBob], ['that chat', async () => { await fireEvent.press(screen.getByText("Bob's chat")); pressSend('a place'); }]])(
    'after a mute during the opening, a second try with %s sends nothing in the clear', async (_name, again) => {
      await muteWhileEncrypting();
      await again();
      await times(2);
      expect(said()[1]![0]).toBe('Sent!');
      onlyEncrypted();
    });

  // The other person's phone can have made the chat, so this phone need not know that it is new.
  it.each(both.flatMap(([sheet]) => [[sheet, 'empty', null], [sheet, 'only the key exchange', { body: 'welcome-only', subtype: 'e2ee_welcome' }]] as const))(
    '%s: a listed new chat (%s) is asked about, chosen as a chat or as a person', async (sheet, _name, last) => {
      routes['/api/me/threads'] = () => answer({ threads: [chat(last, false)] });
      encrypted = true;
      await open(sheet);
      await fireEvent.press(await screen.findByText("Bob's chat"));
      pressSend(sheet);
      await times(1);
      onlyEncrypted();
      requests = [];
      await screen.unmount();
      await open(sheet);
      await screen.findByText("Bob's chat");
      await type('bob');
      await pressBob();
      await times(2);
      onlyEncrypted();
    });

  it.each(both)('CONTROL: %s: a chat with messages is not asked about, so it can be sent to offline', async (sheet) => {
    routes['/api/me/threads'] = () => answer({ threads: [chat({ body: 'hello', subtype: null })] });
    routes['/api/threads/dm/messages'] = () => { throw new TypeError('Network request failed'); };
    await open(sheet);
    await fireEvent.press(await screen.findByText("Bob's chat"));
    pressSend(sheet);
    await times(1);
    expect(asked()).toEqual([]);
    expect(said()[0]![0]).toBe('Not sent yet');
  });
});

describe('the page with the sheet is built anew while the share is on its way', () => {
  /** As Watch and the post page: an unfollow, block or mute gives the page a new key, and its sheet is closed then. */
  let shows = true;
  function Page({ sheet }: { sheet: Sheet }) {
    const [visible] = React.useState(shows);
    shows = false;
    return sheet === 'a place' ? <DiscoveryShareSheet visible={visible} onClose={closed} item={{ sourceId: `db/${ID}`, sourceType: 'place', title: 'Quiet bay', category: 'beach', city: 'Cebu' }} />
      : <ShareSheet visible={visible} postId={ID} onClose={closed} onShareSuccess={counted} />;
  }
  function KeyedPage(props: { sheet: Sheet }) { return <Page key={usePrivateSurfaceKey()} {...props} />; }
  const closed = jest.fn(), counted = jest.fn();
  const mute = () => act(async () => { invalidateDiscoveryCaches(); });
  /** Holds the answer to a request until the returned function is called. */
  function hold(path: string) {
    const right = routes[path]!; let go!: () => void;
    routes[path] = () => new Promise((resolve) => { go = () => resolve(right()); });
    return async () => { await act(async () => { go(); }); };
  }
  async function openPage(sheet: Sheet) {
    shows = true; closed.mockClear(); counted.mockClear();
    await render(<KeyedPage sheet={sheet} />);
    if (sheet === 'a post') await fireEvent.press(screen.getByText('Send in a chat'));
  }
  const gone = () => expect(screen.queryByPlaceholderText(SEARCH)).toBeNull();

  it.each(both)('%s: what was sent is told', async (sheet) => {
    const go = hold('/api/threads/dm/messages');
    await openPage(sheet);
    await type('bob');
    await pressBob();
    await waitFor(() => expect(sent()).toHaveLength(1));
    await mute();
    gone();
    await go();
    await times(1);
    expect(said()[0]![0]).toBe('Sent!');
    expect(counted.mock.calls).toEqual(sheet === 'a post' ? [['dm']] : []);
    expect(closed).not.toHaveBeenCalled(); // the sheet of the new page is another one
  });

  it.each(both)('%s: that nothing was sent is told, when it stopped before', async (sheet) => {
    const go = hold('/api/users/bob/open-thread');
    await openPage(sheet);
    await type('bob');
    await pressBob();
    await waitFor(() => expect(requests.some(({ path }) => path.endsWith('/open-thread'))).toBe(true));
    await mute();
    gone();
    await go();
    await times(1);
    expect(said()).toEqual([NOTHING_SENT]);
    expect(sent()).toEqual([]);
  });

  it.each(both)('%s: another account hears nothing of it', async (sheet) => {
    const go = hold('/api/threads/dm/messages');
    await openPage(sheet);
    await type('bob');
    await pressBob();
    await waitFor(() => expect(sent()).toHaveLength(1));
    await act(async () => { setDiscoveryViewerFromSession('other'); seedObservedOwnerSession('other', 'o'); });
    await go();
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(said().filter(([title]) => title === 'Sent!')).toEqual([]);
  });
});

describe('no chat with the person may be opened', () => {
  const REQUEST_FIRST = 'This user requires a message request first. Use POST /api/users/:userId/message-request.';
  async function refused(sheet: Sheet, result: Answer) {
    routes['/api/users/bob/open-thread'] = () => result;
    await open(sheet);
    await type('bob');
    await pressBob();
    await times(1);
    expect(sent()).toEqual([]);
    return said()[0]![1] as string;
  }

  it.each(both)("%s: the app's own words name the way, without an API path or another try", async (sheet) => {
    const words = await refused(sheet, answer({ error: 'forbidden', message: REQUEST_FIRST }, 403));
    expect(words).toContain('You can send one from their profile.');
    expect(words).not.toMatch(/api|post|try again/i);
  });

  it.each(both)('%s: a block reads like every other no', async (sheet) => {
    const words = await refused(sheet, answer({ error: 'forbidden', message: 'Cannot open this conversation' }, 403));
    // Not "no direct messages": an old chat that is not in the list may still be open to both.
    expect(words).toBe("You can't start a new chat with this person, so nothing was sent. If you already have a chat with them, use that one.");
  });

  const listed = (over: object = {}) => ({ ...chat({ body: 'hello', subtype: null }), title: null, otherMembers: [{ id: 'bob', name: 'Bob', handle: 'bob', avatarUrl: null }], ...over });

  it.each(both.flatMap(([sheet]) => [[sheet, REQUEST_FIRST], [sheet, 'Cannot message this user']] as [Sheet, string][]))(
    '%s: a chat with the person that is in the list is named as the way (%s), and it works', async (sheet, message) => {
      routes['/api/me/threads'] = () => answer({ threads: [listed()] });
      const words = await refused(sheet, answer({ error: 'forbidden', message }, 403));
      expect(words).toMatch(/^Nothing was sent\. You already have a chat with this person: choose it in the list\./);
      expect(words).not.toMatch(/request|can't/i);
      await type('');
      await fireEvent.press(await screen.findByText('Bob'));
      pressSend(sheet);
      await times(2);
      expect(said()[1]![0]).toBe('Sent!');
      expect(sent()).toHaveLength(1);
    });

  it.each(both.flatMap(([sheet]) => [
    [sheet, 'a group with that person', { threadType: 'group' }],
    [sheet, "an event's chat", { title: 'Beach day' }],
    [sheet, 'a chat with somebody else', { otherMembers: [{ id: 'eve', name: 'Eve', handle: 'eve', avatarUrl: null }] }],
  ] as [Sheet, string, object][]))('CONTROL: %s: %s is not the chat with that person', async (sheet, _name, over) => {
    routes['/api/me/threads'] = () => answer({ threads: [listed(over)] });
    const words = await refused(sheet, answer({ error: 'forbidden', message: REQUEST_FIRST }, 403));
    expect(words).toContain('You can send one from their profile. If you already have a chat with them, use that one.');
  });

  it.each(both)('CONTROL: %s: a server that could not check is worth another try', async (sheet) => {
    expect(await refused(sheet, answer({ error: 'degraded_unavailable', message: 'x' }, 503))).toBe('Could not open a chat with this person. Please try again.');
  });
});

it.each(both)('%s: people found after a mute are shown, also when the search before it had failed', async (sheet) => {
  let finish!: (value: Answer) => void;
  routes['/api/threads/dm/messages'] = () => new Promise((resolve) => { finish = resolve; });
  routes['/api/me/threads'] = () => answer({ threads: [chat({ body: 'hello', subtype: null })] });
  mockSearch.mockResolvedValueOnce({ ok: false, data: null });
  await open(sheet);
  await screen.findByText("Bob's chat");
  await type('bob');
  await screen.findByText(/couldn't search people/);
  await fireEvent.press(screen.getByText("Bob's chat"));
  pressSend(sheet);
  await waitFor(() => expect(finish).toBeDefined());
  await act(async () => { invalidateDiscoveryCaches(); });
  await act(async () => { finish(answer({ error: 'invalid_payload', message: 'x' }, 400)); });
  expect(await screen.findByText('@bob')).toBeTruthy();
  expect(screen.queryByText(/couldn't search people/)).toBeNull();
});

describe('a post whose sign-in could not be renewed', () => {
  beforeEach(() => {
    let current = true;
    mockPermission = { check: async () => { current = false; return false; }, isCurrent: () => current };
  });

  it('is said not to be sent to the chosen chat', async () => {
    await open('a post');
    await fireEvent.press(await screen.findByText("Bob's chat"));
    pressSend('a post');
    await times(1);
    expect(said()).toEqual([NOTHING_SENT]);
    expect(sent()).toEqual([]);
  });

  it('is said not to be sent to the person, and no chat is opened', async () => {
    await open('a post');
    await type('bob');
    await pressBob();
    await times(1);
    expect(said()).toEqual([NOTHING_SENT]);
    expect(requests.some(({ path }) => path.endsWith('/open-thread'))).toBe(false);
  });
});
