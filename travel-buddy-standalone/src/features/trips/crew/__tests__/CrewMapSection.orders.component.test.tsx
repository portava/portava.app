/**
 * Location sharing against a small model of the server, in several hundred generated orders of events: a press, the
 * background, a new mount after a failed token refresh, a lost answer, a 503, a refusal, and changes that the server
 * carries out only after the app has given up on them. The real section, hooks, service, record and observer run; only
 * the token, the network and the SDK are replaced. The seeds are fixed, so a failure names an order that can be run again.
 *
 * In the second half of the orders the person also uses another phone, which starts, stops and changes Ghost Mode and the
 * visibility at any time, while the reads of this one are lost and fail.
 *
 * At every moment: if the server has this person more visible than the screen says, the screen carries a warning. Only
 * what the other phone has changed may be missing, for less than two polls (`UNSEEN_MS`), whether the reads work or not,
 * and not at all if it was changed while this section was hidden. And while a read of the shares is on its way, the warning
 * about a share that is not shown may be missing (Stop is there), because the answer decides in a few seconds.
 * In the end, with a working connection and once nothing can arrive any more: the screen says what the server has, and
 * Stop ends the share that runs (one is started if there is none).
 */
import React from 'react';
import { AppState } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { CrewMapSection } from '../CrewMapSection.tsx';
import { freshToken } from '../../../../services/apiToken.ts';
import { openDiscoveryLease, setDiscoveryViewerFromSession } from '../../../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, observedOwnerAccessToken, seedObservedOwnerSession } from '../../../../services/__tests__/observedOwnerSessionFixture.ts';

jest.mock('../../../../lib/supabase.ts', () => require('../../../../services/__tests__/observedAuthStub.ts'));
jest.mock('../../../../services/apiToken.ts', () => ({ ...jest.requireActual('../../../../services/apiToken.ts'), freshToken: jest.fn() }));
// NOTE: intentionally narrow. The screen has the focus throughout.
jest.mock('expo-router', () => ({ useFocusEffect: (start: () => () => void) => require('react').useEffect(start, [start]) }));
// NOTE: intentionally exhaustive. Nobody is blocked.
jest.mock('../../../../context/BlockedIdsContext.tsx', () => ({
  useBlockedIds: () => ({ blockedIds: new Set(), blockerIds: new Set(), addBlock: jest.fn(), isLoading: false }),
}));
// NOTE: intentional stub. Reads the API.
jest.mock('../ArrivalBoard.tsx', () => ({ ArrivalBoard: () => null }));
// NOTE: intentional stub. Reads the API.
jest.mock('../CrewCallCard.tsx', () => ({ CrewCallCard: () => null }));
// NOTE: intentional stub. Reads the API.
jest.mock('../TripNearbyCard.tsx', () => ({ TripNearbyCard: () => null }));

const mine = observedOwnerAccessToken('me', 's');
const token = freshToken as jest.Mock;
const LEVELS = ['hidden', 'arrived_only', 'city_only', 'neighborhood', 'nearby'];
const LABEL: Record<string, string> = { hidden: 'Hidden', arrived_only: 'Arrived only', city_only: 'City only', neighborhood: 'Neighborhood', nearby: 'Nearby' };
const mate = { userId: 'mate', name: 'Mate', handle: 'mate', avatarUrl: null, statusLabel: 'not_shared', areaLabel: null, planCheckInStatus: null,
  safeReturnActive: false, liveShareActive: false, liveShareExpiresAt: null, ghostMode: false, updatedAt: null, canReceiveLiveShare: true };

/** Numbers that are the same in every run (mulberry32). */
function numbers(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { chance: (p: number) => next() < p, upTo: (n: number) => next() * n, pick: <T,>(all: readonly T[]): T => all[Math.floor(next() * all.length)]! };
}

const realFetch = global.fetch, realWarn = console.warn, listeners = new Set<(state: string) => void>();
let log: string[] = [];

/** Two polls of the crew map. */
const UNSEEN_MS = 60_000;

async function order(seed: number, second = false) {
  const { chance, upTo, pick } = numbers(seed);
  const older = chance(0.3); // a server that does not say how late it writes
  const latest = older ? 299_000 : 54_000;
  const server = { ghost: chance(0.5), visibility: pick(LEVELS), share: null as string | null, sessions: 0, ends: 0 };
  let calm = false, down = false, pendingShareReads = 0, startsToCome = 0, lastWord: 'stop' | null = null, visible = true, late = 0;
  const begun = Date.now();
  /** When the other phone made what the server has now, on a clock that stands still while nobody looks; null: this one did. */
  const elsewhere: Record<'ghost' | 'visibility' | 'share', number | null> = { ghost: null, visibility: null, share: null };
  let hidden = 0, since = 0, using = second, changedElsewhere = 0;
  const looked = () => (visible ? Date.now() : since) - hidden;
  const unseen = (what: keyof typeof elsewhere) => elsewhere[what] !== null && looked() - elsewhere[what]! < UNSEEN_MS;
  const note = (text: string) => log.push(`${((Date.now() - begun) / 1000).toFixed(1)} s ${text}`);
  log = [`order ${seed}${older ? ', older server' : ''}: ghost ${server.ghost}, ${server.visibility}`];
  token.mockReset().mockResolvedValue(mine);

  global.fetch = ((url: string, init: { method?: string; body?: string; signal?: AbortSignal; headers: Record<string, string> }) => {
    const path = String(url).split('/crew/')[1]!;
    const answer = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body });
    return new Promise((yes, no) => {
      const lose = () => no(new TypeError('Network request failed'));
      init.signal?.addEventListener('abort', lose);
      if (!init.headers.Authorization) { yes(answer(401, { error: 'unauthenticated' })); return; }
      if (!init.method) {
        const shares = path === 'live-shares';
        if (shares) { pendingShareReads++; const done = () => { pendingShareReads--; }; void Promise.resolve().then(() => settled.then(done, done)); }
        const settled = new Promise<void>((over) => { const end = yes, lost = no; yes = (v) => { end(v); over(); }; no = (e) => { lost(e); over(); }; });
        const how = calm ? 'ok' : down ? 'lost' : pick(['ok', 'ok', 'ok', 'ok', 'lost', '503', 'never'] as const);
        if (how === 'never') return;
        setTimeout(() => {
          if (how === 'lost') { lose(); return; }
          if (how === '503') { yes(answer(503, { error: 'degraded_unavailable' })); return; }
          const limit = older ? {} : { lateWriteSeconds: 40 };
          const body = shares ? { liveShares: server.share ? [{ userId: 'me', sessionId: server.share, startedAt: '', visibilityLevel: 'nearby',
            expiresAt: new Date(server.ends).toISOString(), allowedMemberIds: ['mate'] }] : [], ...limit }
            : path === 'location-preferences' ? { ghostModeEnabled: server.ghost, defaultVisibility: server.visibility, ...limit }
            : { featureEnabled: true, totalCount: 1, members: [mate] };
          setTimeout(() => yes(answer(200, body)), calm ? 50 : upTo(6_000)); // read now, heard later
        }, calm ? 50 : upTo(3_000));
        return;
      }
      const start = path === 'live-share/start';
      let own: string | null = null;
      const land = () => {
        if (start) { own = server.share = `share-${++server.sessions}`; server.ends = Date.now() + 3_600_000; startsToCome--; elsewhere.share = null; }
        else if (path === 'live-share/stop') { server.share = null; elsewhere.share = null; }
        else if (init.method === 'PUT') { server.visibility = JSON.parse(init.body!).defaultVisibility; elsewhere.visibility = null; }
        else { server.ghost = path.endsWith('enable'); elsewhere.ghost = null; }
        note(`lands: ${path} ${init.body && !start ? init.body : ''}`);
      };
      const done = () => yes(answer(start ? 201 : 200, { ok: true, sessionId: own, expiresAt: new Date(server.ends).toISOString() }));
      const how = calm ? 'ok' : down ? 'lost' : pick(['ok', 'ok', 'slow', 'lost', 'late', 'late', 'late', '503', 'late503', 'late503', 'refused', ...(start ? ['surely not'] as const : [])] as const);
      note(`sent: ${path} ${init.body && !start ? init.body : ''} -> ${how}`);
      if (start && !['lost', '503', 'refused', 'surely not'].includes(how)) startsToCome++;
      if (how === 'ok' || how === 'slow') setTimeout(() => { land(); setTimeout(done, calm ? 50 : upTo(1_000)); }, calm ? 50 : upTo(how === 'ok' ? 1_000 : 13_000));
      else if (how === 'refused') setTimeout(() => yes(answer(403, { error: 'forbidden' })), upTo(4_000)); else if (how === 'surely not') setTimeout(() => yes(answer(503, { error: 'degraded_unavailable', reason: 'not_started' })), upTo(4_000));
      else {
        // The answer is lost, comes as a 503, or never; the change lands long after that, or never.
        if (how !== 'late' || chance(0.5)) setTimeout(() => { if (how.endsWith('503')) yes(answer(503, { error: 'db_error' })); else lose(); }, upTo(10_000));
        if (how.startsWith('late')) { late++; setTimeout(land, upTo(latest)); }
      }
    });
  }) as never;

  /** The other phone, whose changes always arrive. It has its own numbers, so it does not change what this one does. */
  const other = numbers(seed + 1_000_000);
  function changeElsewhere() {
    const what = other.pick(['ghost', 'ghost', 'visibility', 'start', 'start', 'stop'] as const);
    if (what === 'ghost') server.ghost = !server.ghost;
    else if (what === 'visibility') server.visibility = other.pick(LEVELS);
    else if (what === 'stop') server.share = null;
    else { server.share = `share-${++server.sessions}`; server.ends = Date.now() + 3_600_000; lastWord = null; }
    elsewhere[what === 'start' || what === 'stop' ? 'share' : what] = looked();
    changedElsewhere++;
    note(`the other phone: ${what} -> ghost ${server.ghost}, ${server.visibility}, ${server.share}`);
  }
  function goOn() { setTimeout(() => { if (!using) return; changeElsewhere(); goOn(); }, other.upTo(100_000)); }
  if (second) goOn();

  /** What stands on the screen. */
  function look() {
    const texts: string[] = [];
    let ghost: boolean | null = null, visibility: string | null = null, stop = false, stopping = false; // a Stop that can be pressed, or one on its way
    const textIn = (node: any): string => (typeof node === 'string' ? node : (node?.children ?? []).map(textIn).join(''));
    const walk = (node: any, chosen: boolean): void => {
      if (typeof node === 'string') { texts.push(node); if (chosen) visibility = LEVELS.find(l => LABEL[l] === node) ?? visibility; return; }
      if (!node || /Modal/.test(node.type)) return; // the sheet has choices with the same names
      if (node.props?.accessibilityRole === 'button' && /^Stop sharing$|^Stopping…$/.test(textIn(node))) { if (textIn(node) === 'Stopping…') stopping = true; else if (!node.props.accessibilityState?.disabled) stop = true; }
      if (node.props?.accessibilityLabel === 'Ghost Mode') ghost = node.props.value;
      for (const child of node.children ?? []) walk(child, chosen || node.props?.accessibilityState?.selected === true);
    };
    const tree = screen.toJSON();
    for (const node of Array.isArray(tree) ? tree : [tree]) walk(node, false);
    const says = (what: RegExp) => texts.some(text => what.test(text));
    return { ghost: ghost as boolean | null, visibility: visibility as string | null, share: says(/^Temporary location sharing$/), stop, stopping, offer: says(/^Share location temporarily$/),
      settingsWarning: says(/^Saving\. You may already be visible\.$|^It may still arrive, so you may be visible\.$|^You may be visible\.$|^Could not check your location settings again\./), shareWarning: says(/may still be on|you may be visible\. While|may be visible to the people|change who sees you/), texts };
  }
  const fail = (what: string): never => { throw new Error(`${what}\n${[...log, `screen: ${look().texts.filter(x => x.length > 12).join(' | ')}`].join('\n')}`); };
  function check() {
    if (!visible) return;
    const now = look();
    if (now.ghost === true && !server.ghost && !now.settingsWarning && !unseen('ghost')) fail('Ghost Mode is shown as on; it is off, and nothing warns');
    if (now.visibility && LEVELS.indexOf(server.visibility) > LEVELS.indexOf(now.visibility) && !now.settingsWarning && !unseen('visibility')) fail(`"${now.visibility}" is shown; it is ${server.visibility}, and nothing warns`);
    if (server.share && !now.share && !unseen('share')) {
      if (!(now.stop || now.stopping) || now.offer) fail('a share runs, and there is no Stop');
      if (!now.shareWarning && !pendingShareReads) fail('a share runs that is not shown, and nothing warns');
    }
  }
  const wait = async (ms: number) => {
    for (let left = ms; left > 0; left -= 2_500) { await act(async () => { await jest.advanceTimersByTimeAsync(Math.min(left, 2_500)); }); check(); }
  };
  const app = (state: 'background' | 'active') => act(async () => {
    if (state === 'active' && !visible) {
      for (const what of ['ghost', 'visibility', 'share'] as const) if (elsewhere[what] !== null && elsewhere[what]! >= looked()) elsewhere[what] = -Infinity;
      hidden += Date.now() - since;
    } else if (visible) since = Date.now();
    visible = state === 'active'; Object.defineProperty(AppState, 'currentState', { value: state, configurable: true });
    for (const listener of [...listeners]) listener(state);
  });
  /** Discovery becomes anonymous, so the section is mounted anew. */
  const remount = () => act(async () => { openDiscoveryLease(null); });
  const signedInAgain = () => act(async () => { setDiscoveryViewerFromSession('me'); });

  const press = async (at: Parameters<typeof fireEvent.press>[0] | null) => { if (at) await act(async () => { fireEvent.press(at); }); };
  const close = () => press(screen.queryByLabelText('Close live sharing settings'));
  const actions: Record<string, () => Promise<unknown>> = {
    ghost: async () => { await close(); const toggle = screen.queryByLabelText('Ghost Mode'); if (toggle) await act(async () => { fireEvent(toggle, 'valueChange', !toggle.props.value); }); },
    visibility: async () => { await close(); await press(screen.queryByRole('button', { name: LABEL[pick(LEVELS)]! })); },
    start: async () => { // the sheet may still be open after a try that failed
      if (!screen.queryByLabelText('Start sharing')) await press(screen.queryByText('Share location temporarily'));
      const go = screen.queryByLabelText('Start sharing');
      if (!go || go.props.accessibilityState?.busy) return;
      lastWord = null;
      await press(go);
      if (chance(0.7)) await close();
    },
    stop: async () => { await close(); const stop = screen.queryByText('Stop sharing'); if (stop && startsToCome) lastWord = 'stop'; await press(stop); },
    refresh: async () => { await close(); await press(screen.queryByLabelText('Refresh crew map')); },
    away: async () => { await app('background'); await wait(upTo(60_000)); if (chance(0.3)) await remount(); await app('active'); },
    remount: async () => { if (chance(0.5)) token.mockResolvedValue(null); await remount(); await wait(upTo(8_000)); token.mockResolvedValue(mine); },
    back: async () => { token.mockResolvedValue(mine); await signedInAgain(); },
    outage: async () => { down = true; await wait(upTo(50_000)); down = false; },
  };

  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
  const view = await render(<CrewMapSection tripId="trip" />);
  await wait(chance(0.8) ? 5_000 : 500);
  for (let step = 0; step < 16; step++) {
    const name = pick(['ghost', 'ghost', 'ghost', 'visibility', 'visibility', 'start', 'start', 'start', 'stop', 'stop', 'stop', 'refresh', 'away', 'away', 'remount', 'back', 'outage']);
    note(name);
    await actions[name]!();
    check();
    await wait(upTo(chance(0.6) ? 4_000 : 45_000));
  }
  note('a working connection');
  calm = true; down = false;
  await actions.back!();
  // The last request may still be on its way for fifteen seconds; then it may arrive for a while; then a poll or two.
  await wait(15_000 + (older ? 300_000 : 55_000) + 65_000);
  if (second) { using = false; await wait(35_000); same(); }
  // The other phone goes on, one change at a time: the next poll shows each of them.
  for (let n = 0; second && n < 4; n++) { await wait(other.upTo(30_000)); changeElsewhere(); await wait(35_000); same(); }
  same();
  function same() {
    const now = look();
    if (now.ghost !== server.ghost || now.visibility !== server.visibility) fail(`in the end: ${server.ghost}, ${server.visibility}`);
    if (now.share !== (server.share !== null) || now.stop !== now.share || now.stopping || now.offer === now.share) fail(`in the end the server has ${server.share ? 'a' : 'no'} share`);
    if (now.settingsWarning || now.shareWarning) fail('in the end a warning is left');
  }
  if (lastWord === 'stop' && server.share) fail('Stop was pressed while the start could still arrive, and the share runs');
  if (!server.share) { await actions.start!(); await close(); await wait(2_500); }
  if (!server.share || !look().share) fail('a start with a working connection did not share');
  await press(screen.getByText('Stop sharing'));
  await wait(2_500);
  if (server.share) fail('Stop was pressed with a working connection, and the share still runs');
  same();
  await view.unmount();
  jest.clearAllTimers(); jest.clearAllMocks(); // React Native's own mocks remember every call, millions of them here
  return { late, changedElsewhere };
}

beforeEach(() => {
  jest.useFakeTimers();
  console.warn = () => {}; // every lost answer is logged, thousands of them here
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_name: string, listener: (state: string) => void) => {
    listeners.add(listener); return { remove: () => listeners.delete(listener) };
  }) as never);
});
afterEach(() => { global.fetch = realFetch; console.warn = realWarn; jest.useRealTimers(); jest.restoreAllMocks(); listeners.clear(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); });

const EACH = 40;
async function orders(first: number, second: boolean) {
  let late = 0, elsewhere = 0;
  for (let seed = first; seed < first + EACH; seed++) {
    seedObservedOwnerSession('me', 's'); setDiscoveryViewerFromSession('me');
    const had = await order(seed, second);
    late += had.late; elsewhere += had.changedElsewhere;
    disposeObservedOwnerSession(); // the record ends with the login
  }
  expect(late).toBeGreaterThan(EACH); // most orders hold a change that lands late
  return elsewhere;
}
it.each(Array.from({ length: 10 }, (_, n) => n * EACH + 1))(`orders %i and the ${EACH - 1} after it`, async (first) => { await orders(first, false); }, 120_000);

it.each(Array.from({ length: 10 }, (_, n) => n * EACH + 1001))(`with a second phone, orders %i and the ${EACH - 1} after it`, async (first) => {
  expect(await orders(first, true)).toBeGreaterThan(EACH * 6);
}, 120_000);
