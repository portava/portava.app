/**
 * Coming back from Settings, where a traveler may just have withdrawn their location: nothing that reads again
 * then may send the position they had a moment ago (roadmap 278, 291). Discover's lists, its event posts and
 * Live Pulse are real here; the services stand for the server.
 */
import React from 'react';
import { AppState } from 'react-native';
import { NavigationContext } from '@react-navigation/native';
import { act, render, renderHook } from '@testing-library/react-native';
import { getLivePulseItems } from '../../services/livePulse.ts';
import { getDiscoveryFeed } from '../../services/discovery.ts';
import { DiscoveryEventPostsRail } from '../../components/discovery/DiscoveryEventPostsRail.tsx';
import { answerPermissionWith, notePositionHeld } from '../positionHeld.ts';
import { useLivePulse } from '../useLivePulse.ts';
import { useReadOnReturn } from '../useRefreshOnReturn.ts';

jest.mock('../../services/livePulse.ts', () => ({ ...jest.requireActual('../../services/livePulse.ts'), getLivePulseItems: jest.fn() }));
// NOTE: intentionally exhaustive — the rail asks only for the feed; the real module imports Supabase.
jest.mock('../../services/discovery.ts', () => ({ getDiscoveryFeed: jest.fn() }));
// NOTE: intentionally exhaustive — outcomes are not under test.
jest.mock('../useRankOutcome.ts', () => ({ useRankOutcome: () => ({ reportTap: jest.fn() }) }));

/** The phone's answer, which useActiveLocation passes on. */
const permission = jest.fn();
const pulse = getLivePulseItems as jest.Mock;
const feed = getDiscoveryFeed as jest.Mock;
const HERE = { lat: 30.267153, lng: -97.743057 };
const NOWHERE = { lat: null, lng: null };
type At = { lat: number | null; lng: number | null };

let apps: ((state: string) => void)[] = [];
const app = (...states: string[]) => act(async () => { for (const state of states) for (const tell of [...apps]) tell(state); });
const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const away = async (ms = 61_000) => { await app('background'); await wait(ms); };

beforeEach(() => {
  jest.useFakeTimers();
  apps = [];
  notePositionHeld(false);
  answerPermissionWith(permission);
  permission.mockReset().mockResolvedValue('granted');
  pulse.mockReset().mockResolvedValue({ ok: true, items: [], sessionId: null });
  feed.mockReset().mockResolvedValue({ ok: true, data: { posts: [], sessionId: null } });
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((type: string, listener: (state: string) => void) => {
    if (type === 'change') apps.push(listener);
    return { remove: () => { apps = apps.filter((other) => other !== listener); } };
  }) as never);
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

describe('a list that reads again on return', () => {
  const open = async (read: jest.Mock, at: At = HERE, options = {}) =>
    renderHook(({ lat, lng }: At) => useReadOnReturn(() => read(lat, lng)), { initialProps: at, ...options });

  it('reads at once when the permission stands', async () => {
    const read = jest.fn();
    await open(read);
    await away();
    await app('active');
    expect(read.mock.calls).toEqual([[HERE.lat, HERE.lng]]);
  });

  it('waits until a withdrawn position is gone, and reads once with what is there then', async () => {
    const read = jest.fn();
    notePositionHeld(true);
    const list = await open(read);
    await away();
    permission.mockResolvedValue('denied');
    await app('active');
    await wait(1_500);
    expect(read).not.toHaveBeenCalled();
    notePositionHeld(false); // LocationContext takes it away, and the page follows
    await list.rerender(NOWHERE);
    await wait(10_000);
    expect(read.mock.calls).toEqual([[null, null]]);
  });

  it('sends nothing while the phone does not answer, and asks anew when the page comes to the front', async () => {
    const read = jest.fn();
    const focus: (() => void)[] = [];
    const page = { isFocused: () => true, addListener: (type: string, listener: () => void) => { if (type === 'focus') focus.push(listener); return () => {}; } };
    const wrapper = ({ children }: { children: React.ReactNode }) => <NavigationContext.Provider value={page as never}>{children}</NavigationContext.Provider>;
    await open(read, HERE, { wrapper });
    await away();
    permission.mockReturnValue(new Promise(() => {}));
    await app('active');
    await wait(60_000);
    expect(read).not.toHaveBeenCalled();
    permission.mockResolvedValue('granted');
    await act(async () => { for (const tell of focus) tell(); });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('reads once for two quick returns', async () => {
    const read = jest.fn();
    await open(read, NOWHERE);
    await away();
    permission.mockResolvedValue('denied');
    await app('active');
    await wait(500);
    await app('background', 'active');
    await wait(10_000);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('reads nothing once the page is gone', async () => {
    const read = jest.fn();
    const list = await open(read);
    await away();
    permission.mockResolvedValue('denied');
    await app('active');
    await list.unmount();
    await wait(10_000);
    expect(read).not.toHaveBeenCalled();
  });
});

it('asks for the event posts of Discover without a position that was withdrawn while away', async () => {
  notePositionHeld(true);
  const rail = await render(<DiscoveryEventPostsRail destination="Austin" {...HERE} />);
  expect(feed).toHaveBeenCalledTimes(1);
  await away();
  feed.mockClear();
  permission.mockResolvedValue('denied');
  await app('active');
  await wait(0);
  notePositionHeld(false);
  await rail.rerender(<DiscoveryEventPostsRail destination="Austin" {...NOWHERE} />);
  await wait(10_000);
  expect(feed.mock.calls.map(([asked]) => [asked.lat, asked.lng])).toEqual([[null, null]]);
});

describe('Live Pulse', () => {
  const open = async (at: At = HERE) => {
    const rail = await renderHook(({ lat, lng }: At) => useLivePulse({ context: 'nearMe', lat, lng }), { initialProps: at });
    expect(pulse).toHaveBeenCalledTimes(1);
    pulse.mockClear();
    return rail;
  };
  const sent = () => pulse.mock.calls.map(([asked]) => [asked.lat, asked.lng]);

  it('reads every three minutes while the app is in front', async () => {
    await open();
    await wait(180_000);
    expect(sent()).toEqual([[HERE.lat, HERE.lng]]);
  });

  it('does not read while the app is away, and without the withdrawn position after it', async () => {
    notePositionHeld(true);
    const rail = await open();
    await away(200_000);
    expect(sent()).toEqual([]);
    permission.mockResolvedValue('denied');
    await app('active');
    await wait(0);
    notePositionHeld(false);
    await rail.rerender(NOWHERE);
    await wait(10_000);
    expect(sent()).toEqual([[null, null]]);
  });

  it('reads once on a return after a tick was missed, when the permission stands', async () => {
    await open();
    await away(200_000);
    await app('active');
    await wait(0);
    expect(sent()).toEqual([[HERE.lat, HERE.lng]]);
  });

  it('sends no position on a later tick either while the phone does not answer', async () => {
    await open();
    await away(1_000);
    permission.mockReturnValue(new Promise(() => {}));
    await app('active');
    await wait(600_000);
    expect(sent()).toEqual([]);
  });
});
