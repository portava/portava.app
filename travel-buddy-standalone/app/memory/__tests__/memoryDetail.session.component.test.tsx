import React from 'react';
import { Alert, AppState, Share } from 'react-native';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { getMemory } from '../../../src/services/memories.ts';
import MemoryDetailScreen from '../[id].tsx';
import { bumpSocialVersion } from '../../../src/hooks/useSocialVersion.ts';
import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { accountShareAttempts } from '../../../src/features/telegraph/sharing/shareAttempts.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession, observedOwnerAccessToken } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), router: { back: jest.fn(), push: jest.fn() },
  useFocusEffect: (cb: () => void) => require('react').useEffect(cb, [cb]),
  useLocalSearchParams: () => ({ id: mockId }),
}));
// NOTE: intentionally exhaustive — exercise the real observer against a controlled SDK.
jest.mock('../../../src/lib/supabase.ts', () => require('../../../src/services/__tests__/observedAuthStub.ts'));
// NOTE: intentionally exhaustive — current UI viewer is controlled independently of the SDK.
jest.mock('../../../src/context/SessionContext', () => ({ useSession: () => ({ userId: mockUser }) }));
jest.mock('../../../src/services/apiToken.ts', () => ({
  ...jest.requireActual('../../../src/services/apiToken.ts'), freshToken: jest.fn(async () => mockToken),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — isolate detail from native pickers and the optional action builders.
const mockPick = jest.fn();
const mockAdd = jest.fn(async () => ({ ok: false }));
jest.mock('../../../src/hooks/useMediaPicker.ts', () => ({ useMediaPicker: () => ({ pickMedia: mockPick }) }));
jest.mock('../../../src/services/memories.ts', () => ({
  ...jest.requireActual('../../../src/services/memories.ts'), addMemoryItem: (...args: unknown[]) => mockAdd(...(args as [])),
}));
const mockSendMessage = jest.fn(async (..._args: unknown[]) => ({ ok: true, data: { id: 'm1' } }));
jest.mock('../../../src/services/messaging.ts', () => ({
  ...jest.requireActual('../../../src/services/messaging.ts'), sendMessage: (...args: unknown[]) => mockSendMessage(...args),
}));
// NOTE: intentionally exhaustive — actions have separate suites.
jest.mock('../../../src/features/memories/actions/MemoryActionBar.tsx', () => ({ MemoryActionBar: () => null, isAutoAction: () => false }));
// NOTE: intentionally exhaustive — exercise the social controls without native animation.
jest.mock('../../../src/components/stamps/StampButton.tsx', () => ({
  StampButton: ({ controlledStamp }: any) => {
    const { Pressable, Text } = require('react-native');
    return <Pressable testID="social-like" onPress={() => controlledStamp.toggle()}>
      <Text>{'likes:' + controlledStamp.count}</Text>
    </Pressable>;
  },
}));
// NOTE: intentionally exhaustive — supply a dismiss button without the native sheet transition.
jest.mock('../../../src/components/ui/PortavaSheet.tsx', () => ({
  PortavaSheet: ({ visible, onClose, children }: any) => {
    const { View, Pressable } = require('react-native');
    return visible ? <View><Pressable testID="dismiss-sheet" onPress={onClose} />{children}</View> : null;
  },
}));
// NOTE: intentionally exhaustive — no shared experience lookup in this test.
jest.mock('../../../src/features/memories/RememberTogetherPanel.tsx', () => ({ RememberTogetherPanel: () => null }));
// NOTE: intentionally exhaustive — the owner controls have their own test.
jest.mock('../../../src/features/memories/MemoryResurfacingControl.tsx', () => ({ MemoryResurfacingControl: () => null }));
// NOTE: intentionally exhaustive — record which memory a viewer sees.
jest.mock('../../../src/features/passport/useMemoryViewedTelemetry.ts', () => ({ useMemoryViewedTelemetry: jest.fn() }));
import { useMemoryViewedTelemetry } from '../../../src/features/passport/useMemoryViewedTelemetry.ts';

const me = '11111111-1111-4111-8111-111111111111';
const them = '22222222-2222-4222-8222-222222222222';
const first = '33333333-3333-4333-8333-333333333333';
const second = '44444444-4444-4444-8444-444444444444';
let mockUser = me;
let mockId = first;
let mockToken = '';
let owner = them;
const base = process.env.EXPO_PUBLIC_API_BASE_URL;
const original = global.fetch;
const requests: string[] = [];
function record(id = first) {
  return { id, ownerId: owner, title: id === first ? 'Retired trip' : 'Current trip',
    visibility: 'public', state: 'published', createdAt: '2026-10-16T10:00:00Z', items: [], tags: [] };
}
const ok = (memory: unknown) => ({ ok: true, status: 200, json: async () => ({ memory }) });
const denied = { ok: false, status: 404, json: async () => ({ message: 'Private server detail' }) };
let read: (url: string) => unknown;
beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockUser = me;
  mockId = first;
  owner = them;
  setDiscoveryViewerFromSession(me);
  seedObservedOwnerSession(me, 'one');
  mockToken = observedOwnerAccessToken(me, 'one');
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  requests.length = 0;
  read = () => ok(record());
  global.fetch = jest.fn(async (url: string) => { requests.push(url); return read(url); }) as unknown as typeof fetch;
});
afterEach(async () => {
  await cleanup();
  jest.restoreAllMocks();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  global.fetch = original;
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = base;
});

it.each(['scope', 'unfollow', 'session', 'switch'])('removes an already visible Memory on %s and permits a clean retry', async kind => {
  await render(<MemoryDetailScreen />);
  await screen.findAllByText('Retired trip');
  read = () => denied;
  await act(async () => {
    if (kind === 'scope') invalidateDiscoveryCaches();
    else if (kind === 'unfollow') bumpSocialVersion();
    else {
      if (kind === 'switch') mockUser = them;
      setDiscoveryViewerFromSession(mockUser);
      mockToken = observedOwnerAccessToken(mockUser, 'two');
      emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(mockUser, 'two'));
    }
  });
  expect(screen.queryAllByText('Retired trip')).toHaveLength(0);
  expect(screen.queryByText('Private server detail')).toBeNull();
  read = () => ok({ ...record(), title: 'Restored' });
  await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));
  await screen.findAllByText('Restored');
});

it('discards a late response from a different route', async () => {
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  read = async url => {
    if (url.endsWith(first)) { await gate; return ok(record()); }
    return ok(record(second));
  };
  const view = await render(<MemoryDetailScreen />);
  await waitFor(() => expect(requests.length).toBe(1));
  mockId = second;
  await view.rerender(<MemoryDetailScreen />);
  await screen.findAllByText('Current trip');
  await act(async () => { finish(); });
  expect(screen.queryAllByText('Retired trip')).toHaveLength(0);
  expect(screen.getAllByText('Current trip').length).toBeGreaterThan(0);
});

it.each(['wrong memory', 'unrelated redirect', 'other owner', 'token', 'signed out'])('withholds %s and does not count a view', async kind => {
  if (kind === 'token') mockToken = observedOwnerAccessToken(me, 'two');
  if (kind === 'signed out') mockUser = '';
  read = () => ok(kind === 'wrong memory' ? record(second)
    : kind === 'unrelated redirect' ? { ...record(second), redirectedFrom: them }
    : kind === 'other owner' ? { ...record(), owner: { id: me } } : record());
  await render(<MemoryDetailScreen />);
  expect(screen.queryAllByText(/Retired trip|Current trip/)).toHaveLength(0);
  expect(useMemoryViewedTelemetry).not.toHaveBeenCalledWith(expect.anything(), true);
  if (kind === 'token' || kind === 'signed out') expect(requests).toHaveLength(0);
});

it('accepts a server-authorized merge, counts the survivor and reads without cache', async () => {
  read = () => ok({ ...record(second), redirectedFrom: first });
  await render(<MemoryDetailScreen />);
  await screen.findAllByText('Current trip');
  expect(useMemoryViewedTelemetry).toHaveBeenCalledWith(second, true);
  expect((global.fetch as jest.Mock).mock.calls[0][1]).toMatchObject({ cache: 'no-store', redirect: 'error', credentials: 'omit' });
});

it('cannot dispatch an old owner confirmation under a replacement session', async () => {
  owner = me;
  await render(<MemoryDetailScreen />);
  await fireEvent.press(await screen.findByTestId('memory-owner-menu'));
  const press = (title: string) => (Alert.alert as jest.Mock).mock.calls.find(c => c[0] === title)[2]
    .find((btn: { text: string }) => btn.text === 'Delete').onPress();
  await act(async () => { press('Memory options'); });
  mockToken = observedOwnerAccessToken(me, 'two');
  await act(async () => { emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(me, 'two')); });
  await act(async () => { await press('Delete memory?'); });
  expect((global.fetch as jest.Mock).mock.calls.some(([,init]) => init.method === 'DELETE')).toBe(false);
});

it.each(['answer','conflict','replaced'])('binds a hidden Memory tag to the current recipient and exact acknowledgement (%s)', async mode => {
  read = url => url.endsWith('/tags')
    ? { ok: true, status: 200, json: async () => ({ tags: [{ userId: me, status: 'pending', rung: 'NAMED', name: 'Me' }] }) }
    : url.endsWith('/tags/'+me)
      ? { ok: true, status: 200, json: async () => ({ status: mode === 'conflict' ? 'removed' : 'approved' }) }
      : denied;
  await render(<MemoryDetailScreen />);
  const approve = await screen.findByTestId('memory-tag-approve');
  if (mode === 'replaced') mockToken = observedOwnerAccessToken(me, 'different');
  await fireEvent.press(approve);
  const writes = (global.fetch as jest.Mock).mock.calls.filter(([,init]) => init.method === 'PATCH');
  expect(writes).toHaveLength(mode === 'replaced' ? 0 : 1);
  if (mode === 'answer') {
    expect(await screen.findByTestId('memory-tag-consent-done')).toBeTruthy();
    expect(writes[0][1].headers['Idempotency-Key']).toBeTruthy();
  } else expect(screen.queryByTestId('memory-tag-consent-done')).toBeNull();
  expect(screen.queryAllByText('Retired trip')).toHaveLength(0);
  expect((global.fetch as jest.Mock).mock.calls[1][1].cache).toBe('no-store');
});

it('does not load tag details for an unavailable server or an expired session', async () => {
  read = () => ({ ...denied, status: 503 });
  await render(<MemoryDetailScreen />);
  expect(requests).toHaveLength(1);
  expect(screen.queryByText('Private server detail')).toBeNull();
  expect(screen.queryByTestId('memory-tag-consent')).toBeNull();
});

it('refuses a final delete if the token changes while confirmation is open', async () => {
  owner = me;
  await render(<MemoryDetailScreen />);
  await fireEvent.press(await screen.findByTestId('memory-owner-menu'));
  const press = (title: string) => (Alert.alert as jest.Mock).mock.calls.find(c => c[0] === title)[2]
    .find((btn: { text: string }) => btn.text === 'Delete').onPress();
  await act(async () => { press('Memory options'); });
  mockToken = observedOwnerAccessToken(me, 'changed');
  await act(async () => { await press('Delete memory?'); });
  expect(requests).toHaveLength(1);
});

it('clears private content in the background and rechecks on return', async () => {
  const handlers = new Set<(value: string) => void>();
  const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation((event, fn) => {
    const callback = fn as (value: string) => void;
    if (event === 'change') handlers.add(callback);
    return { remove: () => { handlers.delete(callback); } };
  });
  try {
    await render(<MemoryDetailScreen />);
    await screen.findAllByText('Retired trip');
    const before = requests.length;
    read = () => denied;
    await act(async () => { handlers.forEach(fn => fn('background')); });
    expect(screen.queryAllByText('Retired trip')).toHaveLength(0);
    expect(requests).toHaveLength(before);
    await act(async () => { handlers.forEach(fn => fn('active')); });
    expect(requests.length).toBeGreaterThan(before);
    expect(screen.queryAllByText('Retired trip')).toHaveLength(0);
  } finally { spy.mockRestore(); }
});

it.each(['active', 'picker first', 'denial', 'other owner', 'changed session', 'new revision', 'added photo'])('checks an interrupted media picker before adding to the Memory (%s)', async mode => {
  owner = me;
  let complete!: () => void;
  const gate = new Promise<void>(resolve => { complete = resolve; });
  mockPick.mockImplementationOnce(async () => { await gate; return [{ uri: 'file:///selected.jpg', mimeType: 'image/jpeg' }]; });
  const handlers = new Set<(value: string) => void>();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((event, fn) => {
    const callback = fn as (value: string) => void;
    if (event === 'change') handlers.add(callback);
    return { remove: () => { handlers.delete(callback); } };
  });
  await render(<MemoryDetailScreen />);
  const add = await screen.findByText('Add photos');
  // Keep the native result pending across AppState changes.
  await act(async () => { void fireEvent.press(add); });
  await act(async () => { handlers.forEach(fn => fn('background')); });
  if (mode === 'picker first') await act(async () => { complete(); });
  if (mode === 'denial') read = () => denied;
  if (mode === 'new revision') read = () => ok({ ...record(), updatedAt: '2026-12-15T01:00:00Z' });
  if (mode === 'added photo') read = () => ok({ ...record(), items: [{ id: 'photo', mediaType: 'image/jpeg', mediaUrl: 'test' }] });
  if (mode === 'other owner') owner = them;
  if (mode === 'changed session') await act(async () => {
    mockToken = observedOwnerAccessToken(me, 'two');
    emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(me, 'two'));
  });
  expect(mockAdd).not.toHaveBeenCalled();
  await act(async () => { handlers.forEach(fn => fn('active')); });
  if (mode !== 'picker first') await act(async () => { complete(); });
  if (mode === 'active' || mode === 'picker first') {
    expect(mockAdd).toHaveBeenCalledTimes(1);
    expect(mockAdd).toHaveBeenCalledWith(first, 'file:///selected.jpg', 'image/jpeg', null, 0,
      { access: expect.objectContaining({ viewerId: me }) });
  } else expect(mockAdd).not.toHaveBeenCalled();
});

it('retains the direct authorized getMemory(id) contract without accepting a replacement credential', async () => {
  expect(await getMemory(first)).toEqual({ ok: true, memory: record() });
  mockToken = observedOwnerAccessToken(me, 'two');
  expect((await getMemory(first)).ok).toBe(false);
  expect(requests).toHaveLength(1);
});

describe('Memory social actions in the detail session', () => {
  const chat = '55555555-5555-4555-8555-555555555555';
  const gatePath = '/api/memories/' + first + '/share';
  const sendPath = '/api/threads/' + chat + '/share';
  const reply = (payload: unknown, status = 200) => ({ ok: true, status, json: async () => payload });
  const allowed = (isPublic = true) => reply({ ok: true, share: {
    objectType: 'MEMORY', objectId: first, deepLink: '/memory/' + first, public: isPublic,
  } });
  const receipt = () => ({
    id: second, threadId: chat, senderId: me, msgType: 'portava_object', subtype: 'memory',
    share: { kind: 'PORTAVA_OBJECT', objectType: 'MEMORY', objectId: first, shareProjectionVersion: '1', caption: 'hello' },
  });
  /** What the chat list says about encryption; undefined is an older server, which is then asked. */
  let isE2ee: boolean | undefined;
  const inbox = () => reply({ threads: [{ id: chat, title: 'Current crew', otherMembers: [], status: 'active', isE2ee }] });
  const sent = () => requests.filter(url => url.endsWith(sendPath));
  let gate: () => unknown;
  let send: () => unknown;
  beforeEach(() => {
    jest.spyOn(Share, 'share').mockResolvedValue({ action: Share.sharedAction });
    gate = () => allowed();
    send = () => reply(receipt(), 201);
    isE2ee = false;
    accountShareAttempts('another account'); // the tries of an earlier test are forgotten
    read = url => {
      if (url.endsWith(gatePath)) return gate();
      if (url.endsWith('/api/me/threads')) return inbox();
      if (url.endsWith(sendPath)) return send();
      if (url.endsWith('/save')) return reply({ savedByMe: true });
      if (url.endsWith('/like')) return reply({ likedByMe: true, likeCount: 5 });
      return ok(record());
    };
  });
  async function open() {
    await render(<MemoryDetailScreen />);
    await fireEvent.press(await screen.findByTestId('memory-share-open'));
  }
  async function sendNote() {
    await fireEvent.changeText(await screen.findByPlaceholderText('Add a note (optional)'), ' hello ');
    await fireEvent.press(screen.getByTestId('memory-share-thread-' + chat));
  }

  it.each(['object', 'path', 'negative', 'no audience'])('refuses a contradictory %s before reading chats', async mode => {
    gate = () => reply({ ok: mode !== 'negative', share: {
      objectType: 'MEMORY', objectId: mode === 'object' ? second : first,
      deepLink: '/memory/' + (mode === 'path' ? second : first), public: mode === 'no audience' ? undefined : true,
    } });
    await open();
    expect(requests.filter(u => u.endsWith('/api/me/threads'))).toHaveLength(0);
    expect(screen.getByTestId('memory-share-refused')).toBeTruthy();
  });
  it.each(['private', 'revoked', 'token', 'unchanged'])('rechecks a public link on tap (%s)', async mode => {
    await open();
    const link = await screen.findByTestId('memory-share-link');
    if (mode === 'token') mockToken = observedOwnerAccessToken(me, 'two');
    gate = () => mode === 'revoked' ? denied : allowed(mode !== 'private');
    await fireEvent.press(link);
    expect(Share.share).toHaveBeenCalledTimes(mode === 'unchanged' ? 1 : 0);
    if (mode === 'unchanged') {
      expect(Share.share).toHaveBeenCalledWith({url: expect.stringContaining('/memory/' + first)}); // the link once, not as a message too
      expect(requests.filter(url => url.endsWith(gatePath))).toHaveLength(2);
    } else {
      expect(screen.queryByTestId('memory-share-link')).toBeNull();
      expect(screen.queryByText('Private server detail')).toBeNull();
    }
  });
  it('cannot revive a cancelled sheet after a new refusal', async () => {
    let finish!: (value: unknown) => void;
    gate = () => new Promise(resolve => { finish = resolve; });
    await open();
    await waitFor(() => expect(finish).toBeDefined());
    await fireEvent.press(screen.getByTestId('dismiss-sheet'));
    gate = () => denied;
    await fireEvent.press(screen.getByTestId('memory-share-open'));
    await screen.findByTestId('memory-share-refused');
    await act(async () => finish(allowed()));
    expect(requests.filter(u => u.endsWith('/api/me/threads'))).toHaveLength(0);
    expect(screen.queryByTestId('memory-share-link')).toBeNull();
    expect(screen.queryByText('Private server detail')).toBeNull();
  });
  it('rechecks the current reference before sending the caption', async () => {
    await open();
    await screen.findByText('Current crew');
    gate = () => denied;
    await sendNote();
    expect(sent()).toHaveLength(0);
    expect(screen.queryByText('Current crew')).toBeNull();
  });
  it.each(['correct', 'sender', 'thread', 'source', 'caption', 'empty'])('only acknowledges a matching message receipt (%s)', async mode => {
    const result = receipt();
    if (mode === 'sender') result.senderId = them;
    if (mode === 'thread') result.threadId = second;
    if (mode === 'source') result.share.objectId = second;
    if (mode === 'caption') result.share.caption = 'different';
    send = () => reply(mode === 'empty' ? {} : result, 201);
    await open();
    await sendNote();
    expect(sent()).toHaveLength(1);
    const call = jest.mocked(global.fetch).mock.calls.find(([url]) => String(url).endsWith(sendPath));
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ objectType: 'MEMORY', objectId: first, caption: 'hello', clientId: expect.stringMatching(/^[A-Za-z0-9._:-]{8,64}$/) });
    if (mode === 'correct') expect(Alert.alert).toHaveBeenCalledWith('Shared', expect.anything());
    else {
      expect(Alert.alert).not.toHaveBeenCalledWith('Shared', expect.anything());
      expect(Alert.alert).toHaveBeenCalledWith(expect.anything(), expect.stringMatching(/check the chat/i));
    }
  });
  it('ignores an acknowledgement arriving after the share sheet closes', async () => {
    let finish!: (value: unknown) => void;
    send = () => new Promise(resolve => { finish = resolve; });
    await open();
    await fireEvent.changeText(await screen.findByPlaceholderText('Add a note (optional)'), 'hello');
    await fireEvent.press(screen.getByTestId('memory-share-thread-' + chat));
    expect(sent()).toHaveLength(1);
    await fireEvent.press(screen.getByTestId('dismiss-sheet'));
    await act(async () => finish(reply(receipt(), 201)));
    expect(Alert.alert).not.toHaveBeenCalled();
  });
  describe('a share that is on its way when the sheet disappears (CB124)', () => {
    const LOST = ['Sharing unconfirmed', 'Check the chat before trying again.'];
    const SHARED = ['Shared', 'Memory shared to Current crew.'];
    const NOTHING_SENT = ['Could not send', 'Nothing was sent. Please try again.'];
    const refusal = () => ({ ok: false, status: 403, json: async () => ({ error: 'forbidden', message: 'You cannot message this user' }) });
    const lost = () => Promise.reject(new TypeError('Network request failed'));
    const stored = () => reply(receipt(), 201);
    const said = () => jest.mocked(Alert.alert).mock.calls.map(call => call.slice(0, 2));
    const ids = () => jest.mocked(global.fetch).mock.calls.filter(([url]) => String(url).endsWith(sendPath)).map(([, init]) => JSON.parse(String(init?.body)).clientId);
    let background: () => void;
    let finish: (value: unknown) => void;
    beforeEach(() => {
      const listeners = new Set<(state: any) => void>();
      jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, listener) => { listeners.add(listener); return { remove: () => { listeners.delete(listener); } } as any; });
      background = () => { [...listeners].forEach(listener => listener('background')); };
      send = () => new Promise(resolve => { finish = resolve; });
    });
    const ways: Record<string, () => unknown> = {
      'the person closes it': () => fireEvent.press(screen.getByTestId('dismiss-sheet')),
      'the app goes to the background': () => act(async () => { background(); }),
      'a mute completes': () => act(async () => { invalidateDiscoveryCaches(); }),
      'the screen is left': () => screen.unmount(),
    };
    async function shareThen(way: string) {
      await open();
      await sendNote();
      expect(sent()).toHaveLength(1);
      await ways[way]!();
      expect(screen.queryByPlaceholderText('Add a note (optional)')).toBeNull();
      expect(Alert.alert).not.toHaveBeenCalled();
    }

    it.each(Object.keys(ways).flatMap(way => [[way, 'a refusal', refusal, ['Could not send', 'You cannot message this user']], [way, 'a lost answer', lost, LOST]] as const))(
      '%s: %s is told exactly once', async (way, _name, result, words) => {
        await shareThen(way);
        await act(async () => finish(result()));
        await waitFor(() => expect(said()).toEqual([words]));
      });

    it.each(Object.keys(ways))('%s: a success is told, unless the person closed the sheet', async way => {
      await shareThen(way);
      await act(async () => finish(stored()));
      await act(async () => {});
      expect(said()).toEqual(way === 'the person closes it' ? [] : [SHARED]);
    });

    it.each([['a refusal', refusal], ['a lost answer', lost], ['a success', stored]] as const)('somebody who signs in meanwhile is not told of %s', async (_name, result) => {
      await open();
      await sendNote();
      await act(async () => {
        mockUser = them;
        setDiscoveryViewerFromSession(them);
        mockToken = observedOwnerAccessToken(them, 'two');
        emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(them, 'two'));
      });
      await act(async () => finish(result()));
      await act(async () => {});
      expect(Alert.alert).not.toHaveBeenCalled();
    });

    it('another try after a lost answer carries the same id, also from a new sheet and a new screen', async () => {
      send = lost;
      await open();
      await sendNote();
      await waitFor(() => expect(said()).toEqual([LOST]));
      await fireEvent.press(screen.getByTestId('memory-share-open')); // the answer closed the sheet
      await sendNote();
      await waitFor(() => expect(said()).toHaveLength(2));
      await screen.unmount();
      send = stored;
      await open();
      await sendNote();
      await waitFor(() => expect(said()).toEqual([LOST, LOST, SHARED]));
      await fireEvent.press(screen.getByTestId('memory-share-open'));
      await sendNote();
      await waitFor(() => expect(said()).toHaveLength(4));
      const [one, two, three, afterConfirmed] = ids();
      expect([two, three]).toEqual([one, one]);
      expect(afterConfirmed).not.toBe(one); // the message was confirmed, so this is another one
    });

    it('a try that had arrived after all is not called shared, and the next press is a new share', async () => {
      send = lost;
      await open();
      await sendNote();
      await waitFor(() => expect(said()).toEqual([LOST]));
      send = () => reply({ ...receipt(), idempotentReplay: true, createdAt: '2026-12-23T10:00:00Z' }, 200);
      await fireEvent.press(screen.getByTestId('memory-share-open'));
      await sendNote();
      const there = ['Already in the chat', expect.stringMatching(/^The first one had arrived at .+ and is in the chat, so nothing new was sent now\. To send it once more, press Share again\.$/)];
      await waitFor(() => expect(said()).toEqual([LOST, there]));
      send = stored;
      await fireEvent.press(screen.getByTestId('memory-share-open'));
      await sendNote();
      await waitFor(() => expect(said()).toEqual([LOST, there, SHARED]));
      const [one, two, three] = ids();
      expect([two === one, three === one]).toEqual([true, false]);
    });

    it('half an hour after a lost answer the same memory is a new share', async () => {
      const start = Date.now();
      const clock = jest.spyOn(Date, 'now');
      try {
        send = lost;
        for (const minutes of [0, 29, 31]) {
          clock.mockReturnValue(start + minutes * 60_000);
          if (minutes === 0) await open(); else await fireEvent.press(screen.getByTestId('memory-share-open'));
          await sendNote();
          await waitFor(() => expect(said().length).toBe(ids().length));
        }
        const [one, two, three] = ids();
        expect([two === one, three === one]).toEqual([true, false]);
      } finally { clock.mockRestore(); }
    });

    it.each(['the app goes to the background', 'a mute completes'])('%s before anything was sent: that is told, and nothing is sent', async way => {
      let allow!: (value: unknown) => void;
      await open();
      await screen.findByTestId('memory-share-thread-' + chat);
      gate = () => new Promise(resolve => { allow = resolve; });
      await sendNote();
      await ways[way]!();
      await act(async () => allow(allowed()));
      await waitFor(() => expect(said()).toEqual([NOTHING_SENT]));
      expect(sent()).toHaveLength(0);
    });

    it.each(['the app goes to the background', 'a mute completes', 'the person closes it'])('%s before the link could be shared: that is told, unless the person closed the sheet', async way => {
      let allow!: (value: unknown) => void;
      await open();
      const link = await screen.findByTestId('memory-share-link');
      gate = () => new Promise(resolve => { allow = resolve; });
      await fireEvent.press(link);
      await ways[way]!();
      await act(async () => allow(allowed()));
      await act(async () => {});
      expect(Share.share).not.toHaveBeenCalled();
      expect(said()).toEqual(way === 'the person closes it' ? [] : [['Could not open sharing', 'Please try again.']]);
    });

    it('an encrypted chat: a link that was sent is told after a mute, but not after the person closed the sheet', async () => {
      isE2ee = true;
      let arrive!: () => void;
      for (const way of ['a mute completes', 'the person closes it']) {
        mockSendMessage.mockImplementationOnce(() => new Promise(resolve => { arrive = () => resolve({ ok: true, data: { id: 'm1' } }); }));
        await open();
        await sendNote();
        await waitFor(() => expect(arrive).toBeDefined());
        await ways[way]!();
        await act(async () => arrive());
        await act(async () => {});
        expect(said()).toEqual([['Shared', 'Memory link shared to Current crew.']]);
        await screen.unmount();
      }
    });
  });
  it.each([['no message', null], ['only the key exchange', { body: 'x', subtype: 'e2ee_welcome' }]])('asks the server about a new 1:1 chat that the list calls unencrypted (%s)', async (_name, last) => {
    const usual = read;
    read = url => url.endsWith('/api/me/threads') ? reply({ threads: [{ id: chat, title: 'Current crew', threadType: 'direct', otherMembers: [], status: 'active', isE2ee: false, lastMessagePreview: last }] })
      : url.endsWith('/capabilities') ? reply({ capabilities: {}, conversation: { isE2ee: true } }) : usual(url);
    await open();
    await sendNote();
    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('Shared', 'Memory link shared to Current crew.'));
    expect(sent()).toHaveLength(0);
    expect(mockSendMessage.mock.calls.map(([, , options]) => options)).toEqual([expect.objectContaining({ isE2ee: true })]);
  });
  it('does not create a duplicate during a slow permission check or send after dismissal', async () => {
    await open();
    const button = await screen.findByTestId('memory-share-thread-' + chat);
    let finish!: (value: unknown) => void;
    gate = () => new Promise(resolve => { finish = resolve; });
    await fireEvent.press(button);
    await fireEvent.press(button);
    expect(requests.filter(url => url.endsWith(gatePath))).toHaveLength(2);
    await fireEvent.press(screen.getByTestId('dismiss-sheet'));
    await act(async () => finish(allowed()));
    expect(sent()).toHaveLength(0);
    expect(Alert.alert).not.toHaveBeenCalled();
  });
  it.each([['a public', true], ['a private', false]])('sends no note and no memory id to the share route of an encrypted chat: %s memory', async (_name, isPublic) => {
    isE2ee = true;
    gate = () => allowed(isPublic);
    await open();
    await sendNote();
    expect(sent()).toHaveLength(0);
    const link = expect.stringMatching(new RegExp('^hello\\n.*/memory/' + first + '$'));
    expect(mockSendMessage.mock.calls.map(([to, body, options]) => [to, body, options])).toEqual(isPublic ? [[chat, link, { isE2ee: true, clientId: expect.any(String) }]] : []);
    expect(jest.mocked(Alert.alert).mock.calls.map(([title, text]) => [title, text])).toEqual([isPublic
      ? ['Shared', 'Memory link shared to Current crew.'] : ["Couldn't share", expect.stringContaining('Nothing was sent.')]]);
  });
  it('sends nothing while it is unknown whether the chat is encrypted', async () => {
    isE2ee = undefined;
    await open();
    await sendNote();
    expect(sent()).toHaveLength(0);
    expect(mockSendMessage).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenCalledWith('Could not send', expect.stringContaining('nothing was sent'));
    expect(screen.getByText('Current crew')).toBeTruthy(); // the sheet stays, so the choice is not lost
  });
  it.each([
    ['a refusal', () => ({ ok: false, status: 403, json: async () => ({ error: 'forbidden', message: 'You cannot message this user' }) }), 'Could not send', 'You cannot message this user'],
    ['a lost answer', () => { throw new TypeError('Network request failed'); }, 'Sharing unconfirmed', 'Check the chat before trying again.'],
  ])('tells %s for what it is', async (_name, answer, title, text) => {
    send = answer;
    await open();
    await sendNote();
    expect(jest.mocked(Alert.alert).mock.calls).toEqual([[title, text]]);
  });
  it('shares a permitted private reference without exposing a native link', async () => {
    gate = () => allowed(false);
    await open();
    expect(screen.queryByTestId('memory-share-link')).toBeNull();
    await sendNote();
    expect(sent()).toHaveLength(1);
    expect(Alert.alert).toHaveBeenCalledWith('Shared', expect.anything());
    expect(Share.share).not.toHaveBeenCalled();
  });
  it.each(['save', 'like'])('rolls back a contradictory %s reply', async kind => {
    await render(<MemoryDetailScreen />);
    const action = await screen.findByTestId(kind === 'save' ? 'memory-save-toggle' : 'social-like');
    read = () => reply({ likedByMe: false, likeCount: 99, savedByMe: false });
    await fireEvent.press(action);
    expect(screen.getByText(kind === 'save' ? 'Save' : 'likes:0')).toBeTruthy();
    expect(requests.filter(url => url.endsWith('/' + kind))).toHaveLength(1);
  });
  it.each(['save', 'like'])('does not use a second sign-in token for a %s', async kind => {
    await render(<MemoryDetailScreen />);
    const action = await screen.findByTestId(kind === 'save' ? 'memory-save-toggle' : 'social-like');
    mockToken = observedOwnerAccessToken(me, 'new-session');
    await fireEvent.press(action);
    expect(requests.filter(url => url.endsWith('/' + kind))).toHaveLength(0);
  });
  it.each(['save', 'like'])('reconciles a %s using the same viewer and Memory', async kind => {
    await render(<MemoryDetailScreen />);
    const action = await screen.findByTestId(kind === 'save' ? 'memory-save-toggle' : 'social-like');
    await fireEvent.press(action);
    expect(requests.filter(url => url.endsWith('/' + kind))).toHaveLength(1);
    expect(screen.getByText(kind === 'save' ? 'Saved' : 'likes:5')).toBeTruthy();
  });
});
