/**
 * What was read for this account stays when it is read again without an answer.
 *
 * usePassport reads everything again on focus and on pull to refresh. Without a connection that set `error`, and the
 * page put "Could not load your passport" in the place of a Passport that stood open; a part that failed alone was
 * emptied. Now both stay, and `notRefreshed` says that they may be old. Three things must not stay: anything of another
 * account, anything after the server said no, and what was never read.
 *
 * The real hook runs; its requests, the session and the saved copy are doubles.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, cleanup, render } from '@testing-library/react-native';

let mockUser: string | null = 'me';
let mockSaved: object | null = null;
const mockProfile = jest.fn(), mockPostcards = jest.fn(), mockStamps = jest.fn(), mockMemories = jest.fn(), mockSuggestions = jest.fn();

jest.mock('../../lib/supabase.ts', () => ({ ...jest.requireActual('../../lib/supabase.ts'), isSupabaseConfigured: true }));
// NOTE: intentionally exhaustive: the real one reaches the login on import, and only the account is needed here.
jest.mock('../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: mockUser }) }));
jest.mock('../../services/profile.ts', () => ({
  ...jest.requireActual('../../services/profile.ts'),
  getMyProfile: () => mockProfile(), getMyPassportPostcards: () => mockPostcards(),
}));
jest.mock('../../services/passportStamps.ts', () => ({
  ...jest.requireActual('../../services/passportStamps.ts'),
  getMyPassportStamps: (...a: unknown[]) => mockStamps(...a), getMyPassportMemories: () => mockMemories(), getMyPassportSuggestions: () => mockSuggestions(),
}));
jest.mock('../useSnapshotCache.ts', () => ({
  ...jest.requireActual('../useSnapshotCache.ts'),
  useSnapshotCache: () => ({ snapshot: mockSaved, isStale: false, save: jest.fn(), clear: jest.fn() }),
}));

import { _buildKey } from '../snapshotCacheUtils.ts';
import { usePassport, type PassportState } from '../usePassport.ts';

const stamp = (id: string) => ({ id, stampType: 'city', city: id });
const ME = { id: 'me', handle: 'me', name: 'Me' };
const read = { profile: { ok: true, data: ME }, cards: { ok: true, data: [{ id: 'card' }] }, stamps: { ok: true, data: [stamp('a')], total: 2 }, memories: { ok: true, data: [{ id: 'memory' }] } };
const offline = { ok: false, data: null, errorKind: 'network_unreachable', message: 'Network unavailable' };
const no = { ok: false, data: null, errorKind: 'forbidden', message: 'This account is not available.' };

let state!: PassportState;
/** Whatever was drawn, for whom: a frame of somebody else's data counts, also when the next one is right. */
let drawn: { user: string | null; state: PassportState }[] = [];
function Page() {
  const now = usePassport();
  React.useLayoutEffect(() => { state = now; drawn.push({ user: mockUser, state: now }); });
  return null;
}
const answers = (next: Partial<Record<keyof typeof read, unknown>>) => {
  mockProfile.mockResolvedValue(next.profile ?? read.profile); mockPostcards.mockResolvedValue(next.cards ?? read.cards);
  mockStamps.mockResolvedValue(next.stamps ?? read.stamps); mockMemories.mockResolvedValue(next.memories ?? read.memories);
};
const nothing = { profile: offline, cards: offline, stamps: offline, memories: offline };
const open = async () => { const page = await render(<Page />); await act(async () => {}); return page; };
const again = () => act(async () => { state.reload(); });
const shown = () => ({ who: state.profile?.id ?? null, cards: state.postcards.length, stamps: state.stampsNew.length, old: state.stamps.length, memories: state.memories.length });
const ALL = { who: 'me', cards: 1, stamps: 1, old: 1, memories: 1 };
const EMPTY = { cards: 0, stamps: 0, old: 0, memories: 0 };
const unread = () => ({ cards: state.postcardsUnreadable, stamps: state.stampsError, memories: state.memoriesUnreadable });
const ALL_READ = { cards: false, stamps: null, memories: false }, NONE_READ = { cards: true, stamps: 'initial', memories: true };

beforeEach(() => { mockUser = 'me'; mockSaved = null; drawn = []; answers({}); mockSuggestions.mockResolvedValue({ ok: true, data: [] }); });
afterEach(cleanup);

it('without a connection everything stays, and is said to be old until it was read again', async () => {
  await open();
  expect(state.notRefreshed).toBe(false);
  answers(nothing);
  await again();
  expect(shown()).toEqual(ALL);
  expect(unread()).toEqual(ALL_READ);
  expect({ error: state.error, notRefreshed: state.notRefreshed, reading: state.reading, loading: state.loading }).toEqual({ error: null, notRefreshed: true, reading: false, loading: false });
  answers({ cards: { ok: true, data: [] } });
  await again();
  expect(state.notRefreshed).toBe(false);
  expect(shown()).toEqual({ ...ALL, cards: 0 }); // read, and empty: that is an answer
});

it.each(['cards', 'stamps', 'memories'] as const)('a part that fails alone stays too: %s', async (part) => {
  await open();
  answers({ [part]: { ok: false, message: 'API 500' } });
  await again();
  expect(shown()).toEqual(ALL);
  expect(unread()).toEqual(ALL_READ);
  expect(state.notRefreshed).toBe(true);
  answers({});
  await again();
  expect(state.notRefreshed).toBe(false);
});

it('stamps that stay are paged on from where they end', async () => {
  await open();
  answers(nothing);
  await again();
  mockStamps.mockResolvedValue({ ok: true, data: [stamp('b')], total: 2 });
  await act(async () => { state.loadMoreStamps(); });
  expect(mockStamps).toHaveBeenLastCalledWith({ offset: 1 });
  expect(state.stampsNew.map((s) => s.id)).toEqual(['a', 'b']);
});

it('a first read that fails shows nothing, and keeps saying so while it is asked again', async () => {
  answers(nothing);
  await open();
  expect(shown()).toEqual({ who: null, ...EMPTY });
  expect(unread()).toEqual(NONE_READ);
  expect({ error: state.error, notRefreshed: state.notRefreshed }).toEqual({ error: 'Network unavailable', notRefreshed: false });
  drawn = [];
  await again();
  expect(drawn.every((frame) => frame.state.error === 'Network unavailable')).toBe(true); // without it the page asked a signed-in person to sign in
  expect(drawn.some((frame) => frame.state.reading)).toBe(true);
  answers({});
  await again();
  expect(state.error).toBeNull();
  expect(shown()).toEqual(ALL);
});

it('a part that was never read is still one that did not load', async () => {
  answers({ memories: { ok: false, message: 'API 500' } });
  await open();
  await again();
  expect(unread()).toEqual({ ...ALL_READ, memories: true });
  expect(state.notRefreshed).toBe(false); // the part says it itself
});

describe('a no', () => {
  it.each([['the account was closed', no], ['the login was refused', { ...no, errorKind: 'unauthenticated' }], ['it is not known what happened', { ok: false, data: null, message: 'Unauthorized' }]])('takes everything: %s', async (_why, answer) => {
    await open();
    answers({ ...nothing, profile: answer });
    await again();
    expect(state.error).not.toBeNull();
    expect(state.notRefreshed).toBe(false);
    expect({ cards: state.postcards.length, stamps: state.stampsNew.length, old: state.stamps.length, memories: state.memories.length }).toEqual(EMPTY);
    expect(unread()).toEqual(NONE_READ);
  });

  it('takes it too when it comes after the parts', async () => {
    await open();
    answers(nothing);
    let answer!: (value: unknown) => void;
    mockProfile.mockReturnValue(new Promise((yes) => { answer = yes; }));
    await again();
    expect(state.memories).toHaveLength(1);
    await act(async () => { answer(no); });
    expect(state.error).not.toBeNull();
    expect(state.memories).toHaveLength(0);
    expect(unread()).toEqual(NONE_READ);
  });

  it('is not taken back by losing the connection, only by a good answer', async () => {
    await open();
    answers({ ...nothing, profile: no });
    await again();
    answers(nothing);
    await again();
    expect(state.error).not.toBeNull();
    expect(state.notRefreshed).toBe(false);
    answers({});
    await again();
    expect(state.error).toBeNull();
    expect(shown()).toEqual(ALL);
  });

  it('takes the saved copy of this account too: without a connection it would open the Passport again', async () => {
    const key = _buildKey('passport-v2', 'me'), other = _buildKey('passport-v2', 'you');
    await AsyncStorage.setItem(key, 'saved'); await AsyncStorage.setItem(other, 'saved');
    await open();
    answers(nothing);
    await again();
    expect(await AsyncStorage.getItem(key)).toBe('saved'); // no answer is not a no
    answers({ ...nothing, profile: no });
    await again();
    expect(state.error).not.toBeNull();
    expect(await AsyncStorage.getItem(key)).toBeNull();
    expect(await AsyncStorage.getItem(other)).toBe('saved');
  });
});

describe('a part that is never answered', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });
  const never = () => new Promise<never>(() => {});
  const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

  // Until every part has ended, "Retry" and "Try again" cannot be pressed.
  it.each([['stamps', mockStamps, { stamps: 'initial', memories: false }], ['memories', mockMemories, { stamps: null, memories: true }]] as const)('ends after 10 seconds, so that it can be asked again: %s', async (_part, ask, missing) => {
    answers({ profile: offline });
    ask.mockImplementation(never);
    await render(<Page />);
    await wait(9_999);
    expect({ error: state.error, reading: state.reading }).toEqual({ error: 'Network unavailable', reading: true });
    await wait(1);
    expect({ error: state.error, reading: state.reading }).toEqual({ error: 'Network unavailable', reading: false });
    expect(state.sectionLoading).toEqual({ postcards: false, stamps: false, memories: false });
    expect(unread()).toEqual({ cards: false, ...missing });
  });

  it('keeps what was read before, and says that it is old', async () => {
    await render(<Page />);
    await wait(0);
    expect(shown()).toEqual(ALL);
    mockStamps.mockImplementation(never); mockMemories.mockImplementation(never);
    await again();
    await wait(10_000);
    expect(shown()).toEqual(ALL);
    expect({ notRefreshed: state.notRefreshed, reading: state.reading }).toEqual({ notRefreshed: true, reading: false });
  });

  it('and so does the next page of stamps', async () => {
    await render(<Page />);
    await wait(0);
    mockStamps.mockImplementation(never);
    await act(async () => { state.loadMoreStamps(); });
    expect(state.loadingMoreStamps).toBe(true);
    await wait(10_000);
    expect({ loading: state.loadingMoreStamps, error: state.stampsError, stamps: state.stampsNew.length }).toEqual({ loading: false, error: 'more', stamps: 1 });
  });
});

it.each([['no token could be had to ask with', 'unauthenticated'], ['the server is in trouble', 'degraded_unavailable']])('%s: that is no answer about the account', async (_why, errorKind) => {
  await open();
  answers({ ...nothing, profile: { ok: false, data: null, errorKind, message: 'Please sign in', unanswered: true } });
  await again();
  expect(state.error).toBeNull();
  expect(shown()).toEqual(ALL);
  expect(state.notRefreshed).toBe(true);
});

describe.each([['another account', 'you'], ['nobody, after signing out', null]])('%s', (_who, next) => {
  it.each([['answers', {}], ['no answers', nothing]] as const)('never sees what was read before, with %s', async (_with, then) => {
    const page = await open();
    answers(nothing);
    await again();
    expect(shown()).toEqual(ALL);
    mockUser = next; drawn = [];
    answers(next ? { ...then, ...(then === nothing ? {} : { profile: { ok: true, data: { ...ME, id: next } } }) } : { ...nothing, profile: { ...no, errorKind: 'unauthenticated' } });
    await act(async () => { page.rerender(<Page />); });
    const first = drawn.find((frame) => frame.user === next)!.state;
    expect({ who: first.profile, cards: first.postcards, stamps: first.stampsNew, old: first.stamps, memories: first.memories, notRefreshed: first.notRefreshed, error: first.error }).toEqual({ who: null, cards: [], stamps: [], old: [], memories: [], notRefreshed: false, error: null });
    expect(drawn.some((frame) => frame.state.profile?.id === 'me')).toBe(false);
    if (!next || then === nothing) { expect(shown()).toEqual({ who: null, ...EMPTY }); expect(state.error).not.toBeNull(); }
    else expect(state.profile?.id).toBe(next);
  });
});

describe('the saved copy', () => {
  const saved = { profile: ME, postcards: [{ id: 'saved' }], stamps: [stamp('saved')], memories: [{ id: 'saved' }] };

  it('stays open without a connection', async () => {
    mockSaved = saved;
    answers(nothing);
    await open();
    expect(shown()).toEqual(ALL);
    expect(unread()).toEqual(ALL_READ);
    expect({ error: state.error, notRefreshed: state.notRefreshed }).toEqual({ error: null, notRefreshed: true });
  });

  it('comes in the place of a first read that had already failed, but not after a no', async () => {
    answers(nothing);
    const page = await open();
    expect(state.error).toBe('Network unavailable');
    mockSaved = saved;
    await act(async () => { page.rerender(<Page />); });
    expect(shown()).toEqual(ALL);
    expect(unread()).toEqual(ALL_READ);
    expect(state.error).toBeNull();
    await page.unmount();

    mockSaved = null;
    answers({ ...nothing, profile: no });
    const refused = await open();
    mockSaved = { ...saved };
    await act(async () => { refused.rerender(<Page />); });
    expect(state.error).not.toBeNull();
    expect(state.memories).toHaveLength(0);
  });

  it('is said to be old where the reading had already failed, although the profile is new', async () => {
    let answer!: (value: unknown) => void;
    answers({ cards: offline });
    mockProfile.mockReturnValue(new Promise((yes) => { answer = yes; }));
    const page = await open();
    expect(unread()).toEqual({ ...ALL_READ, cards: true });
    mockSaved = saved;
    await act(async () => { page.rerender(<Page />); });
    expect(state.postcards.map((c) => c.id)).toEqual(['saved']);
    await act(async () => { answer(read.profile); });
    expect({ error: state.error, notRefreshed: state.notRefreshed }).toEqual({ error: null, notRefreshed: true });
    answers({});
    await again();
    expect(state.notRefreshed).toBe(false);
  });

  it('is not said to be old when only other parts of it were used', async () => {
    mockProfile.mockReturnValue(new Promise(() => {}));
    const page = await open();
    mockSaved = saved;
    await act(async () => { page.rerender(<Page />); });
    expect(state.notRefreshed).toBe(false);
  });

  it('does not cover a part that was read before it came', async () => {
    mockProfile.mockReturnValue(new Promise(() => {}));
    const page = await open();
    expect(state.postcards.map((c) => c.id)).toEqual(['card']);
    mockSaved = saved;
    await act(async () => { page.rerender(<Page />); });
    expect(state.profile?.id).toBe('me');
    expect(state.postcards.map((c) => c.id)).toEqual(['card']);
  });
});
