import { AppState, type AppStateStatus } from 'react-native';
import { freshToken } from '../apiToken.ts';
import { setDiscoveryViewerFromSession } from '../discoveryViewerScope.ts';
import { tagDisplayState, tagMayDisplay } from '../tagDisplayPrivacy.ts';
import { retainTagDisplayWatch, onTagDisplayRevision } from '../tagDisplayWatch.ts';

// NOTE: only token acquisition is simulated. The service authenticates each request and checks its subject.
jest.mock('../apiToken', () => ({ freshToken: jest.fn() }));

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const fakeJwt = (sub: string) => 'header.' + Buffer.from(JSON.stringify({sub})).toString('base64url') + '.signature';
const respond = (grant: string) => ({ ok: true, json: async () => ({ grant }) }) as Response;

it('shares one connection, rejects stale accounts and drops grants on failure or background', async () => {
  jest.useFakeTimers();
  const priorFetch = global.fetch;
  const oldState = Object.getOwnPropertyDescriptor(AppState, 'currentState');
  Object.defineProperty(AppState, 'currentState', {configurable: true, value: 'active'});
  let stateChanged: (state: AppStateStatus) => void = () => {};
  const subscription = jest.spyOn(AppState, 'addEventListener').mockImplementation(((_name, cb) => {
    stateChanged = cb; return {remove() {}};
  }) as typeof AppState.addEventListener);
  type Pending = { init: RequestInit; finish: (result: Response) => void; fail: () => void };
  const pending: Pending[] = [];
  global.fetch = jest.fn((_url, init?: RequestInit) => new Promise<Response>((finish,reject) => {
    const fail = () => reject(new Error('offline'));
    pending.push({ init: init!, finish, fail });
    init?.signal?.addEventListener('abort', fail, {once: true});
  }));
  const flush = () => jest.advanceTimersByTimeAsync(0);
  const reload = jest.fn();
  const finishers: Array<() => void> = [];
  try {
    setDiscoveryViewerFromSession('first');
    jest.mocked(freshToken).mockResolvedValue(fakeJwt('first'));
    finishers.push(onTagDisplayRevision(reload), retainTagDisplayWatch([A]), retainTagDisplayWatch([A]));
    await flush();
    expect(pending).toHaveLength(1);
    pending[0].finish(respond(A)); await flush();
    expect(tagMayDisplay({type:'user', id:'subject', displayGrant:A})).toBe(true);
    expect(JSON.parse(String(pending[1].init.body))).toEqual({after:A});
    pending[1].finish(respond(B)); await flush();
    expect(tagMayDisplay({type:'user', id:'subject', displayGrant:A})).toBe(false);
    await jest.advanceTimersByTimeAsync(300);
    expect(reload).toHaveBeenCalledTimes(1);
    pending[2].fail(); await flush();
    expect(tagDisplayState().grant).toBeNull();
    await jest.advanceTimersByTimeAsync(500);
    expect(JSON.parse(String(pending[3].init.body))).toEqual({after:null});
    pending[3].finish(respond(B)); await flush();
    expect(tagDisplayState().grant).toBe(B);
    stateChanged('background');
    expect(tagDisplayState().grant).toBeNull();
    setDiscoveryViewerFromSession('next');
    stateChanged('active'); await flush();
    expect(tagDisplayState().grant).toBeNull();
    expect(pending).toHaveLength(5); // an old JWT cannot open the new account's watch
    jest.mocked(freshToken).mockResolvedValue(fakeJwt('next'));
    await jest.advanceTimersByTimeAsync(550);
    expect(pending).toHaveLength(6);
    pending[5].finish(respond(A)); await flush();
    expect(tagDisplayState().ownerId).toBe('next');
  } finally {
    finishers.reverse().forEach(finish => finish());
    setDiscoveryViewerFromSession(null);
    global.fetch = priorFetch;
    subscription.mockRestore();
    if (oldState) Object.defineProperty(AppState,'currentState',oldState);
    jest.useRealTimers();
  }
});
