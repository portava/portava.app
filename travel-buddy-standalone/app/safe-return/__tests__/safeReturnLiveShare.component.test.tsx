/**
 * /safe-return/:shareId — the trusted contact's live-share screen (TRUST-F10).
 *
 * Mounts LiveShareRecipientView on GET /api/safe-return/live-share/:shareId.
 * The three server answers stay apart on screen: 404 = the share has ended,
 * 403 = not shared with you, 503 / network = Retry. A read that failed is
 * never shown as "ended".
 */
import React from 'react';
import { AppState, Alert } from 'react-native';
import { LiveShareStatusCard } from '../../../src/components/safeReturn/LiveShareStatusCard.tsx';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession, observedOwnerAccessToken } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';
jest.mock('../../../src/lib/supabase.ts', () => require('../../../src/services/__tests__/observedAuthStub.ts'));

import { render, fireEvent, act, waitFor } from '@testing-library/react-native';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

const mockReplace = jest.fn();
let mockParams: Record<string, string> = { shareId: 'share-1' };
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: (...a: unknown[]) => mockReplace(...a) },
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (fn: () => void) => require('react').useEffect(fn, [fn]),
}));

jest.mock('../../../src/services/apiToken', () => ({
  ...jest.requireActual('../../../src/services/apiToken'),
  freshToken: async () => mockToken,
}));

import SafeReturnLiveShareScreen from '../[shareId]';

const fetchMock = jest.fn();
let mockToken = '';
const base = process.env.EXPO_PUBLIC_API_BASE_URL;
function signIn(id: string) {
  mockToken = observedOwnerAccessToken(id, 'session-'+id);
  setDiscoveryViewerFromSession(id);
  seedObservedOwnerSession(id, 'session-'+id);
}
const realFetch = global.fetch;
beforeAll(() => { process.env.EXPO_PUBLIC_API_BASE_URL = 'https://safe.test'; global.fetch = fetchMock; });
afterAll(() => {
  global.fetch = realFetch;
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = base;
});
beforeEach(() => { signIn('recipient'); fetchMock.mockReset(); mockParams = { shareId: 'share-1' }; });
afterEach(async () => {
  await act(async () => {});
  jest.restoreAllMocks(); jest.useRealTimers();
  disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null);
});

const reply = (status: number, body: unknown) => Promise.resolve({ status, ok: status < 300, json: async () => body });

test('an active share: the sharer, the approximate area and the countdown', async () => {
  fetchMock.mockReturnValue(reply(200, { ok: true, share: {
    shareId: 'share-1', status: 'active', sharingUserName: 'Ana', approximateArea: 'Lisbon, Portugal',
    areaStatus: 'known', expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(), secondsRemaining: 1800,
  } }));
  const view = await render(<SafeReturnLiveShareScreen />);
  await waitFor(() => expect(view.getByTestId('live-share-view')).toBeTruthy());
  expect(view.getByText('Ana')).toBeTruthy();
  expect(view.getByText('Lisbon, Portugal')).toBeTruthy();
  expect(view.getByText(/Ends in 30m/)).toBeTruthy();
  expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/api\/safe-return\/live-share\/share-1$/);
});

test('an area from days ago is labelled as not live; a current one carries no label', async () => {
  const at = (ms: number, areaFreshness: string) => reply(200, { ok: true, share: {
    shareId: 'share-1', status: 'active', sharingUserName: 'Ana', approximateArea: 'Lisbon, Portugal', areaStatus: 'known',
    areaObservedAt: new Date(Date.now() - ms).toISOString(), areaFreshness, expiresAt: null, secondsRemaining: null,
  } });
  fetchMock.mockReturnValueOnce(at(3 * 86_400_000, 'LAST_KNOWN')).mockReturnValueOnce(at(0, 'LIVE'));
  const view = await render(<SafeReturnLiveShareScreen />);
  expect(await view.findByText('Last seen here 3 days ago · not a live location')).toBeTruthy();
  await fireEvent.press(view.getByLabelText('Refresh'));
  await waitFor(() => expect(view.queryByTestId('live-share-area-age')).toBeNull());
  expect(view.getByText('Lisbon, Portugal')).toBeTruthy();
});

test('503 is Retry — never "ended"; Retry reads again', async () => {
  fetchMock.mockReturnValueOnce(reply(503, { error: 'degraded_unavailable', message: 'This live share could not be loaded. Please try again.', retryable: true }));
  const view = await render(<SafeReturnLiveShareScreen />);
  await waitFor(() => expect(view.getByTestId('live-share-error')).toBeTruthy());
  expect(view.queryByText(/ended/)).toBeNull();
  fetchMock.mockReturnValueOnce(reply(200, { ok: true, share: { shareId: 'share-1', status: 'active', sharingUserName: 'Ana', approximateArea: 'Porto', expiresAt: null, secondsRemaining: null } }));
  await act(async () => { fireEvent.press(view.getByLabelText('Retry')); });
  await waitFor(() => expect(view.getByText('Porto')).toBeTruthy());
});

test('a network failure is Retry too', async () => {
  fetchMock.mockRejectedValueOnce(new Error('Network request failed'));
  const view = await render(<SafeReturnLiveShareScreen />);
  await waitFor(() => expect(view.getByTestId('live-share-error')).toBeTruthy());
});

test('404 says the share has ended, with the reason, and offers no Retry', async () => {
  fetchMock.mockReturnValueOnce(reply(404, { error: 'not_found', message: 'Live share has been stopped' }));
  const view = await render(<SafeReturnLiveShareScreen />);
  await waitFor(() => expect(view.getByTestId('live-share-ended')).toBeTruthy());
  expect(view.getByText(/This live share has ended\. Live share has been stopped\./)).toBeTruthy();
  expect(view.queryByLabelText('Retry')).toBeNull();
});

test('403 says it was not shared with you', async () => {
  fetchMock.mockReturnValueOnce(reply(403, { error: 'forbidden', message: 'You are not authorized to view this share' }));
  const view = await render(<SafeReturnLiveShareScreen />);
  await waitFor(() => expect(view.getByTestId('live-share-forbidden')).toBeTruthy());
});

test('a link with no share id says so and reads nothing', async () => {
  mockParams = { shareId: '' };
  const view = await render(<SafeReturnLiveShareScreen />);
  expect(view.getByTestId('live-share-bad-link')).toBeTruthy();
  expect(fetchMock).not.toHaveBeenCalled();
});

function active(extra: Record<string, unknown> = {}) {
  return reply(200, { ok: true, share: {
    shareId:'share-1', status:'active', sharingUserName:'Private traveler', approximateArea:'Private area',
    expiresAt:null, secondsRemaining:null, ...extra,
  } });
}

test.each([
  {shareId:'share-2'}, {status:'stopped'}, {status:'expired'}, {status:'unknown'},
  {expiresAt:'invalid',secondsRemaining:60}, {expiresAt:null,secondsRemaining:300},
  {expiresAt:'2001-01-01T00:00:00Z',secondsRemaining:600},
])('does not render a mismatched or ended share %j', async extra => {
  fetchMock.mockReturnValueOnce(active(extra));
  const view = await render(<SafeReturnLiveShareScreen />);
  await waitFor(() => expect(view.queryByTestId('live-share-loading')).toBeNull());
  expect(view.queryByText('Private area')).toBeNull();
  expect(view.queryByText('Private traveler')).toBeNull();
});

test.each([401,403,404])('a refresh with status %i removes the area, including non-JSON refusals', async status => {
  fetchMock.mockReturnValueOnce(active()).mockResolvedValueOnce({
    status,ok:false,json:async () => {throw new Error('no content');},
  });
  const view = await render(<SafeReturnLiveShareScreen />);
  await view.findByText('Private area');
  await fireEvent.press(view.getByLabelText('Refresh'));
  await waitFor(() => expect(view.queryByText('Private area')).toBeNull());
  expect(view.queryByText('Private traveler')).toBeNull();
  if (status === 401) expect(view.getByLabelText('Retry')).toBeTruthy();
});

test('a delayed share cannot overwrite another link', async () => {
  let finish!: (v: unknown) => void;
  fetchMock.mockReturnValueOnce(new Promise(done => {finish = done;})).mockReturnValueOnce(reply(403,{}));
  const view = await render(<SafeReturnLiveShareScreen />);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  mockParams = {shareId:'share-2'};
  await view.rerender(<SafeReturnLiveShareScreen />);
  await view.findByTestId('live-share-forbidden');
  await act(async () => { finish(await active()); });
  expect(view.getByTestId('live-share-forbidden')).toBeTruthy();
  expect(view.queryByText('Private area')).toBeNull();
});

test('a viewer change discards the prior area and checks the new viewer', async () => {
  fetchMock.mockReturnValueOnce(active()).mockReturnValue(reply(403,{}));
  const view = await render(<SafeReturnLiveShareScreen />);
  await view.findByText('Private area');
  await act(async () => { signIn('other'); });
  expect(view.queryByText('Private area')).toBeNull();
  expect(await view.findByTestId('live-share-forbidden')).toBeTruthy();
});

test('background hides the area and return rechecks permission', async () => {
  const changes = jest.spyOn(AppState, 'addEventListener');
  fetchMock.mockReturnValueOnce(active()).mockReturnValue(reply(403,{}));
  const view = await render(<SafeReturnLiveShareScreen />);
  await view.findByText('Private area');
  const change = (value: 'active' | 'background') => act(async () => {
    for (const [name,handler] of changes.mock.calls) if (name === 'change') (handler as (s:string)=>void)(value);
  });
  await change('background');
  expect(view.queryByText('Private area')).toBeNull();
  await change('active');
  expect(await view.findByTestId('live-share-forbidden')).toBeTruthy();
});

test('expiry removes the card and an outstanding refresh cannot resurrect it', async () => {
  jest.useFakeTimers();
  let finish!: (v: unknown) => void;
  fetchMock.mockReturnValueOnce(active({expiresAt:new Date(Date.now()+2000).toISOString(),secondsRemaining:2}))
    .mockReturnValueOnce(new Promise(done => {finish = done;}))
    .mockReturnValue(reply(404,{error:'not_found',message:'Live share has expired'}));
  const view = await render(<SafeReturnLiveShareScreen />);
  await view.findByText('Private area');
  await fireEvent.press(view.getByLabelText('Refresh'));
  await act(async () => { jest.advanceTimersByTime(2050); });
  expect(view.queryByText('Private area')).toBeNull();
  await act(async () => { finish(await active()); });
  expect(view.queryByText('Private area')).toBeNull();
  expect(view.getByTestId('live-share-ended')).toBeTruthy();
});

test.each([503,200])('an unverified stop (%i) offers retry without reporting success', async status => {
  const ask = jest.spyOn(Alert,'alert').mockImplementation(() => {});
  const stopped = jest.fn();
  fetchMock.mockReturnValueOnce(reply(status,{ok:true,share:{id:'wrong',status:'stopped'}}))
    .mockReturnValueOnce(reply(200,{ok:true,share:{id:'share-1',status:'stopped'}}));
  const view = await render(<LiveShareStatusCard sessionId="session-1" shareId="share-1" expiresAt={null} onStopped={stopped} />);
  const stop = async () => {
    await fireEvent.press(view.getByRole('button',{name:'Stop sharing'}));
    const answer = ask.mock.calls.at(-1)?.[2]?.find(b => b.style === 'destructive')?.onPress;
    expect(answer).toBeDefined();
    await act(async () => { await answer?.(); });
  };
  await stop();
  expect(stopped).not.toHaveBeenCalled();
  expect(view.getByRole('alert')).toBeTruthy();
  await stop();
  expect(stopped).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls[0][0]).toMatch(/\/sessions\/session-1\/live-share\/stop$/);
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({shareId:'share-1'});
});

test.each(['offline','503'])('TM-SR-03 keeps a labelled last area only for a temporary %s failure while the same grant is current', async reason => {
  jest.useFakeTimers();
  fetchMock.mockReturnValueOnce(active({expiresAt:new Date(Date.now()+3000).toISOString(),secondsRemaining:3}));
  if (reason === 'offline') fetchMock.mockRejectedValueOnce(new Error('offline'));
  else fetchMock.mockReturnValueOnce(reply(503,{error:'degraded_unavailable'}));
  const view = await render(<SafeReturnLiveShareScreen />);
  await view.findByText('Private area');
  await fireEvent.press(view.getByLabelText('Refresh'));
  expect(view.getByText(/showing the area from/)).toBeTruthy();
  expect(view.getByText('Private area')).toBeTruthy();
  fetchMock.mockReturnValue(reply(404,{error:'not_found',message:'Live share has expired'}));
  await act(async () => { jest.advanceTimersByTime(3000); });
  expect(view.queryByText('Private area')).toBeNull();
  expect(view.getByTestId('live-share-ended')).toBeTruthy();
});

test('a stop confirmation cannot follow the traveler into another session', async () => {
  const ask = jest.spyOn(Alert,'alert').mockImplementation(() => {});
  const view = await render(<LiveShareStatusCard sessionId="s1" shareId="a" expiresAt={null} />);
  await fireEvent.press(view.getByRole('button',{name:'Stop sharing'}));
  const answer = ask.mock.calls.at(-1)?.[2]?.find(b => b.style === 'destructive')?.onPress;
  expect(answer).toBeDefined();
  await view.rerender(<LiveShareStatusCard sessionId="s2" shareId="b" expiresAt={null} />);
  await act(async () => { await answer?.(); });
  expect(fetchMock).not.toHaveBeenCalled();
});

test('an ended share that was replaced leads to the current one; anything but a share id does not', async () => {
  const id = '99999999-0000-4000-8000-000000000001';
  fetchMock.mockReturnValueOnce(reply(404, { error: 'not_found', message: 'A newer live share with you is open. Look for it in your notifications', newerShareId: id }));
  const view = await render(<SafeReturnLiveShareScreen />);
  const button = await waitFor(() => view.getByRole('button', { name: 'Open the current share' }));
  expect(view.getByText('This live share has ended. A newer live share with you is open.')).toBeTruthy();
  await act(async () => { fireEvent.press(button); });
  expect(mockReplace).toHaveBeenCalledWith(`/safe-return/${id}`);
  await view.unmount();

  fetchMock.mockReturnValueOnce(reply(404, { error: 'not_found', message: 'Live share is no longer active', newerShareId: '../settings' }));
  const other = await render(<SafeReturnLiveShareScreen />);
  await waitFor(() => expect(other.getByTestId('live-share-ended')).toBeTruthy());
  expect(other.queryByRole('button', { name: 'Open the current share' })).toBeNull();
});

describe('when the time runs out while the contact is watching', () => {
  const newer = '99999999-0000-4000-8000-000000000001';
  /** Shows a share of two seconds, lets it run out, and answers the last question with `finish`. */
  async function runOut() {
    jest.useFakeTimers();
    let finish!: (answer: unknown) => void;
    fetchMock.mockReturnValueOnce(active({ expiresAt: new Date(Date.now() + 2000).toISOString(), secondsRemaining: 2 }))
      .mockReturnValueOnce(new Promise(done => { finish = done; }));
    const view = await render(<SafeReturnLiveShareScreen />);
    await view.findByText('Private area');
    await act(async () => { jest.advanceTimersByTime(2050); });
    // The area goes at once; "ended" waits for the answer.
    expect(view.queryByText('Private area')).toBeNull();
    expect(view.queryByText(/has ended/)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    return { view, answer: (value: unknown) => act(async () => { finish(await value); }) };
  }

  test('a share that was replaced leads to the newer one', async () => {
    const { view, answer } = await runOut();
    await answer(reply(404, { error: 'not_found', message: 'A newer live share with you is open.', newerShareId: newer }));
    await act(async () => { fireEvent.press(view.getByRole('button', { name: 'Open the current share' })); });
    expect(mockReplace).toHaveBeenCalledWith(`/safe-return/${newer}`);
  });

  test.each([
    ['names no newer share', () => reply(404, { error: 'not_found', message: 'Live share has expired' })],
    ['still allows a moment more', () => active()],
  ])('an answer that %s ends the view, and nothing more is asked', async (_name, value) => {
    const { view, answer } = await runOut();
    await answer(value());
    expect(view.getByText(/This live share has ended/)).toBeTruthy();
    expect(view.queryByText('Private area')).toBeNull();
    expect(view.queryByRole('button', { name: 'Open the current share' })).toBeNull();
    await act(async () => { jest.advanceTimersByTime(180_000); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('no answer offers Retry, and Retry can still find the newer share', async () => {
    const { view, answer } = await runOut();
    await answer(reply(503, { error: 'degraded_unavailable', retryable: true, shareEnded: true }));
    expect(view.queryByText(/has ended/)).toBeNull();
    fetchMock.mockReturnValueOnce(reply(404, { error: 'not_found', newerShareId: newer }));
    await act(async () => { fireEvent.press(view.getByLabelText('Retry')); });
    expect(view.getByRole('button', { name: 'Open the current share' })).toBeTruthy();
  });
});

test('an answer that arrives after its own time is asked about once more', async () => {
  const late = new Date(Date.now() - 1000).toISOString();
  fetchMock.mockReturnValueOnce(active({ expiresAt: late, secondsRemaining: 5 }))
    .mockReturnValueOnce(active({ expiresAt: late, secondsRemaining: 5 }));
  const view = await render(<SafeReturnLiveShareScreen />);
  expect(await view.findByTestId('live-share-ended')).toBeTruthy();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test('a 503 that says the share itself is over takes the area away; the server only could not look for a newer one', async () => {
  fetchMock.mockReturnValueOnce(active())
    .mockReturnValueOnce(reply(503, { error: 'degraded_unavailable', retryable: true, shareEnded: true }));
  const view = await render(<SafeReturnLiveShareScreen />);
  await view.findByText('Private area');
  await fireEvent.press(view.getByLabelText('Refresh'));
  await waitFor(() => expect(view.getByLabelText('Retry')).toBeTruthy());
  expect(view.queryByText('Private area')).toBeNull();
  expect(view.queryByText(/has ended/)).toBeNull();
});
