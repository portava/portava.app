/**
 * A failed token refresh makes Discovery anonymous while the account is still signed in, and a location share may be
 * running. The crew section must still check and stop it, or say that sharing may still be on. The real section,
 * hooks, service, observer and Discovery scope run here; only the token, the network and the SDK are replaced.
 */
import React from 'react';
import { AppState } from 'react-native';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import { CrewMapSection, OwnCrewShare } from '../CrewMapSection.tsx'; import { CrewSharesInView } from '../CrewSharesInView.tsx';
import { startLiveShare, stopLiveShare } from '../tripCrewLocation.ts';
import { useCrewSharing } from '../useCrewSharing.ts';
import { freshToken } from '../../../../services/apiToken.ts';
import { openDiscoveryLease, setDiscoveryViewerFromSession } from '../../../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerAccessToken, observedOwnerSession, seedObservedOwnerSession } from '../../../../services/__tests__/observedOwnerSessionFixture.ts';
import { clockTime } from '../../../../lib/dateTime/dayTime.ts';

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

const token = freshToken as jest.Mock;
const mine = observedOwnerAccessToken('me', 's');
const theirs = observedOwnerAccessToken('other', 'o');
const realFetch = global.fetch;
const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const press = (label: string) => act(async () => { await fireEvent.press(screen.getByText(label)); });
const startOpen = 'Your request to share is not confirmed yet. You may be visible to the people you chose.';
const startStopped = /^Your request to share may still arrive after your Stop, so you may be visible\./;
const unchecked = 'Could not check your active shares. Sharing may still be on.';
const unconfirmed = 'Could not confirm that sharing stopped. Sharing may still be on. Try again.';

/** The accounts that share on this trip, as the server has it. */
let sharing: Set<string>;
let stops: (string | null)[];
/** The changes of settings that arrived. */
let changes: string[];
/** What the next Stop gets instead of an answer; it has arrived unless it is refused. */
let nextStop: 'lost' | 'open' | 'refused' | null;
/** What a path answers instead, until it is taken out again. A change has arrived, unless it is refused. */
type Instead = 'open' | 'lost' | 503 | 'not_member' | 'forbidden';
let instead: Map<string, Instead>;
/** Every path that was asked for, in order. */
let asked: string[];
let ghost: boolean, ends: number, mates: object[], visibility: string;
/** What a newer server says about the time left of a share. */
let seconds: (() => number) | undefined;
/** What a newer server adds: how late it still writes, and to a refusal whether the person's own share runs. */
let newer: { lateWriteSeconds?: number; ownShareUnread?: boolean }, ownShare: object | null | undefined;
const all = ['live-shares', 'location-preferences'];
const reply = (how: Instead, paths = all) => { for (const path of paths) instead.set(path, how); };
const times = (path: string) => asked.filter((one) => one === path).length;
const refresh = () => act(async () => { await fireEvent.press(screen.getByLabelText('Refresh crew map')); });
const setGhost = (on: boolean) => act(async () => { await fireEvent(screen.getByLabelText('Ghost Mode'), 'valueChange', on); });
const isGhost = () => screen.getByLabelText('Ghost Mode').props.value;
const open = async () => { const view = await render(<CrewMapSection tripId="trip" />); await pass(0); return view; };
/** The app goes to the background and comes back. */
async function away() {
  const heard = jest.spyOn(AppState, 'addEventListener'), before = heard.mock.calls.length;
  const view = await open();
  const to = (state: string) => act(async () => {
    for (const [name, handler] of heard.mock.calls.slice(before)) if (name === 'change') (handler as (s: string) => void)(state);
  });
  return { view, to };
}
const who = (header?: string) => (header === `Bearer ${mine}` ? 'me' : header === `Bearer ${theirs}` ? 'other' : null);

beforeEach(() => {
  jest.useFakeTimers();
  setDiscoveryViewerFromSession('me');
  seedObservedOwnerSession('me', 's');
  token.mockReset().mockResolvedValue(mine);
  sharing = new Set(['me', 'other']); stops = []; changes = []; nextStop = null;
  instead = new Map(); asked = []; ghost = false; ends = Date.now() + 3_600_000; mates = []; visibility = 'nearby'; seconds = undefined; newer = {}; ownShare = undefined;
  global.fetch = jest.fn(async (url: string, init: { method?: string; body?: string; headers: Record<string, string> }) => {
    const user = who(init.headers.Authorization), path = String(url).split('/crew/')[1];
    const answer = (status: number, body: unknown) => ({ ok: status === 200, status, json: async () => body });
    if (path === 'live-share/stop') stops.push(user);
    asked.push(path);
    if (!user) return answer(401, { error: 'unauthenticated', message: 'Missing or malformed Authorization header' });
    const other = instead.get(path);
    if (other === 503) return answer(503, { error: 'degraded_unavailable' });
    if (other === 'not_member' || other === 'forbidden') return answer(403, { error: other, message: other, ...(path === 'live-shares' ? { ownShare, ...newer } : {}) });
    if (path.startsWith('ghost-mode/')) ghost = path.endsWith('enable');
    if (init.method === 'PUT') visibility = JSON.parse(init.body!).defaultVisibility;
    if (path === 'live-share/start') sharing.add(user);
    if (init.method && other) changes.push(`${user} ${init.method} ${path}`);
    if (other === 'lost') throw new TypeError('Network request failed');
    if (other === 'open') return new Promise(() => {});
    if (path === 'live-share/stop') {
      const how = nextStop; nextStop = null;
      if (how === 'refused') return answer(503, { error: 'degraded_unavailable' });
      sharing.delete(user);
      if (how === 'lost') throw new TypeError('Network request failed');
      return how === 'open' ? new Promise(() => {}) : answer(200, { ok: true });
    }
    if (path === 'live-shares') return answer(200, { liveShares: [...sharing].map(userId => ({ userId, sessionId: `of-${userId}`,
      expiresAt: new Date(ends).toISOString(), startedAt: new Date().toISOString(), visibilityLevel: 'nearby', secondsRemaining: seconds?.() })), ...newer });
    if (init.method) { changes.push(`${user} ${init.method} ${path}`); return answer(200, { ok: true }); }
    if (path === 'location-preferences') return answer(200, { defaultVisibility: visibility, ghostModeEnabled: ghost, ...newer });
    return answer(200, { featureEnabled: true, totalCount: mates.length, members: mates });
  }) as never;
});
afterEach(() => { global.fetch = realFetch; jest.useRealTimers(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); });

const mate = { userId: 'mate', name: 'Mate', handle: 'mate', avatarUrl: null, statusLabel: 'not_shared', areaLabel: null, planCheckInStatus: null,
  safeReturnActive: false, liveShareActive: false, liveShareExpiresAt: null, ghostMode: false, updatedAt: null, canReceiveLiveShare: true };

it('somebody who is only invited sees who is coming and that the areas come with joining; a member reads nothing of it', async () => {
  mates = [{ ...mate, statusLabel: 'location_hidden' }]; sharing.delete('me');
  const view = await open();
  expect(screen.getByText('Location hidden')).toBeTruthy(); // control: Ghost Mode of the other person
  expect(screen.getByText('Approximate area')).toBeTruthy();
  expect(screen.queryByText(/^Join the trip/)).toBeNull();
  await view.unmount();
  reply('not_member');
  await open();
  expect(screen.getByText('Mate')).toBeTruthy();
  expect(screen.getByText('After you join')).toBeTruthy();
  expect(screen.getByText('Join the trip to see the areas that they share.')).toBeTruthy();
  expect(screen.getByText('Location sharing is for people who have joined this trip.')).toBeTruthy();
  expect(screen.queryByText('Location hidden')).toBeNull();
  expect(screen.queryByText('Approximate area')).toBeNull(); // an empty map would say that nobody is anywhere
});

/** The section as it is after a Discovery request without a token. */
async function anonymous() {
  const view = await render(<CrewMapSection tripId="trip" />);
  await pass(0);
  token.mockResolvedValue(null);
  await act(async () => { openDiscoveryLease(null); });
  await pass(0);
  return view;
}

it('without a token it says that sharing may still be on; every press is an attempt, and one with a token stops it', async () => {
  await anonymous();
  expect(screen.getByText(unchecked)).toBeTruthy();
  await press('Stop sharing');
  await pass(0);
  expect(stops).toEqual([null]);
  expect(screen.getByText(unconfirmed)).toBeTruthy();
  expect(screen.queryByText(/Authorization header/)).toBeNull();
  token.mockResolvedValue(mine);
  await press('Stop sharing');
  await pass(0);
  expect(stops).toEqual([null, 'me']);
  expect([...sharing]).toEqual(['other']);
  expect(screen.queryByText('Stop sharing')).toBeNull();
  expect(screen.queryByText(/may still be on/)).toBeNull();
});

it('while Discovery is anonymous it shows this account\'s own share and settings, when they can be read, and changes them', async () => {
  await anonymous();
  token.mockResolvedValue(mine);
  await act(async () => { await fireEvent.press(screen.getByLabelText('Refresh crew map')); });
  await pass(0);
  expect(screen.getAllByText('Temporary location sharing')).toHaveLength(1); // not the other person's
  expect(screen.getByLabelText('Ghost Mode').props.value).toBe(false);
  for (const on of [true, false]) {
    await act(async () => { await fireEvent(screen.getByLabelText('Ghost Mode'), 'valueChange', on); });
    await pass(0);
    expect(screen.getByLabelText('Ghost Mode').props.value).toBe(on);
  }
  await press('City only');
  await pass(0);
  expect(changes).toEqual(['me POST ghost-mode/enable', 'me POST ghost-mode/disable', 'me PUT location-preferences']);
});

it('a press while nobody is known to be signed in says so instead of nothing', async () => {
  setDiscoveryViewerFromSession(null);
  disposeObservedOwnerSession();
  await render(<CrewMapSection tripId="trip" />);
  await pass(0);
  await press('Stop sharing');
  expect(screen.getByText('Could not check your sign-in. Sharing may still be on. Try again.')).toBeTruthy();
  expect(screen.getByText('Stop sharing')).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
});

it.each([['lost', false], ['refused', true]] as const)('after a Stop whose answer is %s, the warning follows what the server then shows', async (how, stays) => {
  await render(<CrewMapSection tripId="trip" />);
  await pass(0);
  nextStop = how;
  await press('Stop sharing');
  await pass(0);
  expect(screen.queryByText(unconfirmed) !== null).toBe(stays);
  expect(screen.queryByText('Stop sharing') !== null).toBe(stays);
});

it('a Stop that gets no answer ends, and can be pressed again', async () => {
  await render(<CrewMapSection tripId="trip" />);
  await pass(0);
  nextStop = 'open';
  await press('Stop sharing');
  sharing.add('me'); // it has not arrived after all
  expect(screen.getByText('Stopping…')).toBeTruthy();
  await pass(15_000);
  expect(screen.getByText(unconfirmed)).toBeTruthy();
  await press('Stop sharing');
  await pass(0);
  expect(stops).toEqual(['me', 'me']);
  expect(screen.queryByText('Stop sharing')).toBeNull();
});

it('a Stop is still sent when Discovery becomes anonymous while its token is fetched', async () => {
  await render(<CrewMapSection tripId="trip" />);
  await pass(0);
  let renew!: (value: string) => void;
  token.mockReturnValueOnce(new Promise((yes) => { renew = yes; }));
  await press('Stop sharing');
  await act(async () => { openDiscoveryLease(null); });
  await act(async () => { renew(mine); });
  await pass(0);
  expect(stops).toEqual(['me']);
});

it('a Stop never reaches another account, whose token or login comes first', async () => {
  token.mockResolvedValue(theirs); // the new login's token is there before the app has heard of the login
  expect(await stopLiveShare('trip')).toMatchObject({ ok: false });
  let renew!: (value: string) => void;
  token.mockReturnValueOnce(new Promise((yes) => { renew = yes; }));
  openDiscoveryLease(null);
  const stop = stopLiveShare('trip');
  emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('other', 'o'));
  renew(mine);
  expect(await stop).toMatchObject({ ok: false });
  expect(stops).toEqual([]);
});

it('nothing of one account stays for the next one', async () => {
  await anonymous();
  await press('Stop sharing');
  await pass(0);
  expect(screen.getByText(unconfirmed)).toBeTruthy();
  token.mockResolvedValue(theirs);
  await act(async () => { setDiscoveryViewerFromSession('other'); emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('other', 'o')); });
  await pass(0);
  expect(screen.queryByText(unconfirmed)).toBeNull();
  await press('Stop sharing');
  await pass(0);
  expect(stops).toEqual([null, 'other']);
  expect([...sharing]).toEqual(['me']);
});

it('starting a share without a token does not show the server\'s text about a header', async () => {
  token.mockResolvedValue(null);
  expect(await startLiveShare('trip', { duration: '15m', allowedMemberIds: ['mate'] })).toMatchObject({ ok: false, error: 'Could not check your sign-in. Try again.' });
});

describe('a press to hide goes out, or says why not', () => {
  it.each(['open', 503] as const)('after a Stop without an answer, while the reads answer %s', async (how) => {
    await open();
    nextStop = 'refused';
    reply(how);
    await press('Stop sharing');
    await setGhost(true);
    await pass(0);
    expect(changes).toEqual(['me POST ghost-mode/enable']);
    expect(isGhost()).toBe(true);
    await press('Hidden');
    await pass(0);
    expect(changes).toEqual(['me POST ghost-mode/enable', 'me PUT location-preferences'].slice(0, how === 503 ? 1 : 2)); // 503 also for this path: turned away, and said so
    expect(screen.queryByText('Could not confirm the change. Check your location settings again.') !== null).toBe(how === 503);
    await pass(60_000); // the reads are given up, and others follow
    expect(isGhost()).toBe(true);
    expect(screen.getByText(unconfirmed)).toBeTruthy();
  });

  it('a read that began before the change cannot undo it, however late it ends', async () => {
    await open();
    const real = (global.fetch as jest.Mock).getMockImplementation()!;
    let late: (() => void) | undefined;
    (global.fetch as jest.Mock).mockImplementation((url: string, init: object) => (String(url).endsWith('location-preferences')
      ? new Promise((yes) => { late ??= () => // only the first one: the section reads again after the change
        yes({ ok: true, status: 200, json: async () => ({ defaultVisibility: 'nearby', ghostModeEnabled: false }) }); }) : real(url, init)));
    await refresh();
    await setGhost(true);
    await pass(0);
    await act(async () => { late!(); });
    expect(isGhost()).toBe(true);
  });

  it('a second press while the first is being saved says that it was not sent; the first is given up in the end', async () => {
    await open();
    reply('open', ['ghost-mode/enable']);
    await setGhost(true);
    await press('Hidden');
    expect(screen.getByText('That choice was not sent, because an earlier change was still being saved. Try again.')).toBeTruthy();
    ghost = false; // it had not arrived
    await pass(15_000);
    expect(screen.getByText('Could not confirm the change. Check your location settings again.')).toBeTruthy();
    instead.clear();
    await setGhost(true);
    await pass(0);
    expect(isGhost()).toBe(true);
  });

  it.each([[false, 'me POST ghost-mode/disable'], [true, 'me POST ghost-mode/enable']])('after a change to Ghost Mode %s whose answer is lost, no read: nothing on screen says more hidden than it may be', async (on, sent) => {
    ghost = !on;
    await open();
    reply('lost', ['ghost-mode/enable', 'ghost-mode/disable', ...all]);
    await setGhost(on);
    await pass(0);
    expect(changes).toEqual([sent]);
    if (on) { expect(isGhost()).toBe(false); return; } // hiding can be tried again
    expect(screen.queryByLabelText('Ghost Mode')).toBeNull();
    expect(screen.getByText('Could not load location settings. Try again.')).toBeTruthy();
  });

  it('first reads that never answer are given up, and that is said', async () => {
    reply('open');
    await open();
    expect(screen.getByLabelText('Loading location settings')).toBeTruthy();
    await pass(15_000);
    expect(screen.getByText('Could not load location settings. Try again.')).toBeTruthy();
    expect(screen.getByText(unchecked)).toBeTruthy();
  });

  it('when the login has just ended, it says so', async () => {
    const view = await renderHook(() => useCrewSharing('trip'));
    await pass(0);
    emitObservedAuthEvent('SIGNED_OUT', null);
    await act(async () => { await view.result.current.save({ ghostModeEnabled: true }); });
    expect(view.result.current.warning).toBe('Could not check your sign-in, so nothing was changed. Try again.');
    expect(changes).toEqual([]);
  });
});

describe('somebody who is not a joined member', () => {
  const only = 'Location sharing is for people who have joined this trip.';
  const paths = [...all, 'live-share/stop', 'ghost-mode/enable'];
  function claimsNothing() {
    for (const gone of [/may still be on/, 'Stop sharing', /Try again/]) expect(screen.queryByText(gone)).toBeNull();
    expect(screen.queryByLabelText('Ghost Mode')).toBeNull();
  }

  it('is told no more than that, also when a later read gets no answer, and gets the controls after joining', async () => {
    sharing.delete('me');
    reply('not_member', paths);
    await open();
    expect(screen.getByText(only)).toBeTruthy();
    claimsNothing();
    reply(503);
    await refresh();
    await pass(0);
    expect(screen.queryByText(/may still be on/)).toBeNull();
    expect(screen.queryByText('Stop sharing')).toBeNull();
    instead.clear();
    await pass(30_000);
    expect(screen.queryByText(only)).toBeNull();
    expect(screen.getByLabelText('Ghost Mode')).toBeTruthy();
    expect(screen.getByText('Share location temporarily')).toBeTruthy();
  });

  /** An older server says nothing about the share, and lets only members stop one. */
  it.each(['a poll', 'the Stop', 'a change'])('was one, with a share: %s tells that it should have ended, when it does at the latest, and offers Stop until that is refused', async (way) => {
    await open();
    reply('not_member', paths);
    if (way === 'a poll') await pass(30_000);
    else {
      reply('open'); // only the press itself is answered
      if (way === 'the Stop') await press('Stop sharing'); else await setGhost(true);
      await pass(0);
    }
    expect(screen.getByText(`You are no longer a member of this trip. Your share should have been stopped. It ends at ${clockTime(ends)} at the latest.`)).toBeTruthy();
    expect(screen.queryByLabelText('Ghost Mode')).toBeNull();
    if (way !== 'the Stop') { expect(screen.queryByText('It cannot be stopped here.')).toBeNull(); await press('Stop sharing'); await pass(0); }
    expect(screen.getByText('It cannot be stopped here.')).toBeTruthy();
    claimsNothing();
  });

  it.each([['was one', true], ['is only invited', false]])('and %s, while their own share runs, is told so and stops it', async (_who, was) => {
    if (was) await open();
    reply('not_member', all);
    ownShare = { sessionId: 'of-me', expiresAt: new Date(ends).toISOString(), secondsRemaining: 3_600 };
    if (was) await pass(30_000); else await open();
    expect(screen.getByText(`You are not a member of this trip, but your location share is still running. It ends at ${clockTime(ends)} at the latest.`)).toBeTruthy();
    ownShare = null; // what the server says after the Stop
    await press('Stop sharing');
    await pass(0);
    expect(stops).toEqual(['me']);
    expect(sharing.has('me')).toBe(false);
    expect(screen.getByText(only)).toBeTruthy();
    claimsNothing();
  });

  it('was one, and the removal has stopped the share: nothing says that it runs', async () => {
    await open();
    reply('not_member', all); ownShare = null;
    await pass(30_000);
    expect(screen.getByText(only)).toBeTruthy();
    expect(screen.queryByText(/It ends at/)).toBeNull();
    claimsNothing();
  });

  it.each([['on opening', null], ['after a share was seen', 'of-me']])('whose share the server cannot read is told so, with Stop, until there is an answer: %s', async (_when, before) => {
    reply('not_member', all);
    if (before) { ownShare = { sessionId: before, expiresAt: new Date(ends).toISOString(), secondsRemaining: 3_600 }; await open(); }
    ownShare = undefined; newer = { lateWriteSeconds: 40, ownShareUnread: true };
    if (before) await pass(30_000); else await open();
    const unsure = 'You are not a member of this trip. Could not check whether your location share is still running.';
    expect(screen.getByText(unsure)).toBeTruthy();
    expect(screen.getByText('Stop sharing')).toBeTruthy();
    reply(503);
    await pass(30_000);
    expect(screen.getByText(unsure)).toBeTruthy();
    await press('Stop sharing');
    await pass(0);
    expect(stops).toEqual(['me']);
    expect(screen.getByText(only)).toBeTruthy();
    claimsNothing();
    reply('not_member', all);
    await pass(61_000); // it holds for a short time only
    expect(screen.getByText(unsure)).toBeTruthy();
    ownShare = null; newer = { lateWriteSeconds: 40 };
    await pass(30_000);
    expect(screen.getByText(only)).toBeTruthy();
    claimsNothing();
  });

  it('and learns it from a refused change, while the shares could not be read: Stop stays', async () => {
    reply(503, ['live-shares']);
    await open();
    expect(screen.getByText(unchecked)).toBeTruthy();
    reply('not_member', ['ghost-mode/enable']); reply(503);
    await setGhost(true);
    await pass(0);
    expect(screen.queryByLabelText('Ghost Mode')).toBeNull();
    expect(screen.getByText('Stop sharing')).toBeTruthy();
  });

  it('a request to share that was sent before the removal may still arrive: Stop is there until it cannot', async () => {
    mates = [mate]; sharing.delete('me'); newer = { lateWriteSeconds: 40 };
    await open();
    reply(503, ['live-share/start']); // it has not arrived yet
    await press('Share location temporarily');
    await act(async () => { await fireEvent.press(screen.getByLabelText('Start sharing')); });
    reply('not_member', all); ownShare = null;
    await pass(30_000);
    expect(screen.getByText(startOpen)).toBeTruthy();
    expect(screen.getByText('Stop sharing')).toBeTruthy();
    await pass(30_000);
    expect(screen.queryByText(startOpen)).toBeNull();
    claimsNothing();
  });

  it('on an older server, too; when it cannot arrive any more, its share would end at that time at the latest', async () => {
    mates = [mate]; sharing.delete('me');
    await open();
    reply(503, ['live-share/start']); // it has not arrived yet
    await press('Share location temporarily');
    await act(async () => { await fireEvent.press(screen.getByLabelText('Start sharing')); });
    reply('not_member', paths);
    await pass(30_000);
    expect(screen.getByText(startOpen)).toBeTruthy();
    expect(screen.getByText('Stop sharing')).toBeTruthy();
    await pass(271_000);
    expect(screen.queryByText(startOpen)).toBeNull();
    expect(screen.getByText(/^You are no longer a member of this trip\. Your share should have been stopped\. It ends at .* at the latest\.$/)).toBeTruthy();
    expect(screen.getByText('Stop sharing')).toBeTruthy();
  });

  it('a read that began while this person was one does not bring the controls back', async () => {
    sharing.delete('me');
    await open();
    const real = (global.fetch as jest.Mock).getMockImplementation()!, late: (() => void)[] = [];
    (global.fetch as jest.Mock).mockImplementation((url: string, init: object) => (/live-shares|location-preferences/.test(url)
      ? new Promise((yes) => { late.push(() => yes(real(url, init))); }) : real(url, init)));
    await refresh();
    reply('not_member', ['ghost-mode/enable']);
    await setGhost(true);
    await pass(0);
    await act(async () => { late.slice(0, 2).forEach((answer) => answer()); });
    expect(screen.getByText(only)).toBeTruthy();
    claimsNothing();
  });

  it('was one, but had stopped sharing: no share is mentioned', async () => {
    await open();
    await press('Stop sharing');
    await pass(0);
    reply('not_member', paths);
    await refresh();
    await pass(0);
    expect(screen.getByText(only)).toBeTruthy();
    claimsNothing();
  });

  it('another refusal, such as of a suspended account, says nothing about a share that may run: the warning stays', async () => {
    reply('forbidden');
    await open();
    expect(screen.getByText(unchecked)).toBeTruthy();
    expect(screen.getByText('Stop sharing')).toBeTruthy();
  });
});

describe('a confirmed Stop', () => {
  const quiet = () => { expect(screen.queryByText(/may still be on/)).toBeNull(); expect(screen.queryByText('Stop sharing')).toBeNull(); };

  it('stays confirmed while the reads fail, also after the app was away, until an answer shows a share', async () => {
    const app = await away();
    reply(503);
    await press('Stop sharing');
    await pass(0);
    quiet();
    await refresh();
    await pass(0);
    quiet();
    await app.to('background');
    await app.to('active');
    await pass(0);
    quiet();
    instead.clear(); sharing.add('me');
    await pass(30_000); // the settings are missing, so it asks again
    expect(screen.getByText('Temporary location sharing')).toBeTruthy();
    reply(503);
    await pass(30_000);
    expect(screen.getByText(unchecked)).toBeTruthy(); // that Stop is long past
  });

  it('says nothing about a share that was started afterwards and got no answer', async () => {
    mates = [mate];
    await open();
    await press('Stop sharing');
    await pass(0);
    reply('lost', ['live-share/start']);
    reply(503);
    await press('Share location temporarily');
    await act(async () => { await fireEvent.press(screen.getByLabelText('Start sharing')); });
    await pass(0);
    expect(sharing.has('me')).toBe(true);
    expect(screen.getByText(unchecked)).toBeTruthy();
    expect(screen.getByText('Stop sharing')).toBeTruthy();
  });

  it('while hidden or closed nothing is asked', async () => {
    const app = await away();
    await app.to('background');
    asked = [];
    await pass(120_000);
    expect(asked).toEqual([]);
    await app.to('active');
    await pass(30_000);
    expect(times('live-shares')).toBe(2);
    await app.view.unmount();
    asked = [];
    await pass(120_000);
    expect(asked).toEqual([]);
  });
});

describe('it asks again by itself, together with the crew map', () => {
  it('a warning goes when the server says that nothing runs; until then it does not flicker', async () => {
    await open();
    nextStop = 'lost';
    reply(503);
    await press('Stop sharing');
    await pass(0);
    expect(screen.getByText(unconfirmed)).toBeTruthy();
    reply('open');
    await pass(30_000);
    expect(screen.getByText(unconfirmed)).toBeTruthy();
    instead.clear();
    await pass(30_000);
    expect(screen.queryByText(/may still be on/)).toBeNull();
    expect(screen.queryByText('Stop sharing')).toBeNull();
    expect(screen.getByText('Share location temporarily')).toBeTruthy();
  });

  it('shares that could not be read are read again, and the text stays meanwhile', async () => {
    reply(503);
    await open();
    reply('open');
    await refresh();
    expect(screen.getByText(unchecked)).toBeTruthy();
    await pass(30_000);
    expect(screen.getByText(unchecked)).toBeTruthy();
    expect(screen.queryByLabelText('Loading location settings')).toBeNull();
    instead.clear();
    await pass(30_000);
    expect(screen.getByText('Temporary location sharing')).toBeTruthy();
  });

  it('a share that ended elsewhere goes; one question each time, also when nothing runs', async () => {
    await open();
    await pass(90_000);
    expect([times('live-shares'), times('map')]).toEqual([4, 4]);
    sharing.delete('me');
    await pass(30_000);
    expect(screen.queryByText('Temporary location sharing')).toBeNull();
    asked = [];
    await pass(120_000);
    expect([times('live-shares'), times('map')]).toEqual([4, 4]);
  });

  it('at the end of a share it asks at once; on a phone that is ahead it only follows the map', async () => {
    ends = Date.now() + 40_000;
    const view = await open();
    await pass(39_000);
    expect(times('live-shares')).toBe(2);
    sharing.delete('me');
    await pass(1_500);
    expect(screen.queryByText('Temporary location sharing')).toBeNull();
    await view.unmount();
    sharing.add('me'); ends = Date.now() - 60_000; asked = [];
    await open();
    await pass(60_000);
    expect([times('live-shares'), times('map')]).toEqual([3, 3]);
    expect(screen.getByText('Stop sharing')).toBeTruthy();
  });
});

const old = 'Could not check your location settings again. If you changed them on another phone, you may be visible.';
const unsaved = 'Could not confirm the change. Check your location settings again.';
const chosen = (name: string) => screen.getByRole('button', { name }).props.accessibilityState.selected;

describe('a change of settings without an answer', () => {
  beforeEach(() => { sharing.delete('me'); });
  /** Ghost Mode is turned off, which arrives; its answer is lost and the check that follows stays open. */
  async function ghostOffUnheard() {
    ghost = true;
    await open();
    reply('lost', ['ghost-mode/disable']);
    reply('open', ['location-preferences']);
    await setGhost(false);
    await pass(0);
    expect(screen.getByText(unsaved)).toBeTruthy();
  }

  it('is checked again when another change succeeds, although that dropped the open check', async () => {
    await ghostOffUnheard();
    instead.clear();
    await press('City only');
    await pass(0);
    expect(isGhost()).toBe(false);
    expect(chosen('City only')).toBe(true);
    expect(screen.queryByText(unsaved)).toBeNull();
  });

  it('keeps its warning until an answer has come, and claims no privacy meanwhile', async () => {
    await ghostOffUnheard();
    const real = (global.fetch as jest.Mock).getMockImplementation()!;
    (global.fetch as jest.Mock).mockImplementation((url: string, init: { method?: string }) => (init.method === 'PUT'
      ? Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) }) : real(url, init)));
    await press('City only');
    visibility = 'city_only';
    await pass(0);
    expect(screen.getByText(unsaved)).toBeTruthy();
    await pass(15_000); // that check is given up as well
    expect(screen.queryByLabelText('Ghost Mode')).toBeNull();
    expect(screen.getByText(unsaved)).toBeTruthy();
    instead.clear();
    await pass(30_000);
    expect(isGhost()).toBe(false);
    expect(screen.queryByText(unsaved)).toBeNull();
  });

  it('whose check fails too is asked about again with the crew map', async () => {
    await open();
    reply('lost', ['location-preferences']);
    await press('Hidden');
    await pass(0);
    expect(chosen('Nearby')).toBe(true);
    expect(screen.getByText(unsaved)).toBeTruthy();
    instead.clear();
    await pass(30_000);
    expect(chosen('Hidden')).toBe(true);
    expect(screen.queryByText(unsaved)).toBeNull();
    asked = [];
    await pass(60_000);
    expect(times('location-preferences')).toBe(2);
  });

  it('warns of nothing once a read shows that it was saved', async () => {
    await open();
    reply('lost', ['ghost-mode/enable']);
    await setGhost(true);
    await pass(0);
    expect(isGhost()).toBe(true);
    expect(screen.queryByText(unsaved)).toBeNull();
  });

  const notInEffect = 'Your last change is not in effect. The settings below are current.';
  it.each([['Refresh', undefined], ['the next choice', 40]])('may still arrive for a while, and is asked about; then it is said once that it did not, until %s', async (way, lateWriteSeconds) => {
    newer = { lateWriteSeconds };
    await open();
    reply(503, ['ghost-mode/enable']);
    await setGhost(true);
    await pass(0);
    expect(isGhost()).toBe(false);
    expect(screen.getByText(unsaved)).toBeTruthy();
    expect(screen.getByText('It may still arrive.')).toBeTruthy();
    asked = [];
    const limit = lateWriteSeconds ? 55_000 : 300_000; // an older server does not say how late it writes
    await pass(limit - 1_000);
    expect(times('location-preferences')).toBe(Math.floor((limit - 1_000) / 30_000));
    expect(screen.getByText(unsaved)).toBeTruthy();
    await pass(1_500);
    expect(screen.queryByText(unsaved)).toBeNull();
    expect(screen.getByText(notInEffect)).toBeTruthy();
    asked = [];
    await pass(60_000);
    expect(times('location-preferences')).toBe(2);
    expect(screen.getByText(notInEffect)).toBeTruthy();
    if (way === 'Refresh') await refresh(); else await press('City only');
    await pass(0);
    expect(screen.queryByText(notInEffect)).toBeNull();
    expect(isGhost()).toBe(false);
  });

  it('that is refused is said to be without effect at once', async () => {
    await open();
    reply('forbidden', ['ghost-mode/enable']);
    await setGhost(true);
    await pass(0);
    expect(screen.getByText(notInEffect)).toBeTruthy();
    expect(screen.queryByText(unsaved)).toBeNull();
    await pass(60_000);
    expect(screen.getByText(notInEffect)).toBeTruthy();
    reply(503);
    await pass(30_000);
    expect(screen.getByText('Your last change is not in effect.')).toBeTruthy(); // the settings may not be current
    expect(screen.getByText(old)).toBeTruthy();
    instead.clear(); ghost = true; // by now the other phone has done it
    await pass(30_000);
    expect(isGhost()).toBe(true);
    expect(screen.queryByText(/not in effect/)).toBeNull();
  });

  /** Ghost Mode is turned off, but the server is slow: it does that `ms` later, whatever the app does meanwhile. */
  async function slowGhostOff(ms: number) {
    const app = await away();
    const real = (global.fetch as jest.Mock).getMockImplementation()!;
    (global.fetch as jest.Mock).mockImplementation((url: string, init: { method?: string }) => (String(url).endsWith('ghost-mode/disable')
      ? new Promise((yes) => { setTimeout(() => yes(real(url, init)), ms); }) : real(url, init)));
    await setGhost(false);
    return app;
  }

  it.each([['the background', 5_000], ['a new mount', 5_000], ['the background', 100_000], ['a new mount', 100_000]])('is not forgotten through %s: %i ms later the screen shows it', async (way, ms) => {
    ghost = true;
    const app = await slowGhostOff(ms);
    if (way === 'the background') { await app.to('background'); await app.to('active'); } else await act(async () => { openDiscoveryLease(null); });
    await pass(1_000);
    expect(screen.getByText('Saving. You may already be visible.')).toBeTruthy(); // the read still shows Ghost Mode on
    if (ms > 15_000) { await pass(15_000); expect(isGhost()).toBe(true); expect(screen.getByText('It may still arrive, so you may be visible.')).toBeTruthy(); }
    await pass(ms + 15_000);
    expect(isGhost()).toBe(false);
    expect(screen.queryByText(/may (already )?be visible/)).toBeNull();
    expect(screen.queryByText(unsaved)).toBeNull();
  });

  it('is not taken for done when a later change to the same value was', async () => {
    ghost = true;
    await open();
    reply(503, ['ghost-mode/disable']); // it has not arrived yet
    await setGhost(false);
    await pass(0);
    instead.clear();
    for (const on of [true, false, true]) { await setGhost(on); await pass(0); }
    expect(isGhost()).toBe(true);
    expect(screen.getByText('It may still arrive, so you may be visible.')).toBeTruthy();
  });

  it('to turn Ghost Mode off: it is not said to hide the running share any more', async () => {
    sharing.add('me'); ghost = true;
    await open();
    expect(screen.getByText('Ghost Mode hides this share until you turn it off.')).toBeTruthy();
    reply(503, ['ghost-mode/disable']); // it has not arrived yet
    await setGhost(false);
    await pass(0);
    expect(isGhost()).toBe(true);
    expect(screen.queryByText('Ghost Mode hides this share until you turn it off.')).toBeNull();
  });

  it('that was undone may still arrive after that; Ghost Mode is not promised until it cannot', async () => {
    ghost = true; newer = { lateWriteSeconds: 40 };
    await open();
    reply(503, ['ghost-mode/disable']); // it has not arrived yet
    await setGhost(false);
    await pass(0);
    instead.clear();
    await setGhost(true);
    await pass(0);
    expect(isGhost()).toBe(true);
    expect(screen.getByText('It may still arrive, so you may be visible.')).toBeTruthy();
    ghost = false; // now
    await pass(30_000);
    expect(isGhost()).toBe(false);
    expect(screen.getByText(notInEffect)).toBeTruthy();
  });
});

describe('the share of somebody who was removed', () => {
  const still = /It ends at .* at the latest/;
  it.each(['answer', 'fail'])('is not described as running after its end, while the reads %s', async (how) => {
    ends = Date.now() + 60_000;
    await open();
    reply('not_member');
    await pass(30_000);
    expect(screen.getByText(still)).toBeTruthy();
    expect(screen.getByText('Stop sharing')).toBeTruthy();
    if (how === 'fail') reply(503);
    await pass(28_000);
    expect(screen.getByText(still)).toBeTruthy();
    await pass(3_000);
    expect(screen.queryByText(still)).toBeNull();
    expect(screen.queryByText('Stop sharing')).toBeNull();
    expect(screen.getByText('Location sharing is for people who have joined this trip.')).toBeTruthy();
  });

  it('is not mentioned when the refusal comes only after its end', async () => {
    ends = Date.now() + 60_000;
    await open();
    reply(503);
    await pass(61_000);
    reply('not_member');
    await pass(30_000);
    expect(screen.queryByText(still)).toBeNull();
    expect(screen.getByText('Location sharing is for people who have joined this trip.')).toBeTruthy();
  });

  it('stays described until then on a phone that is an hour ahead', async () => {
    const over = Date.now() + 60_000;
    ends = over - 3_600_000; seconds = () => Math.ceil((over - Date.now()) / 1000);
    await open();
    reply('not_member');
    await pass(57_000);
    expect(screen.getByText(still)).toBeTruthy();
    await pass(4_000);
    expect(screen.queryByText(still)).toBeNull();
  });
});

describe('a confirmed Stop, when the section is mounted anew', () => {
  async function stopThenAnonymous() {
    await open();
    await press('Stop sharing');
    await pass(0);
    token.mockResolvedValue(null);
    await act(async () => { openDiscoveryLease(null); });
    await pass(0);
  }
  const quiet = () => { expect(screen.queryByText(/may still be on/)).toBeNull(); expect(screen.queryByText('Stop sharing')).toBeNull(); };

  it('stays confirmed after a failed token refresh, until an answer shows a share', async () => {
    await stopThenAnonymous();
    quiet();
    token.mockResolvedValue(mine);
    sharing.add('me');
    await refresh();
    await pass(0);
    expect(screen.getByText('Temporary location sharing')).toBeTruthy();
    token.mockResolvedValue(null);
    await refresh();
    await pass(0);
    expect(screen.getByText(unchecked)).toBeTruthy();
  });

  it('says nothing about another trip, or about the next login of the same account', async () => {
    await stopThenAnonymous();
    const other = await render(<CrewMapSection tripId="another" />);
    await pass(0);
    expect(screen.getByText(unchecked)).toBeTruthy();
    await other.unmount();
    await act(async () => { emitObservedAuthEvent('SIGNED_OUT', null); emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('me', 's')); });
    await open();
    expect(screen.getByText(unchecked)).toBeTruthy();
  });

  it('is not unsaid by opening the sheet for a new share and closing it', async () => {
    mates = [mate];
    await open();
    await press('Stop sharing');
    await pass(0);
    await press('Share location temporarily');
    await act(async () => { await fireEvent.press(screen.getByLabelText('Close live sharing settings')); });
    reply(503);
    await refresh();
    await pass(0);
    quiet();
  });
});

describe('a start whose answer never comes', () => {
  /** The start is on its way, and the sheet is closed. */
  async function starting() {
    mates = [mate]; sharing.delete('me');
    await open();
    reply('open', ['live-share/start']);
    await press('Share location temporarily');
    await act(async () => { await fireEvent.press(screen.getByLabelText('Start sharing')); });
    await act(async () => { await fireEvent.press(screen.getByLabelText('Close live sharing settings')); });
  }

  it('offers Stop at once, and is given up; then the shares are read', async () => {
    await starting();
    expect(screen.getByText('Stop sharing')).toBeTruthy();
    expect(screen.queryByText('Share location temporarily')).toBeNull();
    await pass(15_000);
    expect(screen.getByText('Temporary location sharing')).toBeTruthy();
    expect(screen.getByText('Stop sharing')).toBeTruthy();
  });

  it('may arrive after a Stop that was confirmed meanwhile', async () => {
    await starting();
    await press('Stop sharing');
    await pass(0);
    expect(stops).toEqual(['me']);
    expect(screen.getByText('Stop sharing')).toBeTruthy();
    sharing.add('me');
    reply(503);
    await pass(15_000);
    expect(screen.getByText(unchecked)).toBeTruthy();
    instead.clear();
    await pass(30_000);
    expect(stops).toEqual(['me', 'me']);
    expect(sharing.has('me')).toBe(false); // Stop was the last word
  });

  it('is stopped as soon as it shows up, when Stop was pressed meanwhile, and that is said', async () => {
    newer = { lateWriteSeconds: 40 };
    await starting();
    sharing.delete('me'); // it has not arrived yet
    await press('Stop sharing');
    await pass(0);
    expect(screen.getByText(startStopped)).toBeTruthy();
    expect(screen.queryByText('Share location temporarily')).toBeNull();
    await pass(15_000); // given up
    expect(stops).toEqual(['me', 'me']);
    expect(screen.getByText(startStopped)).toBeTruthy();
    sharing.add('me');
    await pass(30_000);
    expect(stops).toEqual(['me', 'me', 'me']);
    expect(sharing.has('me')).toBe(false);
    await pass(26_000); // that share may have been another phone's; now the request cannot arrive any more
    expect(stops).toEqual(['me', 'me', 'me']);
    expect(screen.queryByText(startStopped)).toBeNull();
    expect(screen.queryByText('Stop sharing')).toBeNull();
    expect(screen.queryByText(/was not confirmed/)).toBeNull(); // nobody knows that it did not arrive
  });

  it('and that ended while the Stop was on its way is stopped once more: the Stop may have come first', async () => {
    mates = [mate]; sharing.delete('me');
    await open();
    const real = (global.fetch as jest.Mock).getMockImplementation()!, held = new Map<string, () => void>();
    (global.fetch as jest.Mock).mockImplementation((url: string, init: object) => { const path = String(url).split('/crew/')[1]!; return path.startsWith('live-share/') && !held.has(path)
      ? new Promise((yes) => { held.set(path, () => yes(path.endsWith('start') ? { ok: true, status: 201, json: async () => ({ ok: true, sessionId: 'of-me', expiresAt: new Date(ends).toISOString() }) }
        : { ok: true, status: 200, json: async () => ({ ok: true }) })); }) : real(url, init); });
    await press('Share location temporarily');
    await act(async () => { await fireEvent.press(screen.getByLabelText('Start sharing')); });
    await act(async () => { await fireEvent.press(screen.getByLabelText('Close live sharing settings')); });
    await press('Stop sharing');
    sharing.add('me');
    await act(async () => { held.get('live-share/start')!(); });
    expect(stops).toEqual([]);
    await act(async () => { held.get('live-share/stop')!(); });
    await pass(0);
    expect(stops).toEqual(['me']);
    expect(sharing.has('me')).toBe(false);
    expect(screen.queryByText('Stop sharing')).toBeNull();
  });

  it('but that is refused needs no other Stop', async () => {
    mates = [mate]; sharing.delete('me');
    await open();
    const real = (global.fetch as jest.Mock).getMockImplementation()!;
    let refuse!: () => void;
    (global.fetch as jest.Mock).mockImplementation((url: string, init: object) => (String(url).endsWith('live-share/start')
      ? new Promise((yes) => { refuse = () => yes({ ok: false, status: 403, json: async () => ({ error: 'trust_restriction' }) }); }) : real(url, init)));
    await press('Share location temporarily');
    await act(async () => { await fireEvent.press(screen.getByLabelText('Start sharing')); });
    await act(async () => { await fireEvent.press(screen.getByLabelText('Close live sharing settings')); });
    await press('Stop sharing');
    await act(async () => { refuse(); });
    await pass(0);
    expect(stops).toEqual(['me']);
    expect(screen.queryByText('Stop sharing')).toBeNull();
    expect(screen.getByText('Share location temporarily')).toBeTruthy();
  });

  /** Each request to start waits until the test answers it. */
  function held() {
    const real = (global.fetch as jest.Mock).getMockImplementation()!, answers: ((status: number, body: object) => void)[] = [];
    (global.fetch as jest.Mock).mockImplementation((url: string, init: object) => (String(url).endsWith('live-share/start')
      ? new Promise((yes) => { answers.push((status, body) => yes({ ok: status < 300, status, json: async () => body })); }) : real(url, init)));
    return answers;
  }
  async function startOnce() {
    await press('Share location temporarily');
    await act(async () => { await fireEvent.press(screen.getByLabelText('Start sharing')); });
  }
  const closeSheet = () => act(async () => { await fireEvent.press(screen.getByLabelText('Close live sharing settings')); });

  it('is the only one: while it is open no other start is sent, and one Stop is enough', async () => {
    mates = [mate]; sharing.delete('me');
    await open();
    const answers = held();
    await startOnce();
    await act(async () => { answers[0]!(503, { error: 'degraded_unavailable' }); }); // it may still arrive
    await act(async () => { await fireEvent.press(screen.getByLabelText('Start sharing')); });
    expect(answers).toHaveLength(1);
    expect(screen.getByText(/Your earlier request to share may still arrive, so this one was not sent/)).toBeTruthy();
    await closeSheet();
    await press('Stop sharing');
    await pass(0);
    expect(stops).toEqual(['me']);
    expect(screen.getByText(startStopped)).toBeTruthy(); // the earlier one
  });

  it('is still open when its answer comes after Discovery has become anonymous', async () => {
    mates = [mate]; sharing.delete('me');
    await open();
    const answers = held();
    await startOnce();
    await act(async () => { openDiscoveryLease(null); });
    await act(async () => { answers[0]!(503, { error: 'degraded_unavailable' }); });
    await pass(0);
    expect(screen.getByText(startOpen)).toBeTruthy();
    expect(screen.getByText('Stop sharing')).toBeTruthy();
  });

  it('was shown by a read and stopped: its late yes does not bring the share back', async () => {
    mates = [mate]; sharing.delete('me');
    await open();
    const answers = held();
    await startOnce();
    await closeSheet();
    sharing.add('me');
    await refresh();
    await pass(0);
    expect(screen.getByText('Temporary location sharing')).toBeTruthy();
    await press('Stop sharing');
    await pass(0);
    reply('open');
    await act(async () => { answers[0]!(201, { ok: true, sessionId: 'of-me', expiresAt: new Date(ends).toISOString() }); });
    await pass(0);
    expect(screen.queryByText('Temporary location sharing')).toBeNull();
    expect(screen.queryByText('Stop sharing')).toBeNull();
  });

  it('was shown by a read and stopped on another phone: its late yes does not bring the share back', async () => {
    mates = [mate]; sharing.delete('me');
    await open();
    const answers = held();
    await startOnce();
    await closeSheet();
    sharing.add('me');
    await refresh();
    await pass(0);
    expect(screen.getByText('Temporary location sharing')).toBeTruthy();
    sharing.delete('me');
    await refresh();
    await pass(0);
    reply('open');
    await act(async () => { answers[0]!(201, { ok: true, sessionId: 'of-me', expiresAt: new Date(ends).toISOString() }); });
    await pass(0);
    expect(screen.queryByText('Temporary location sharing')).toBeNull();
    expect(screen.getByText('Share location temporarily')).toBeTruthy();
  });

  it('cannot arrive any more: a Stop that is confirmed then ends it, also while nothing can be read', async () => {
    newer = { lateWriteSeconds: 40 };
    mates = [mate]; sharing.delete('me');
    await open();
    reply(503, ['live-share/start', ...all]);
    await startOnce();
    await closeSheet();
    await pass(56_000);
    expect(screen.getByText(startOpen)).toBeTruthy();
    await press('Stop sharing');
    await pass(0);
    expect(stops).toEqual(['me']);
    expect(screen.queryByText(startOpen)).toBeNull();
    expect(screen.queryByText(startStopped)).toBeNull();
    expect(screen.queryByText('Stop sharing')).toBeNull();
  });

  it('stays open when the clock of the phone is set forward', async () => {
    mates = [mate]; sharing.delete('me');
    await open();
    reply(503, ['live-share/start']);
    await startOnce();
    await closeSheet();
    const now = jest.spyOn(Date, 'now').mockImplementation(() => new Date().getTime() + 3_600_000);
    try {
      await pass(30_000);
      expect(screen.getByText(startOpen)).toBeTruthy();
      expect(screen.getByText('Stop sharing')).toBeTruthy();
    } finally { now.mockRestore(); }
  });

  it('shows up although Stop was pressed, and every other Stop is turned away: they do not follow each other at once', async () => {
    await starting();
    sharing.delete('me');
    await press('Stop sharing');
    await pass(15_000);
    sharing.add('me');
    reply(503, ['live-share/stop']);
    const before = stops.length;
    await pass(60_000);
    expect(stops.length - before).toBeGreaterThanOrEqual(2);
    expect(stops.length - before).toBeLessThanOrEqual(7);
    expect(screen.getByText('Stop sharing')).toBeTruthy();
  });

  it('is still asked about when the section is mounted anew meanwhile', async () => {
    await starting();
    sharing.delete('me'); // it has not arrived yet
    await act(async () => { openDiscoveryLease(null); });
    await pass(1_000);
    expect(times('live-shares')).toBe(2);
    expect(screen.getByText('Stop sharing')).toBeTruthy(); // that answer proves nothing
    sharing.add('me');
    await pass(30_000);
    expect(screen.getByText('Temporary location sharing')).toBeTruthy();
  });

  it('is not taken for a share of another phone that a read from before it shows', async () => {
    mates = [mate]; sharing.delete('me');
    await open();
    const real = (global.fetch as jest.Mock).getMockImplementation()!, late: (() => void)[] = [];
    (global.fetch as jest.Mock).mockImplementation((url: string, init: object) => (String(url).endsWith('live-shares') && !late.length
      ? new Promise((yes) => { sharing.add('me'); const then = real(url, init); sharing.delete('me'); late.push(() => yes(then)); }) : real(url, init)));
    await refresh();
    reply('open', ['live-share/start']);
    await press('Share location temporarily');
    await act(async () => { await fireEvent.press(screen.getByLabelText('Start sharing')); });
    sharing.delete('me'); // it has not arrived yet, and the other phone has stopped its share
    await act(async () => { late[0]!(); });
    await pass(0);
    expect(screen.queryByText('Temporary location sharing')).toBeNull();
    expect(screen.getByText(startOpen)).toBeTruthy();
  });

  it('may arrive long after it was given up: the shares are read until it cannot, and it is shown', async () => {
    await starting();
    sharing.delete('me'); // it has not arrived yet
    await pass(75_000);
    expect(screen.getByText(startOpen)).toBeTruthy();
    expect(screen.getByText('Stop sharing')).toBeTruthy();
    sharing.add('me');
    await pass(30_000);
    expect(screen.getByText('Temporary location sharing')).toBeTruthy();
    expect(screen.queryByText(startOpen)).toBeNull();
  });

  const nothing = 'Your request to share was not confirmed. Nothing is being shared now.';
  it.each([['named by the server', 40, 55_000], ['of an older server, five minutes', undefined, 300_000]])('that did not arrive leaves nothing behind after the time %s, and says so once', async (_name, lateWriteSeconds, limit) => {
    newer = { lateWriteSeconds };
    await starting();
    sharing.delete('me');
    await pass(15_000 + limit - 1_000);
    expect(screen.getByText('Stop sharing')).toBeTruthy();
    await pass(1_500);
    expect(screen.queryByText('Stop sharing')).toBeNull();
    expect(screen.getByText('Share location temporarily')).toBeTruthy();
    expect(screen.getByText(nothing)).toBeTruthy();
    asked = [];
    await pass(60_000);
    expect(times('live-shares')).toBe(2);
    expect(screen.getByText(nothing)).toBeTruthy();
    reply(503);
    await pass(30_000);
    expect(screen.queryByText(nothing)).toBeNull(); // not known any more
    instead.clear();
    await pass(30_000);
    await refresh();
    expect(screen.queryByText(nothing)).toBeNull();
  });
});

it('a Stop whose answer comes late says nothing about a share that was started after it', async () => {
  mates = [mate];
  await open();
  const real = (global.fetch as jest.Mock).getMockImplementation()!;
  let late!: () => void;
  (global.fetch as jest.Mock).mockImplementation(async (url: string, init: object) => {
    const answer = await real(url, init);
    if (!String(url).endsWith('live-share/stop')) return answer;
    return new Promise((yes) => { late = () => yes(answer); });
  });
  await press('Stop sharing');
  await refresh(); // shows that it has arrived
  await pass(0);
  await press('Share location temporarily');
  await act(async () => { await fireEvent.press(screen.getByLabelText('Start sharing')); });
  await pass(0);
  reply(503);
  await act(async () => { late(); });
  await pass(0);
  expect(sharing.has('me')).toBe(true);
  expect(screen.getByText('Stop sharing')).toBeTruthy();
  expect(screen.getByText(unchecked)).toBeTruthy();
});

it('a Stop that never arrived is no longer described as open once it cannot arrive: the share is still on', async () => {
  newer = { lateWriteSeconds: 40 };
  await open();
  nextStop = 'refused';
  await press('Stop sharing');
  await pass(54_000);
  expect(screen.getByText(unconfirmed)).toBeTruthy();
  await pass(1_500);
  expect(screen.queryByText(unconfirmed)).toBeNull();
  expect(screen.getByText('Could not confirm that sharing stopped. It is still on. Try again.')).toBeTruthy();
  await press('Stop sharing');
  await pass(0);
  expect(screen.queryByText(/still (be )?on/)).toBeNull();
});

describe('another phone of the same person', () => {
  const shown = () => { expect(screen.getByText('Temporary location sharing')).toBeTruthy(); expect(screen.getByText('Stop sharing')).toBeTruthy(); };
  const warned = () => { expect(screen.getByText(unchecked)).toBeTruthy(); expect(screen.getByText('Stop sharing')).toBeTruthy(); expect(screen.queryByText('Share location temporarily')).toBeNull(); };

  it.each([['the background', 3 * 3_600_000], ['a new mount', 3 * 3_600_000], ['the background', 5_000], ['a new mount', 5_000]])('starts a share after a Stop here: after %s for %i ms one read without an answer is said, and the next poll shows it', async (way, ms) => {
    const app = await away();
    await press('Stop sharing');
    await pass(0);
    expect(screen.getByText('Share location temporarily')).toBeTruthy();
    if (way === 'the background') await app.to('background'); else await app.view.unmount();
    await pass(ms);
    sharing.add('me'); ends = Date.now() + 3_600_000;
    reply(503, ['live-shares']); // the settings are answered
    if (way === 'the background') await app.to('active'); else await open();
    await pass(0);
    warned();
    instead.clear();
    await pass(30_000);
    shown();
  });

  it.each(['the background', 'a new mount'])('starts a share after a Stop whose answer came only in %s: Stop is there from the first moment, also while nothing is answered', async (way) => {
    const app = await away();
    let answerStop!: () => void;
    const usual = global.fetch;
    global.fetch = jest.fn(async (url: string, init: object) => {
      const result = await usual(url as never, init as never);
      if (String(url).endsWith('live-share/stop')) await new Promise<void>((yes) => { answerStop = yes; });
      return result;
    }) as never;
    await press('Stop sharing');
    await pass(0);
    if (way === 'the background') await app.to('background'); else await app.view.unmount();
    await act(async () => { answerStop(); });
    await pass(3 * 3_600_000);
    sharing.add('me'); ends = Date.now() + 3_600_000;
    reply('open', ['live-shares']); // the settings are answered
    if (way === 'the background') await app.to('active'); else await open();
    for (const ms of [0, 14_000]) {
      await pass(ms);
      expect(screen.getByText('Stop sharing')).toBeTruthy();
      expect(screen.queryByText('Share location temporarily')).toBeNull();
    }
    await pass(1_500);
    warned();
    instead.clear();
    await pass(30_000);
    shown();
  });

  it('joins the trip and starts a share: once the settings are answered, shares that cannot be read are no longer those of a stranger', async () => {
    const only = 'Location sharing is for people who have joined this trip.';
    sharing.delete('me');
    reply('not_member');
    await open();
    expect(screen.getByText(only)).toBeTruthy();
    sharing.add('me');
    reply('not_member', ['location-preferences']); reply(503, ['live-shares']);
    await pass(30_000);
    expect(screen.getByText(only)).toBeTruthy(); // nothing says yet that this person has joined
    instead.delete('location-preferences');
    await pass(30_000);
    expect(screen.queryByText(only)).toBeNull();
    warned();
    instead.clear();
    await pass(30_000);
    shown();
  });

  it('a confirmed Stop holds the warning back for one minute, not longer, and the reads go on', async () => {
    await open();
    await press('Stop sharing');
    await pass(0);
    sharing.add('me');
    reply(503, ['live-shares']);
    asked = [];
    await pass(59_000);
    expect(screen.queryByText(unchecked)).toBeNull();
    await pass(1_500);
    warned();
    await pass(30_000);
    expect(times('live-shares')).toBe(3);
    warned();
    instead.clear();
    await pass(30_000);
    shown();
  });

  it('starts a share, turns Ghost Mode off and stops again, while nothing runs or is open here: the next poll shows each', async () => {
    sharing.delete('me'); ghost = true;
    await open();
    await pass(300_000);
    sharing.add('me'); ghost = false; visibility = 'city_only';
    await pass(30_000);
    shown();
    expect(isGhost()).toBe(false);
    expect(chosen('City only')).toBe(true);
    sharing.delete('me'); ghost = true;
    await pass(30_000);
    expect(isGhost()).toBe(true);
    expect(screen.getByText('Share location temporarily')).toBeTruthy();
  });

  it('may have changed settings that cannot be read again: that is said, and Ghost Mode promises nothing, until an answer', async () => {
    ghost = true;
    await open();
    reply(503, ['location-preferences']);
    await pass(30_000);
    expect(isGhost()).toBe(true);
    expect(screen.getByText(old)).toBeTruthy();
    expect(screen.queryByText('Ghost Mode hides this share until you turn it off.')).toBeNull();
    instead.clear();
    await pass(30_000);
    expect(screen.queryByText(old)).toBeNull();
    expect(screen.getByText('Ghost Mode hides this share until you turn it off.')).toBeTruthy();
  });

  it('turns Ghost Mode off and on again, while a change to turn it off is open here: that one may still arrive', async () => {
    ghost = true; newer = { lateWriteSeconds: 40 };
    await open();
    reply(503, ['ghost-mode/disable']); // it has not arrived yet
    await setGhost(false);
    await pass(0);
    ghost = false;
    await refresh();
    await pass(0);
    expect(isGhost()).toBe(false);
    ghost = true;
    await refresh();
    await pass(0);
    expect(isGhost()).toBe(true);
    expect(screen.getByText('It may still arrive, so you may be visible.')).toBeTruthy();
  });

  it('starts and stops a share, while a request to share is open here: that one may still arrive', async () => {
    mates = [mate]; sharing.delete('me'); newer = { lateWriteSeconds: 40 };
    await open();
    reply(503, ['live-share/start']); // it has not arrived yet
    await press('Share location temporarily');
    await act(async () => { await fireEvent.press(screen.getByLabelText('Start sharing')); });
    sharing.add('me');
    await refresh();
    await pass(0);
    shown();
    sharing.delete('me');
    await refresh();
    await pass(0);
    expect(screen.getByText(startOpen)).toBeTruthy();
    expect(screen.getByText('Stop sharing')).toBeTruthy();
    await pass(56_000); // now it cannot any more; whether that share was this one is not known
    expect(screen.queryByText(/was not confirmed/)).toBeNull();
    expect(screen.queryByText('Stop sharing')).toBeNull();
  });
});

describe('what a press could not do is said until Refresh', () => {
  it('that a choice was not sent', async () => {
    await open();
    reply('open', ['ghost-mode/enable']);
    await setGhost(true);
    await press('Hidden');
    instead.clear();
    await pass(75_000);
    const notSent = 'That choice was not sent, because an earlier change was still being saved. Try again.';
    expect(screen.getByText(notSent)).toBeTruthy();
    await refresh();
    await pass(0);
    expect(screen.queryByText(notSent)).toBeNull();
  });

  it('that the sign-in could not be checked; what is not known about the shares is still said', async () => {
    setDiscoveryViewerFromSession(null);
    disposeObservedOwnerSession();
    await open();
    await press('Stop sharing');
    expect(screen.getByText(/^Could not check your sign-in/)).toBeTruthy();
    await refresh();
    expect(screen.queryByText(/^Could not check your sign-in/)).toBeNull();
    expect(screen.getByText(unchecked)).toBeTruthy();
    expect(screen.getByText('Stop sharing')).toBeTruthy();
  });
});

describe('a share that is gone when the trip is looked at again', () => {
  const ENDED = 'Your location share ended before its time, so nobody can see you through it any more.';
  /** The removal has stopped the share, and a newer server says that none runs. */
  const takenOff = () => { reply('not_member', all); ownShare = null; };
  const show = async (what: React.ReactElement) => { const view = await render(what); await pass(0); return view; };

  it.each(['the crew section', 'the trip screen that shows no trip'])('%s tells somebody who was taken off the trip while they shared', async (where) => {
    const view = await open();
    expect(screen.getByText('Stop sharing')).toBeTruthy();
    takenOff();
    if (where === 'the crew section') await pass(30_000);
    else { await view.unmount(); await show(<OwnCrewShare tripId="trip" />); }
    expect(screen.getByText(ENDED)).toBeTruthy();
    expect(screen.queryByText('Stop sharing')).toBeNull();
  });

  it.each(['after their own Stop', 'after the end by the clock', 'who shared nothing', 'whose share could not be read'])('somebody who was taken off the trip %s is not told that it ended early', async (when) => {
    if (when === 'after the end by the clock') ends = Date.now() + 20_000;
    if (when === 'who shared nothing') sharing.delete('me');
    await open();
    if (when === 'after their own Stop') { await press('Stop sharing'); await pass(0); }
    takenOff();
    if (when === 'whose share could not be read') { ownShare = undefined; newer = { ownShareUnread: true }; }
    await pass(30_000);
    expect(screen.getByText(/^(Location sharing is for people who have joined this trip|You are not a member of this trip)\./)).toBeTruthy();
    expect(screen.queryByText(ENDED)).toBeNull();
  });

  it.each([null, 'lost', 'refused'] as const)('a Stop in Settings is the own Stop: nothing is said to have ended early (its answer: %s)', async (how) => {
    const view = await open();
    await view.unmount();
    const settings = await show(<CrewSharesInView shares={[{ tripId: 'trip', tripTitle: 'Cebu', expiresAt: new Date(ends).toISOString(), secondsRemaining: 3_600 }]} />);
    nextStop = how;
    await press('Stop sharing'); await pass(0);
    expect(stops).toEqual(['me']);
    expect(screen.queryAllByText('Your location share on your trip “Cebu” was stopped.')).toHaveLength(how ? 0 : 1);
    expect(screen.queryAllByText('Could not confirm that sharing stopped. It may still be on. Try again.')).toHaveLength(how ? 1 : 0);
    await settings.unmount();
    await open();
    expect(screen.queryByText(ENDED)).toBeNull();
    expect(screen.queryAllByText('Temporary location sharing')).toHaveLength(how === 'refused' ? 1 : 0);
  });
});
