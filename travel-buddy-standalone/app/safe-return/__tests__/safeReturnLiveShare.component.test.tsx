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
  router: { push: jest.fn(), back: jest.fn(), canGoBack: () => false, replace: (...a: unknown[]) => mockReplace(...a) },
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
    areaObservedAt: new Date(Date.now() - ms).toISOString(), areaFreshness, ...hour(),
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
  fetchMock.mockReturnValueOnce(reply(200, { ok: true, share: { shareId: 'share-1', status: 'active', sharingUserName: 'Ana', approximateArea: 'Porto', ...hour() } }));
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
  mockReplace.mockClear();
  mockParams = { shareId: '' };
  const view = await render(<SafeReturnLiveShareScreen />);
  expect(view.getByTestId('live-share-bad-link')).toBeTruthy();
  await fireEvent.press(view.getByLabelText('Back'));
  expect(mockReplace).toHaveBeenCalledWith('/');
  expect(fetchMock).not.toHaveBeenCalled();
});

/** Every share has an end time. */
function hour() {
  return { expiresAt: new Date(Date.now() + 3_600_000).toISOString(), secondsRemaining: 3600 };
}

function active(extra: Record<string, unknown> = {}) {
  return reply(200, { ok: true, share: {
    shareId:'share-1', status:'active', sharingUserName:'Private traveler', approximateArea:'Private area',
    ...hour(), ...extra,
  } });
}

test.each([{ expiresAt: null, secondsRemaining: null }, { expiresAt: null }])('an older server that sends a share without an end time (%j) shows nothing of it: it is over', async extra => {
  const share = { shareId: 'share-1', status: 'active', sharingUserName: 'Private traveler', approximateArea: 'Private area', ...extra };
  fetchMock.mockReturnValueOnce(reply(200, { ok: true, share }));
  const view = await render(<SafeReturnLiveShareScreen />);
  await waitFor(() => expect(view.getByTestId('live-share-ended')).toBeTruthy());
  for (const shown of ['Private area', 'Private traveler', /until they stop/i]) expect(view.queryByText(shown)).toBeNull();
  expect(view.queryByLabelText('Retry')).toBeNull();
});

test.each([
  {shareId:'share-2'}, {status:'stopped'}, {status:'expired'}, {status:'unknown'},
  {expiresAt:'invalid',secondsRemaining:60}, {expiresAt:null,secondsRemaining:300},
  {expiresAt:'2001-01-01T00:00:00Z',secondsRemaining:null}, {expiresAt:'2001-01-01T00:00:00Z',secondsRemaining:-1},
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

/** The app waits this long after its own countdown, so that the server sees the end too. */
const END_WAIT = 2000;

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
  await act(async () => { jest.advanceTimersByTime(END_WAIT); });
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

test('an early stop removes a live area on the first foreground check without a push', async () => {
  jest.useFakeTimers();
  fetchMock.mockReturnValueOnce(active()).mockReturnValueOnce(reply(404, { error: 'not_found' }));
  const view = await render(<SafeReturnLiveShareScreen />);
  await view.findByText('Private area');
  await act(async () => { await jest.advanceTimersByTimeAsync(3_000); });
  expect(view.queryByText('Private area')).toBeNull();
  expect(view.getByTestId('live-share-ended')).toBeTruthy();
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
  await act(async () => { jest.advanceTimersByTime(END_WAIT); });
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

const newer = '99999999-0000-4000-8000-000000000001';
/** Active, with `seconds` left on the server and an end that the phone's clock reads as `phoneAhead` ms earlier. */
const timed = (seconds: number, phoneAhead = 0) =>
  active({ expiresAt: new Date(Date.now() + seconds * 1000 - phoneAhead).toISOString(), secondsRemaining: seconds });
const later = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });

describe('when the time runs out while the contact is watching', () => {
  /** Shows a share of two seconds and lets it run out: the area goes at once, the question follows after the wait. */
  async function runOut(...answers: Array<() => unknown>) {
    jest.useFakeTimers();
    fetchMock.mockReturnValueOnce(timed(2));
    for (const value of answers) fetchMock.mockImplementationOnce(value);
    const view = await render(<SafeReturnLiveShareScreen />);
    await view.findByText('Private area');
    await later(2050);
    expect(view.queryByText('Private area')).toBeNull();
    expect(view.queryByText(/has ended/)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    return view;
  }

  test('the question waits until the server must see the end too, and leads to the newer share', async () => {
    // As the real server: it rounds the seconds down, so it still calls the share active for up to a second more.
    let serverEnd = 0;
    const view = await runOut(() => Date.now() < serverEnd ? active()
      : reply(404, { error: 'not_found', message: 'A newer live share with you is open.', newerShareId: newer }));
    serverEnd = Date.now() + 950;
    await later(END_WAIT);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await act(async () => { fireEvent.press(view.getByRole('button', { name: 'Open the current share' })); });
    expect(mockReplace).toHaveBeenCalledWith(`/safe-return/${newer}`);
  });

  test('an answer that names no newer share ends the view, and nothing more is asked', async () => {
    const view = await runOut(() => reply(404, { error: 'not_found', message: 'Live share has expired' }));
    await later(END_WAIT);
    expect(view.getByText('This live share has ended. Live share has expired.')).toBeTruthy();
    expect(view.queryByRole('button', { name: 'Open the current share' })).toBeNull();
    await later(180_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('an answer without time left shows nothing and is asked about again, and then leads to the newer share', async () => {
    const view = await runOut(() => timed(0), () => reply(404, { error: 'not_found', newerShareId: newer }));
    await later(END_WAIT);
    expect(view.queryByText('Private area')).toBeNull();
    expect(view.queryByText(/has ended/)).toBeNull();
    await later(END_WAIT);
    expect(view.getByRole('button', { name: 'Open the current share' })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  test.each([0, 1])('answers that keep giving %i seconds are asked about three times, then Retry is offered', async seconds => {
    const view = await runOut();
    fetchMock.mockImplementation(() => timed(seconds));
    for (let i = 0; i < 60; i += 1) await later(1000);
    expect(fetchMock).toHaveBeenCalledTimes(1 + 3);
    expect(view.queryByText('Private area')).toBeNull();
    expect(view.queryByText(/has ended/)).toBeNull();
    fetchMock.mockImplementation(() => timed(600));
    await act(async () => { fireEvent.press(view.getByLabelText('Retry')); });
    expect(view.getByText('Private area')).toBeTruthy();
  });

  test('a share that is still active with real time left is shown again', async () => {
    const view = await runOut(() => timed(480));
    await later(END_WAIT);
    expect(view.getByText('Private area')).toBeTruthy();
    expect(view.getByText('Ends in 8m 00s')).toBeTruthy();
  });

  test('no answer offers Retry, and Retry can still find the newer share', async () => {
    const view = await runOut(() => reply(404, { error: 'not_found', newerShareUnknown: true, message: 'We could not check whether a newer one is open.' }));
    await later(END_WAIT);
    expect(view.queryByText(/has ended/)).toBeNull();
    fetchMock.mockReturnValueOnce(reply(404, { error: 'not_found', newerShareId: newer }));
    await act(async () => { fireEvent.press(view.getByLabelText('Retry')); });
    expect(view.getByRole('button', { name: 'Open the current share' })).toBeTruthy();
  });

  test('one question at a time: while one is on its way, no other is asked', async () => {
    const view = await runOut(() => new Promise(() => {}));
    await later(END_WAIT);
    await later(5000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(view.getByTestId('live-share-loading')).toBeTruthy();
  });

  test.each(['unmount', 'background'])('after %s the waiting question is not asked', async how => {
    const changes = jest.spyOn(AppState, 'addEventListener');
    const view = await runOut();
    if (how === 'unmount') await view.unmount();
    else await act(async () => {
      for (const [name, handler] of changes.mock.calls) if (name === 'change') (handler as (s: string) => void)('background');
    });
    await later(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('the time left is the server\'s, whatever the phone\'s clock says', () => {
  test('clock skew cannot hide a stale area or age a fresh one', async () => {
    jest.useFakeTimers();
    const hour = 3_600_000;
    const location = (serverNow: number, age: number) => active({
      areaStatus: 'known', areaFreshness: age ? 'LAST_KNOWN' : 'LIVE',
      areaObservedAt: new Date(serverNow - age).toISOString(),
      expiresAt: new Date(serverNow + hour).toISOString(), secondsRemaining: 3600,
    });
    fetchMock.mockReturnValueOnce(location(Date.now() + 6 * hour, 3 * hour))
      .mockReturnValueOnce(location(Date.now() - 6 * hour, 0));
    const view = await render(<SafeReturnLiveShareScreen />);
    await view.findByText('Private area');
    expect(view.getByText('Last seen here 3 hr ago · not a live location')).toBeTruthy();
    await fireEvent.press(view.getByLabelText('Refresh'));
    await waitFor(() => expect(view.queryByTestId('live-share-area-age')).toBeNull());
  });

  test('a phone clock that runs ahead does not end an active share', async () => {
    fetchMock.mockReturnValueOnce(timed(480, 10 * 60_000));
    const view = await render(<SafeReturnLiveShareScreen />);
    expect(await view.findByText('Private area')).toBeTruthy();
    expect(view.getByText('Ends in 8m 00s')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('a phone clock that runs behind does not keep an ended one', async () => {
    jest.useFakeTimers();
    fetchMock.mockReturnValueOnce(timed(2, -10 * 60_000));
    const view = await render(<SafeReturnLiveShareScreen />);
    await view.findByText('Private area');
    await later(2050);
    expect(view.queryByText('Private area')).toBeNull();
  });

  test('a clock that is set back while the contact watches does not add time', async () => {
    jest.useFakeTimers();
    let steady = 0;
    const now = jest.spyOn(performance, 'now').mockImplementation(() => steady);
    fetchMock.mockReturnValueOnce(timed(5));
    const view = await render(<SafeReturnLiveShareScreen />);
    await view.findByText('Private area');
    jest.setSystemTime(Date.now() - 10 * 60_000);
    steady = 6000;
    await later(1000);
    expect(view.queryByText('Private area')).toBeNull();
    now.mockRestore();
  });

  test.each(['the countdown', 'the refresh'])('after the phone slept past the end, %s removes the old area first', async first => {
    jest.useFakeTimers();
    fetchMock.mockReturnValueOnce(timed(300)).mockImplementation(() => reply(404, { error: 'not_found', newerShareId: newer }));
    const view = await render(<SafeReturnLiveShareScreen />);
    await view.findByText('Private area');
    jest.setSystemTime(Date.now() + 10 * 60_000); // the timers stood still
    if (first === 'the refresh') await fireEvent.press(view.getByLabelText('Refresh'));
    else await later(1000);
    expect(view.queryByText('Private area')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await later(END_WAIT);
    expect(view.getByRole('button', { name: 'Open the current share' })).toBeTruthy();
  });

  test('an answer that took longer than the time it names is not shown', async () => {
    jest.useFakeTimers();
    let finish!: (answer: unknown) => void;
    fetchMock.mockReturnValueOnce(new Promise(done => { finish = done; }))
      .mockImplementation(() => reply(404, { error: 'not_found', message: 'Live share has expired' }));
    const view = await render(<SafeReturnLiveShareScreen />);
    await later(4000);
    await act(async () => { finish(await timed(3)); });
    expect(view.queryByText('Private area')).toBeNull();
    await later(END_WAIT);
    expect(view.getByTestId('live-share-ended')).toBeTruthy();
  });

  test('an older server that names only the time of the end still works', async () => {
    jest.useFakeTimers();
    const body = (over: object) => ({ shareId: 'share-1', status: 'active', sharingUserName: 'Ana', approximateArea: 'Porto', ...over });
    fetchMock.mockReturnValueOnce(reply(200, { ok: true, share: body({ expiresAt: new Date(Date.now() + 3000).toISOString() }) }))
      .mockImplementationOnce(() => reply(200, { ok: true, share: body({ expiresAt: new Date(Date.now() + 90_000).toISOString() }) }));
    const view = await render(<SafeReturnLiveShareScreen />);
    expect(await view.findByText('Ends in 3s')).toBeTruthy();
    await later(3000);
    expect(view.queryByText('Porto')).toBeNull();
    await later(END_WAIT);
    expect(view.getByText('Ends in 1m 30s')).toBeTruthy();
  });
});

test('a 404 that says a newer share could not be looked for takes the area away and offers Retry', async () => {
  fetchMock.mockReturnValueOnce(active())
    .mockReturnValueOnce(reply(404, { error: 'not_found', newerShareUnknown: true, message: 'We could not check whether a newer one is open.' }));
  const view = await render(<SafeReturnLiveShareScreen />);
  await view.findByText('Private area');
  await fireEvent.press(view.getByLabelText('Refresh'));
  await waitFor(() => expect(view.getByLabelText('Retry')).toBeTruthy());
  expect(view.queryByText('Private area')).toBeNull();
  expect(view.getByText("This share is over, but a newer one with you may be open. We couldn't check. Try again.")).toBeTruthy();
});
