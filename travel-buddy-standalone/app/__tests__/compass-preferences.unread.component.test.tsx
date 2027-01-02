/**
 * Compass preferences that cannot be read or saved.
 *
 * The page showed its defaults after a failed read, as if they were the person's own, and the first tap
 * on a chip replaced the stored interests with that one. Now a tap sends its one entry; the page still
 * shows no choices that it could not read, and an answer that holds only the change empties nothing.
 *
 *   P1  unread: no choices, a retry, and nothing is sent; then the stored ones
 *   P2  an answer that holds only the change does not empty the other lists
 *   P3  a save that failed is told, and the page shows what is stored
 *   P4  quick taps arrive in order, and an older answer does not undo a newer tap
 *   P5  the visibility switch shows what the ranking uses, and moves only when the ranking took it
 *   P6  after a change of account nothing of the person before is sent or shown
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import CompassPreferences from '../compass-preferences.tsx';
import { setDiscoveryViewerFromSession } from '../../src/services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../src/services/__tests__/observedOwnerSessionFixture.ts';

let mockViewer = 'mira';
// NOTE: intentionally exhaustive; the viewer and the SDK stub below share one identity.
jest.mock('../../src/context/SessionContext', () => ({ useSession: () => ({ userId: mockViewer, configured: true, isAuthed: true }) }));
// NOTE: intentionally exhaustive; real observer, fake SDK transport.
jest.mock('../../src/lib/supabase', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: {
    listeners,
    getSession: async () => ({ data: { session: { user: { id: mockViewer } } } }),
    onAuthStateChange: (listener: unknown) => {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  } } };
});
// NOTE: intentionally exhaustive; a synthetic token for whoever is signed in.
jest.mock('../../src/services/apiToken.ts', () => ({
  freshToken: async () => require('../../src/services/__tests__/observedOwnerSessionFixture.ts').observedOwnerAccessToken(mockViewer, 'first'),
}));
// NOTE: intentionally exhaustive; the Rent a Buddy section has its own suite.
jest.mock('../../src/hooks/useRentABuddyFlag', () => ({ useRentABuddyFlag: () => ({ enabled: false, loading: false }) }));
// NOTE: intentionally exhaustive; the tab bar's animated context is not under test.
jest.mock('../../src/hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => undefined }));
// NOTE: intentionally exhaustive; inset hooks have no native side under jest.
jest.mock('../../src/hooks/useBottomInset', () => ({ PlainBottomFiller: () => null }));
// NOTE: intentionally exhaustive; the nudges panel is not under test.
jest.mock('../../src/features/live/SenseNudgesPanel', () => ({ SenseNudgesPanel: () => null }));
// NOTE: intentionally exhaustive; no SafeAreaProvider is mounted.
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual<object>('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentionally exhaustive; no navigation happens here.
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn() }, useFocusEffect: jest.fn() }));

type Row = Record<string, unknown>;
type Call = { method: string; path: string; body: Row | null; who: string };
const rows: Record<string, Row> = {};
/** The visibility switch as the ranking has it. Nobody without an entry has switched it off. */
let ranking: Record<string, boolean>;
let calls: Call[];
/** What the pretend server does with the next request of a kind; without an entry it works. */
let next: Record<string, Array<(work: () => unknown) => Promise<{ status: number; body: unknown }>>>;
const kindOf = (method: string, path: string) =>
  path.endsWith('/boost-visibility') ? 'boost' : path.endsWith('/me/preferences') ? (method === 'GET' ? 'read' : 'save') : 'other';
const busy = async () => ({ status: 503, body: { error: 'db_error' } });

const originalFetch = global.fetch;
const origin = process.env.EXPO_PUBLIC_API_BASE_URL;
let alert: jest.SpyInstance;

function signIn(id: string) {
  mockViewer = id;
  setDiscoveryViewerFromSession(id);
  seedObservedOwnerSession(id, 'first');
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  rows.mira = { user_id: 'mira', interests: ['beach', 'culture'], safety_preference: 'very_safe', delayed_post_default: false };
  rows.noor = { user_id: 'noor', interests: ['art'], safety_preference: 'standard' };
  ranking = { mira: false };
  calls = [];
  next = {};
  signIn('mira');
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  global.fetch = jest.fn(async (url: string, init: { method?: string; body?: string; headers: Record<string, string> }) => {
    const path = new URL(url).pathname;
    const method = init.method ?? 'GET';
    const who = JSON.parse(Buffer.from(init.headers.Authorization.split('.')[1], 'base64url').toString()).sub as string;
    const body = init.body ? JSON.parse(init.body) as Row : null;
    const kind = kindOf(method, path);
    calls.push({ method, path, body, who });
    const work = () => {
      if (kind === 'save') {
        const { list_changes: lists = {}, ...rest } = body as { list_changes?: Record<string, { add?: string[]; remove?: string[] }> };
        rows[who] = { ...rows[who], ...rest };
        for (const [list, { add = [], remove = [] }] of Object.entries(lists)) {
          rows[who][list] = [...((rows[who][list] as string[] | undefined) ?? []).filter((one) => !remove.includes(one)), ...add];
        }
      }
      if (kind === 'boost') { ranking[who] = body!.enabled as boolean; return { ok: true }; }
      return { preferences: { ...rows[who], boost_visibility_enabled: ranking[who] ?? true } };
    };
    const { status, body: answer } = kind === 'other' ? await busy()
      : await (next[kind]?.shift() ?? (async (w: () => unknown) => ({ status: 200, body: w() })))(work);
    return { ok: status < 400, status, url, redirected: false, headers: new Headers(), json: async () => answer } as unknown as Response;
  }) as unknown as typeof fetch;
});
afterEach(() => {
  alert.mockRestore();
  global.fetch = originalFetch;
  if (origin === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = origin;
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
});

const FAILED = 'Your Compass preferences could not be loaded. Nothing you saved was changed.';
const chip = (name: string) => screen.queryByRole('button', { name });
const picked = (name: string) => chip(name)?.props.accessibilityState?.selected as boolean | undefined;
/** A press that does not wait for its save: fireEvent.press would. */
const tap = (name: string) => act(async () => { chip(name)!.props.onClick({ stopPropagation: () => {} }); });
const saves = () => calls.filter((c) => kindOf(c.method, c.path) === 'save').map((c) => c.body);
const open = async () => { const view = await render(<CompassPreferences />); await waitFor(() => expect(picked('beach')).toBe(true)); return view; };
function later() {
  let go!: () => void;
  const gate = new Promise<void>((resolve) => { go = resolve; });
  return { go: () => act(async () => { go(); }), answer: async (work: () => unknown) => { await gate; return { status: 200, body: work() }; } };
}

it('P1 shows no choices after a failed read, and the stored ones after a retry', async () => {
  next.read = [busy];
  await render(<CompassPreferences />);
  await screen.findByText(FAILED);
  expect(chip('beach')).toBeNull();
  expect(chip('food')).toBeNull();
  expect(screen.queryAllByRole('switch')).toHaveLength(0);
  expect(saves()).toEqual([]);

  await fireEvent.press(screen.getByLabelText('Try again'));
  await waitFor(() => expect(picked('beach')).toBe(true));
  expect(screen.queryByText(FAILED)).toBeNull();
  await fireEvent.press(chip('food')!);
  await waitFor(() => expect(saves()).toEqual([{ list_changes: { interests: { add: ['food'] } } }]));
  expect(alert).not.toHaveBeenCalled();
});

it('P2 an answer that holds only the change does not empty the other lists', async () => {
  await open();
  next.save = [async (work) => { work(); return { status: 200, body: { preferences: { user_id: 'mira', delayed_post_default: true } } }; }];
  await fireEvent(screen.getByRole('switch', { name: 'Use delayed posting by default' }), 'valueChange', true);
  await waitFor(() => expect(saves()).toHaveLength(1));
  await waitFor(() => expect(picked('beach')).toBe(true));
  await fireEvent.press(chip('food')!);
  await waitFor(() => expect(saves()).toHaveLength(2));
  expect(saves()[1]).toEqual({ list_changes: { interests: { add: ['food'] } } });
  expect(rows.mira.interests).toEqual(['beach', 'culture', 'food']);
});

it.each([
  ['was not stored', busy, false],
  ['was stored, but its answer was lost', async (work: () => unknown) => { work(); return busy(); }, true],
])('P3 a change that %s is told, and the page shows what is stored', async (_what, answer, on) => {
  await open();
  next.save = [answer];
  await fireEvent.press(chip('food')!);
  await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
  expect(alert).toHaveBeenCalledWith('Check your settings', expect.stringContaining('could not confirm'));
  await waitFor(() => expect(picked('food')).toBe(on));
  expect(picked('beach')).toBe(true);
});

it('P3 when nothing can be read any more, the last known choices stay', async () => {
  await open();
  next.save = [busy];
  next.read = [busy];
  await fireEvent.press(chip('food')!);
  await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(picked('food')).toBe(false));
  expect(picked('beach')).toBe(true);
  expect(screen.queryByText(FAILED)).toBeNull();
});

it('P4 quick taps arrive in order, and an older answer does not undo a newer tap', async () => {
  await open();
  const [first, second] = [later(), later()];
  next.save = [first.answer, second.answer];
  await tap('food');
  await tap('art');
  await waitFor(() => expect(saves()).toHaveLength(1));
  expect([picked('food'), picked('art')]).toEqual([true, true]);
  await first.go();
  await waitFor(() => expect(saves()).toHaveLength(2));
  expect(saves()[1]).toEqual({ list_changes: { interests: { add: ['art'] } } });
  expect([picked('food'), picked('art')]).toEqual([true, true]);
  await second.go();
  await waitFor(() => expect(rows.mira.interests).toEqual(['beach', 'culture', 'food', 'art']));
  expect([picked('food'), picked('art')]).toEqual([true, true]);
});

it('P5 the visibility switch moves only when the ranking took it', async () => {
  await open();
  const boost = () => screen.getByRole('switch', { name: "Boost my visibility when I'm active" });
  next.boost = [busy];
  await fireEvent(boost(), 'valueChange', true);
  await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(boost().props.value).toBe(false));
  expect(saves()).toEqual([]);

  await fireEvent(boost(), 'valueChange', true);
  await waitFor(() => expect(boost().props.value).toBe(true));
  await waitFor(() => expect(ranking.mira).toBe(true));
  // Stored once: a second copy could say something else than the ranking does.
  expect(saves()).toEqual([]);
  expect(alert).toHaveBeenCalledTimes(1);
});

it('P5 a switch that was stored although its answer was lost is shown as the ranking has it', async () => {
  await open();
  const boost = () => screen.getByRole('switch', { name: "Boost my visibility when I'm active" });
  expect(boost().props.value).toBe(false);
  next.boost = [async (work) => { work(); return busy(); }];
  await fireEvent(boost(), 'valueChange', true);
  await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(boost().props.value).toBe(true));
  expect(ranking.mira).toBe(true);
});

it.each([['the server says so', undefined], ['an older server says nothing of it', { user_id: 'mira', interests: ['beach'] }]])('P5 somebody who never chose is shown as on, because the ranking counts them so (%s)', async (_how, answer) => {
  ranking = {};
  if (answer) next.read = [async () => ({ status: 200, body: { preferences: answer } })];
  await open();
  expect(screen.getByRole('switch', { name: "Boost my visibility when I'm active" }).props.value).toBe(true);
});

it('P6 after a change of account nothing of the person before is sent or shown', async () => {
  const view = await open();
  const first = later();
  next.save = [first.answer];
  await tap('food');
  await tap('nature');
  await waitFor(() => expect(saves()).toHaveLength(1));
  await act(async () => { signIn('noor'); });
  await view.rerender(<CompassPreferences />);
  await first.go();
  await waitFor(() => expect(picked('art')).toBe(true));
  expect(picked('beach')).toBe(false);
  expect(picked('food')).toBe(false);
  expect(calls.filter((c) => c.who === 'noor' && c.method !== 'GET')).toEqual([]);
  expect(rows.noor.interests).toEqual(['art']);
});
