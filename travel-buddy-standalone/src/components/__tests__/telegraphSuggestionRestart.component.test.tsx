/**
 * Telegraph suggestions across termination, offline opt-out, account
 * replacement and late replies (roadmap item 43).
 *
 * The storage mock is stateful and the auth observer, owner lease and request
 * layer are real. A restart is a new mounted tree over the storage captured
 * BEFORE the old tree unmounts, because a killed process runs no cleanup.
 */
import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { TelegraphSuggestionTray, clearTelegraphSuggestionsCache } from '../TelegraphSuggestionTray.tsx';
import { scopedTelegraphCacheKey, sweepTelegraphCache, telegraphCacheKey } from '../../services/telegraphSuggestionCache.ts';
import { _setTestAccountScopedStorageFlag } from '../../config/accountScopedStorageFlag.ts';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import {
  disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession, seedObservedOwnerSession,
} from '../../services/__tests__/observedOwnerSessionFixture.ts';

let mockViewer = 'alice';
let mockSession = 'first';
// NOTE: intentionally exhaustive — focused throughout, without native navigation.
jest.mock('expo-router', () => ({ useFocusEffect: (callback: () => void) => require('react').useEffect(callback, [callback]) }));
// NOTE: intentionally exhaustive — real observer, fake SDK transport.
jest.mock('../../lib/supabase', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: {
    listeners,
    onAuthStateChange: (listener: unknown) => {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  } } };
});
// NOTE: intentionally exhaustive — issue a synthetic token to the current viewer.
jest.mock('../../services/apiToken.ts', () => ({
  freshToken: async () => require('../../services/__tests__/observedOwnerSessionFixture.ts')
    .observedOwnerAccessToken(mockViewer, mockSession),
}));

const threadId = '22222222-0000-4000-8000-000000000002';
const otherThread = '22222222-0000-4000-8000-000000000009';
const id = '44444444-0000-4000-8000-000000000004';
const secondId = '44444444-0000-4000-8000-000000000005';
const messageId = '33333333-0000-4000-8000-000000000003';
const tripId = '55555555-0000-4000-8000-000000000005';
const HOUR = 3_600_000;
const row = (over: object = {}) => ({
  id, title: 'Private dinner', reason: 'Dinner', intent_type: 'food', category: 'food', action_type: 'start_time_poll',
  created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 48 * HOUR).toISOString(), ...over,
});
const reply = (suggestions: object[], userId = mockViewer) =>
  ({ ok: true, status: 200, json: async () => ({ userId, threadId, suggestions }) }) as Response;
function defer<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const fetchMock = () => jest.mocked(global.fetch);
const posts = () => fetchMock().mock.calls.filter(([, options]) => options?.method === 'POST');
const offline = () => fetchMock().mockRejectedValue(new Error('Network request failed'));
const tick = (ms = 0) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const tray = (props: Partial<React.ComponentProps<typeof TelegraphSuggestionTray>> = {}) =>
  <TelegraphSuggestionTray threadId={threadId} {...props} />;

function signIn(owner: string, session: string) {
  mockViewer = owner;
  mockSession = session;
  setDiscoveryViewerFromSession(owner);
  emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(owner, session));
}
function signOut() {
  setDiscoveryViewerFromSession(null);
  emitObservedAuthEvent('SIGNED_OUT', null);
}
async function mount(element = tray()) {
  const view = await render(element);
  await tick();
  return view;
}
async function restart(view: Awaited<ReturnType<typeof render>>, element = tray()) {
  const disk = await AsyncStorage.multiGet(await AsyncStorage.getAllKeys());
  await view.unmount();
  disposeObservedOwnerSession();
  await AsyncStorage.clear();
  await AsyncStorage.multiSet(disk.map(([key, value]) => [key, value ?? '']));
  seedObservedOwnerSession(mockViewer, mockSession);
  return mount(element);
}

const originalFetch = global.fetch;
const origin = process.env.EXPO_PUBLIC_API_BASE_URL;
beforeEach(async () => {
  jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick', 'setImmediate'] });
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  await AsyncStorage.clear();
  mockViewer = 'alice';
  mockSession = 'first';
  setDiscoveryViewerFromSession('alice');
  seedObservedOwnerSession('alice', 'first');
  global.fetch = jest.fn(async () => reply([row()]));
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  _setTestAccountScopedStorageFlag(null);
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  global.fetch = originalFetch;
  if (origin === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = origin;
});

describe.each([['off', false], ['on', true]])('restart with account-scoped storage %s', (_label, scoped) => {
  beforeEach(() => _setTestAccountScopedStorageFlag(scoped));

  it('paints nothing from disk offline, then restores only what the server authorizes', async () => {
    let view = await mount();
    expect(view.getByText('Private dinner')).toBeTruthy();
    offline();
    view = await restart(view);
    expect(view.toJSON()).toBeNull();
    fetchMock().mockResolvedValue(reply([row({ title: 'Fresh lunch' })]));
    view = await restart(view);
    expect(view.getByText('Fresh lunch')).toBeTruthy();
    expect(posts()).toHaveLength(0);
  });

  it('keeps an opted-out card away through offline restarts and a late pre-opt-out reply', async () => {
    let view = await mount();
    offline();
    await tick(60_000);
    expect(view.toJSON()).toBeNull();
    const late = defer<Response>();
    fetchMock().mockReturnValueOnce(late.promise);
    view = await restart(view);
    fetchMock().mockResolvedValue(reply([]));
    view = await restart(view);
    await act(async () => late.resolve(reply([row()])));
    expect(view.toJSON()).toBeNull();
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
    fetchMock().mockResolvedValue(reply([row({ title: 'Allowed again' })]));
    view = await restart(view);
    expect(view.getByText('Allowed again')).toBeTruthy();
    expect(view.queryByText('From earlier')).toBeNull();
  });
});

describe('account replacement', () => {
  it('A to B to A never revives either earlier visit, and the new visit works', async () => {
    const firstA = defer<Response>();
    const onlyB = defer<Response>();
    fetchMock().mockReturnValueOnce(firstA.promise).mockReturnValueOnce(onlyB.promise)
      .mockResolvedValue(reply([row({ title: 'Current A' })], 'alice'));
    const view = await mount();
    await act(async () => signIn('bob', 'second'));
    await tick();
    await act(async () => signIn('alice', 'third'));
    await tick();
    expect(view.getByText('Current A')).toBeTruthy();
    await act(async () => {
      firstA.resolve(reply([row({ title: 'Old A' })], 'alice'));
      onlyB.resolve(reply([row({ title: 'Private B' })], 'bob'));
    });
    expect(view.queryByText('Old A')).toBeNull();
    expect(view.queryByText('Private B')).toBeNull();
    expect(view.getByText('Current A')).toBeTruthy();
  });

  it('ignores a reply after logout, on screen, on disk and after a restart', async () => {
    _setTestAccountScopedStorageFlag(true);
    const late = defer<Response>();
    fetchMock().mockReturnValueOnce(late.promise);
    let view = await mount();
    await act(async () => signOut());
    await act(async () => late.resolve(reply([row()])));
    await tick();
    expect(view.toJSON()).toBeNull();
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
    mockViewer = 'bob';
    mockSession = 'second';
    await act(async () => setDiscoveryViewerFromSession('bob'));
    offline();
    view = await restart(view);
    expect(view.toJSON()).toBeNull();
  });

  it('a picker held through A to B to A cannot write for the returning account', async () => {
    const choice = defer<string>();
    const abort = jest.fn();
    fetchMock().mockResolvedValueOnce(reply([row({ action_type: 'add_to_plan' })]));
    const view = await mount(tray({ onAddToPlan: (_card, intent) => {
      intent.signal.addEventListener('abort', abort);
      return choice.promise;
    } }));
    await fireEvent.press(view.getByText('Add to Plan'));
    fetchMock().mockResolvedValue(reply([]));
    await act(async () => signIn('bob', 'second'));
    await act(async () => signIn('alice', 'third'));
    expect(abort).toHaveBeenCalledTimes(1);
    await act(async () => choice.resolve(tripId));
    expect(posts()).toHaveLength(0);
  });
});

describe('a hung reread', () => {
  it('does not hold an expired card or accept its late reply', async () => {
    fetchMock().mockResolvedValueOnce(reply([row({ expires_at: new Date(Date.now() + 65_000).toISOString() })]));
    const view = await mount();
    const hung = defer<Response>();
    fetchMock().mockReturnValueOnce(hung.promise);
    await tick(60_000);
    expect(view.getByText('Private dinner')).toBeTruthy();
    await tick(5_000);
    expect(view.toJSON()).toBeNull();
    await act(async () => hung.resolve(reply([row()])));
    expect(view.toJSON()).toBeNull();
  });

  it('withdraws card and picker at the request deadline; a new message still works', async () => {
    const choice = defer<string>();
    const pick = () => choice.promise;
    fetchMock().mockResolvedValueOnce(reply([row({ action_type: 'add_to_plan' })]));
    const view = await mount(tray({ onAddToPlan: pick }));
    await fireEvent.press(view.getByText('Add to Plan'));
    const hung = defer<Response>();
    fetchMock().mockReturnValueOnce(hung.promise);
    await tick(60_000);
    await tick(10_000);
    expect(view.toJSON()).toBeNull();
    await act(async () => { hung.resolve(reply([row()])); choice.resolve(tripId); });
    expect(view.toJSON()).toBeNull();
    expect(posts()).toHaveLength(0);
    fetchMock().mockResolvedValue(reply([row({ id: secondId, title: 'New idea' })]));
    await view.rerender(tray({ onAddToPlan: pick, messageId }));
    await tick();
    expect(view.getByText('New idea')).toBeTruthy();
  });

  it('drops a picker choice made after expiry', async () => {
    const choice = defer<string>();
    fetchMock().mockResolvedValueOnce(reply([row({
      action_type: 'add_to_plan', expires_at: new Date(Date.now() + 5_000).toISOString(),
    })]));
    const view = await mount(tray({ onAddToPlan: () => choice.promise }));
    await fireEvent.press(view.getByText('Add to Plan'));
    await tick(5_000);
    await act(async () => choice.resolve(tripId));
    expect(view.toJSON()).toBeNull();
    expect(posts()).toHaveLength(0);
  });
});

describe('a recheck while the traveler’s own action is being sent', () => {
  const poll = 'Start Poll';
  const uncertain = /Couldn’t confirm the poll/;
  /** Tap at 59s, hold the write, then let the 60s recheck answer with `allowed`. */
  async function actThenRecheck(cards: object[], label: string, allowed: object[], props = {}) {
    fetchMock().mockResolvedValueOnce(reply(cards));
    const view = await mount(tray(props));
    await tick(59_000);
    const write = defer<Response>();
    fetchMock().mockReturnValueOnce(write.promise).mockResolvedValueOnce(reply(allowed));
    await fireEvent.press(view.getByText(label));
    await tick(1_000);
    expect(posts()).toHaveLength(1);
    expect(fetchMock()).toHaveBeenCalledTimes(3);
    return { view, write };
  }
  const lunch = row({ id: secondId, title: 'Lunch', action_type: 'view_place' });

  it('keeps the other card and still warns when the write fails', async () => {
    const { view, write } = await actThenRecheck([row(), lunch], poll, [lunch]);
    expect(view.getByText('Lunch')).toBeTruthy();
    await act(async () => write.reject(new Error('Network request failed')));
    expect(view.getByText('Lunch')).toBeTruthy();
    expect(view.queryByText('Private dinner')).toBeNull();
    expect(view.getByText(uncertain)).toBeTruthy();
  });

  it('delivers the meetup prefill for a card the server already marked used', async () => {
    const onCreateMeetup = jest.fn();
    const { write } = await actThenRecheck(
      [row({ action_type: 'create_meetup' })], 'Create Meetup', [], { onCreateMeetup });
    const prefill = { threadId, title: 'Dinner', location: 'Here', suggestedTime: null, tripId: null };
    await act(async () => write.resolve({ ok: true, status: 200,
      json: async () => ({ ok: true, userId: 'alice', threadId, suggestionId: id, prefill }) } as Response));
    expect(onCreateMeetup).toHaveBeenCalledWith(prefill);
  });

  it('withdraws every card but keeps the warning when permission really goes', async () => {
    const { view, write } = await actThenRecheck([row(), lunch], poll, []);
    expect(view.queryByText('Lunch')).toBeNull();
    expect(view.queryByText('Private dinner')).toBeNull();
    expect(view.getByText(uncertain)).toBeTruthy();
    await act(async () => write.reject(new Error('late')));
    expect(view.queryByText('Private dinner')).toBeNull();
    fetchMock().mockResolvedValue(reply([]));
    await view.rerender(tray({ messageId }));
    await tick();
    expect(view.toJSON()).toBeNull();
  });

  it('keeps a warning already on screen when a later recheck withdraws the rest', async () => {
    const { view, write } = await actThenRecheck([row(), lunch], poll, [lunch]);
    await act(async () => write.reject(new Error('Network request failed')));
    expect(view.getByText(uncertain)).toBeTruthy();
    fetchMock().mockResolvedValue(reply([]));
    await tick(60_000);
    expect(view.queryByText('Lunch')).toBeNull();
    expect(view.getByText(uncertain)).toBeTruthy();
  });

  it('keeps the other card when the write and recheck replies land before a repaint', async () => {
    fetchMock().mockResolvedValueOnce(reply([row(), lunch]));
    const view = await mount();
    await tick(59_000);
    const write = defer<Response>();
    const recheck = defer<Response>();
    fetchMock().mockReturnValueOnce(write.promise).mockReturnValueOnce(recheck.promise);
    await fireEvent.press(view.getByText(poll));
    await tick(1_000);
    await act(async () => {
      write.reject(new Error('Network request failed'));
      await jest.advanceTimersByTimeAsync(0);
      recheck.resolve(reply([lunch]));
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(view.getByText('Lunch')).toBeTruthy();
    expect(view.getByText(uncertain)).toBeTruthy();
  });

  it('does not carry the warning to the next account', async () => {
    const { view } = await actThenRecheck([row(), lunch], poll, []);
    fetchMock().mockResolvedValue(reply([], 'bob'));
    await act(async () => signIn('bob', 'second'));
    await tick();
    expect(view.toJSON()).toBeNull();
  });

  it('still withdraws a card whose picker is open but whose write was never sent', async () => {
    const choice = defer<string>();
    fetchMock().mockResolvedValueOnce(reply([row({ action_type: 'add_to_plan' }), lunch]));
    const view = await mount(tray({ onAddToPlan: () => choice.promise }));
    await fireEvent.press(view.getByText('Add to Plan'));
    fetchMock().mockResolvedValue(reply([lunch]));
    await tick(60_000);
    expect(view.toJSON()).toBeNull();
    await act(async () => choice.resolve(tripId));
    expect(posts()).toHaveLength(0);
  });
});

describe('entries whose thread is never opened again', () => {
  const plaintext = () => JSON.stringify({ savedAt: Date.now(), suggestions: [row()] });
  const ids = (savedAt: number) => JSON.stringify({ version: 2, ids: [id], savedAt });

  it.each([['off', false], ['on', true]])('erases unowned plaintext from every thread, even offline (scoping %s)', async (_label, scoped) => {
    _setTestAccountScopedStorageFlag(scoped);
    await AsyncStorage.multiSet([[telegraphCacheKey(otherThread), plaintext()], ['unrelated', 'kept']]);
    offline();
    const view = await mount();
    expect(await AsyncStorage.getAllKeys()).toEqual(['unrelated']);
    expect(view.toJSON()).toBeNull();
  });

  // The form a session-level caller needs at launch or sign-out, with no tray.
  it('erases only unowned plaintext when called without an account or open thread', async () => {
    _setTestAccountScopedStorageFlag(true);
    const scopedKey = scopedTelegraphCacheKey(otherThread, 'bob');
    await AsyncStorage.multiSet([
      [telegraphCacheKey(threadId), plaintext()], [telegraphCacheKey(otherThread), plaintext()], [scopedKey, ids(Date.now())],
    ]);
    await sweepTelegraphCache(AsyncStorage, '', null, () => false);
    expect(await AsyncStorage.getAllKeys()).toEqual([scopedKey]);
  });

  it('keeps only the current account’s unexpired ID-only entries', async () => {
    _setTestAccountScopedStorageFlag(true);
    const live = scopedTelegraphCacheKey(otherThread, 'alice');
    await AsyncStorage.multiSet([
      [live, ids(Date.now() - HOUR)],
      [scopedTelegraphCacheKey('expired', 'alice'), ids(Date.now() - 25 * HOUR)],
      [scopedTelegraphCacheKey('future', 'alice'), ids(Date.now() + HOUR)],
      [scopedTelegraphCacheKey('migrated', 'alice'), plaintext()],
      [scopedTelegraphCacheKey('corrupt', 'alice'), '{'],
      [scopedTelegraphCacheKey(otherThread, 'bob'), ids(Date.now())],
    ]);
    offline();
    await mount();
    expect(await AsyncStorage.getAllKeys()).toEqual([live]);
  });

  it('erases scoped entries once scoping is switched off', async () => {
    _setTestAccountScopedStorageFlag(false);
    await AsyncStorage.setItem(scopedTelegraphCacheKey(otherThread, 'alice'), ids(Date.now()));
    await mount();
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
  });

  it('a sweep overtaken by an account switch leaves the next account’s entry alone', async () => {
    _setTestAccountScopedStorageFlag(true);
    const bobs = scopedTelegraphCacheKey(otherThread, 'bob');
    const listed = defer<readonly string[]>();
    jest.spyOn(AsyncStorage, 'getAllKeys').mockReturnValueOnce(listed.promise as Promise<string[]>);
    fetchMock().mockResolvedValue(reply([]));
    await mount();
    await act(async () => signIn('bob', 'second'));
    await AsyncStorage.multiSet([[bobs, ids(Date.now())], [telegraphCacheKey(otherThread), plaintext()]]);
    await act(async () => listed.resolve([bobs, telegraphCacheKey(otherThread)]));
    await tick();
    expect(await AsyncStorage.getAllKeys()).toEqual([bobs]);
  });

  it('leaving a thread is not undone by a cache write already in flight', async () => {
    _setTestAccountScopedStorageFlag(true);
    const key = scopedTelegraphCacheKey(threadId, 'alice');
    const slow = defer<string | null>();
    jest.spyOn(AsyncStorage, 'getItem').mockReturnValueOnce(slow.promise);
    await mount();
    await clearTelegraphSuggestionsCache(threadId);
    await act(async () => slow.resolve(null));
    await tick();
    expect(await AsyncStorage.getItem(key)).toBeNull();
  });
});
