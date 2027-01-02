/**
 * A 401 to a request that had no token to send is no answer while the account is signed in: the layover crew card and
 * the booking panels keep what they show, and their Stop. After signing out it is a refusal. And a request that
 * stays open without an answer ends as "no answer". The approach's own requests load a module on demand, which Jest
 * cannot do: they are in rentABuddy.approachAnswers.test.ts.
 */
import { freshToken } from '../apiToken.ts';
import { getCrewLocation, shareCrewLocation, stopCrewLocation, CREW_LOCATION_ANSWER_MS } from '../layoverCrewLocation.ts';
import { approachAction, getLateRescue } from '../rentABuddy.ts';
import { setDiscoveryViewerFromSession } from '../discoveryViewerScope.ts';
import { isTemporaryFailure } from '../../lib/refreshFailure.ts';
import { disposeObservedOwnerSession, emitObservedAuthEvent, seedObservedOwnerSession } from './observedOwnerSessionFixture.ts';

jest.mock('../../lib/supabase.ts', () => require('./observedAuthStub.ts'));
jest.mock('../apiToken.ts', () => ({ ...jest.requireActual('../apiToken.ts'), freshToken: jest.fn() }));

const token = freshToken as jest.Mock;
const fetchMock = jest.fn();
const realFetch = global.fetch;
const refused = { ok: false, status: 401, json: async () => ({ error: 'unauthenticated', message: 'Missing or malformed Authorization header' }) };
beforeAll(() => { global.fetch = fetchMock; });
afterAll(() => { global.fetch = realFetch; });
beforeEach(() => {
  setDiscoveryViewerFromSession('me');
  seedObservedOwnerSession('me', 's');
  fetchMock.mockReset().mockResolvedValue(refused);
  token.mockReset().mockResolvedValue(null);
});
afterEach(() => { jest.useRealTimers(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); });

const signOut = () => { emitObservedAuthEvent('SIGNED_OUT', null); setDiscoveryViewerFromSession(null); };
/** Whether the layover card and a booking panel would keep what is on screen. */
const kept = async () => [
  await getCrewLocation('l').then((r) => !r.ok && r.reason !== 'refused'),
  isTemporaryFailure(await getLateRescue('b')),
];

it('no token for a moment: no answer, also while Discovery counts the viewer as anonymous', async () => {
  expect(await kept()).toEqual([true, true]);
  setDiscoveryViewerFromSession(null);
  expect(await kept()).toEqual([true, true]);
});

it('what the layover card says about a share or a Stop without a token is the app\'s own sentence, not the server\'s', async () => {
  const notSaved = { ok: false, reason: 'unavailable', message: 'Could not check your sign-in, so nothing was changed. Please try again.' };
  expect(await stopCrewLocation('l')).toEqual(notSaved);
  expect(await shareCrewLocation('l', { label: 'Gate', precision: 'area', expiresAt: '2026-12-23T12:00:00Z' })).toEqual(notSaved);
  expect(await getLateRescue('b')).toMatchObject({ error: 'unauthenticated' }); // the booking panels get a code and have their own words
});

it('a 401 to a token that was sent is a refusal', async () => {
  token.mockResolvedValue('t');
  expect(await kept()).toEqual([false, false]);
});

it('signed out, before the request or while it is on its way: a refusal', async () => {
  signOut();
  expect(await kept()).toEqual([false, false]);
  seedObservedOwnerSession('me', 's'); setDiscoveryViewerFromSession('me');
  fetchMock.mockImplementation(async () => { signOut(); return refused; });
  expect(await getCrewLocation('l')).toMatchObject({ reason: 'refused' });
  seedObservedOwnerSession('me', 's'); setDiscoveryViewerFromSession('me');
  expect(isTemporaryFailure(await getLateRescue('b'))).toBe(false);
});

it('a request that stays open ends without an answer, and so does a wait for the token; that one is never sent late', async () => {
  jest.useFakeTimers();
  token.mockResolvedValue('t');
  const all = () => Promise.all([getCrewLocation('l'), stopCrewLocation('l'), approachAction('b', 'stop'), getLateRescue('b')]);
  fetchMock.mockImplementation(() => new Promise(() => {}));
  const open = all();
  await jest.advanceTimersByTimeAsync(CREW_LOCATION_ANSWER_MS);
  expect((await open).map((r) => r.ok)).toEqual([false, false, false, false]);
  expect(fetchMock.mock.calls.map(([, init]) => init.signal.aborted)).toEqual([true, true, true, true]);

  fetchMock.mockClear();
  let renew!: (value: string) => void;
  token.mockReturnValue(new Promise((yes) => { renew = yes; }));
  const waiting = all();
  await jest.advanceTimersByTimeAsync(CREW_LOCATION_ANSWER_MS);
  expect((await waiting).map((r) => r.ok)).toEqual([false, false, false, false]);
  renew('t');
  await jest.advanceTimersByTimeAsync(0);
  expect(fetchMock).not.toHaveBeenCalled();
});
