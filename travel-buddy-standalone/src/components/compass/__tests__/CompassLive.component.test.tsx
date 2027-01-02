/**
 * CompassLive component tests (Phase 12).
 *
 * Covers:
 *   - an already-active session resumes on mount: LIVE header, current/next
 *     stop from rolling context, and the prominent stop control render
 *   - inactive state renders the explicit "Go Live" start row; pressing it
 *     calls startCompassLive (explicit opt-in — nothing starts on its own)
 */
import React from 'react';
import { render, fireEvent, waitFor } from '@testing-library/react-native';

// NOTE: intentionally minimal — CompassLive only uses useFocusEffect;
// requireActual('expo-router') drags in native navigation internals that
// crash under jest-expo. The mock runs the focus callback like an effect.
jest.mock('expo-router', () => {
  const ReactActual = require('react');
  return {
    useFocusEffect: (cb: () => void | (() => void)) => ReactActual.useEffect(cb, [cb]),
  };
});

const mockFetchSession = jest.fn();
const mockStart = jest.fn();
const mockStop = jest.fn();
const mockCheck = jest.fn();
jest.mock('../../../services/compass.ts', () => ({
  ...jest.requireActual('../../../services/compass.ts'),
  fetchCompassLiveSession: (...a: unknown[]) => mockFetchSession(...a),
  startCompassLive: (...a: unknown[]) => mockStart(...a),
  stopCompassLive: (...a: unknown[]) => mockStop(...a),
  checkCompassLive: (...a: unknown[]) => mockCheck(...a),
}));

import { CompassLive } from '../CompassLive.tsx';
import { emitNotificationEvent } from '../../../services/notificationEvents.ts';
import { act } from '@testing-library/react-native';

const ACTIVE_SESSION = {
  id: 'ls-1',
  status: 'active',
  context: {
    city: 'Cebu City',
    tripId: 'trip-1',
    currentStop: { id: 'item-a', title: 'Basilica visit', startsAt: null },
    nextItem: { id: 'item-b', title: 'Lechon lunch', startsAt: null },
    minutesToNext: 42,
    recentEvents: [],
    updatedAt: new Date().toISOString(),
  },
  checksRun: 2,
  nudgesDelivered: 1,
  startedAt: new Date().toISOString(),
};

afterEach(() => jest.clearAllMocks());

describe('CompassLive', () => {
  it('resumes an active session on mount with context and a stop control', async () => {
    mockFetchSession.mockResolvedValue({ ok: true, compassEnabled: true, active: true, session: ACTIVE_SESSION });
    mockCheck.mockResolvedValue({ ok: true, compassEnabled: true, active: true, session: ACTIVE_SESSION, delivered: [] });

    const view = await render(<CompassLive />);
    await waitFor(() => expect(view.getByTestId('live-active')).toBeTruthy());

    expect(view.getByText(/Live in Cebu City/)).toBeTruthy();
    expect(view.getByText(/Now: Basilica visit/)).toBeTruthy();
    expect(view.getByText(/Next: Lechon lunch/)).toBeTruthy();
    expect(view.getByText(/~42 min/)).toBeTruthy();
    expect(view.getByText('End live session')).toBeTruthy();
    expect(mockStart).not.toHaveBeenCalled();
  });

  it('renders the explicit Go Live row when inactive and starts only on press', async () => {
    mockFetchSession.mockResolvedValue({ ok: true, compassEnabled: true, active: false, session: null });
    mockStart.mockResolvedValue({ ok: true, compassEnabled: true, active: true, session: ACTIVE_SESSION });

    const view = await render(<CompassLive />);
    await waitFor(() => expect(view.getByTestId('live-start')).toBeTruthy());
    expect(view.getByText('Go Live with Compass')).toBeTruthy();
    expect(mockStart).not.toHaveBeenCalled();

    fireEvent.press(view.getByTestId('live-start'));
    await waitFor(() => expect(mockStart).toHaveBeenCalledTimes(1));
  });

  // NOTE: the setNudges visual commit from an out-of-band event-bus setState
  // never renders under this jest-expo/React 19 renderer (known renderer
  // wall), so this test asserts the wiring — an immediate refresh check fires
  // on a compass.live.* event and unrelated events are ignored — via the mock
  // call counts, which observe the synchronous listener dispatch.
  // The on-screen render of the nudge card IS covered end-to-end: see
  // CompassLiveNudge.webrender.test.tsx, which runs the same component under
  // react-native-web + real react-dom (jest.web.config.js) where the commit
  // works, and asserts the card text is visible the instant the event fires.
  it('says so when a session could not be started, and starts on the next press', async () => {
    mockFetchSession.mockResolvedValue({ ok: true, compassEnabled: true, active: false, session: null });
    mockStart.mockResolvedValueOnce({ ok: false, error: 'http_500' })
      .mockResolvedValueOnce({ ok: true, compassEnabled: true, active: true, session: ACTIVE_SESSION });
    const { getByTestId, findByTestId, findByText, queryByTestId } = await render(<CompassLive />);
    await fireEvent.press(getByTestId('live-start'));
    await findByText("Couldn't start the live session. Nothing is running. Tap to try again.");
    await fireEvent.press(getByTestId('live-start'));
    await findByTestId('live-active');
    expect(queryByTestId('live-refused')).toBeNull();
  });

  it('does not say that nothing runs when no reply came', async () => {
    mockFetchSession.mockResolvedValue({ ok: true, compassEnabled: true, active: false, session: null });
    mockStart.mockResolvedValueOnce({ ok: false, error: 'network_error' });
    const { getByTestId, findByText, queryByText } = await render(<CompassLive />);
    await fireEvent.press(getByTestId('live-start'));
    await findByText('No reply came, so it is not known whether the live session is on. Tap to try again.');
    expect(queryByText(/Nothing is running/)).toBeNull();
  });

  it('keeps the session on screen when it could not be ended', async () => {
    mockFetchSession.mockResolvedValue({ ok: true, compassEnabled: true, active: true, session: ACTIVE_SESSION });
    mockCheck.mockResolvedValue({ ok: true, active: true, session: ACTIVE_SESSION, delivered: [] });
    mockStop.mockResolvedValueOnce({ ok: false, error: 'network_error' }).mockResolvedValueOnce({ ok: true, active: false, summary: null });
    const { findByTestId, getByTestId, findByText } = await render(<CompassLive />);
    await fireEvent.press(await findByTestId('live-stop'));
    await findByText("Couldn't end the live session. It may still be on. Try again.");
    expect(getByTestId('live-active')).toBeTruthy();
    await fireEvent.press(getByTestId('live-stop'));
    await findByTestId('live-start');
  });

  it('the summary of an ended session is put away with a button', async () => {
    mockFetchSession.mockResolvedValue({ ok: true, compassEnabled: true, active: true, session: ACTIVE_SESSION });
    mockCheck.mockResolvedValue({ ok: true, active: true, session: ACTIVE_SESSION, delivered: [] });
    mockStop.mockResolvedValue({ ok: true, active: false, summary: { durationMinutes: 30, city: 'Cebu City', stopsReached: 1, nudgesDelivered: 1 } });
    const { findByTestId, getByRole, queryByTestId } = await render(<CompassLive />);
    await fireEvent.press(await findByTestId('live-stop'));
    await findByTestId('live-summary');
    await fireEvent.press(getByRole('button', { name: 'Dismiss' }));
    expect(queryByTestId('live-summary')).toBeNull();
  });

  it('refreshes in the moment when a live notification event arrives — and ignores unrelated events', async () => {
    mockFetchSession.mockResolvedValue({ ok: true, compassEnabled: true, active: true, session: ACTIVE_SESSION });
    mockCheck.mockResolvedValue({ ok: true, compassEnabled: true, active: true, session: ACTIVE_SESSION, delivered: [] });

    const view = await render(<CompassLive />);
    await waitFor(() => expect(view.getByTestId('live-active')).toBeTruthy());
    const checksBefore = mockCheck.mock.calls.length;

    await act(async () => {
      emitNotificationEvent({
        eventType: 'compass.live.live_next_up',
        category: 'compass',
        title: 'Next up on your plan',
        body: 'Lechon lunch starts in about 5 min.',
        actionUrl: '/trip/trip-1',
      });
    });
    // The surface refreshed via an immediate check — no 60 s poll wait.
    await waitFor(() => expect(mockCheck.mock.calls.length).toBeGreaterThan(checksBefore));

    // Unrelated notifications never trigger a live check.
    const afterLive = mockCheck.mock.calls.length;
    await act(async () => {
      emitNotificationEvent({ eventType: 'plans.rsvp', title: 'Someone RSVPed', body: 'x' });
    });
    expect(mockCheck.mock.calls.length).toBe(afterLive);
  });
});

describe('CompassLive pull-to-refresh nonce', () => {
  it('re-fetches session state on nonce bump when inactive and reports done', async () => {
    mockFetchSession.mockResolvedValue({ ok: true, compassEnabled: true, active: false, session: null });
    const onRefreshed = jest.fn();

    const view = await render(<CompassLive refreshNonce={0} onRefreshed={onRefreshed} />);
    await waitFor(() => expect(view.getByTestId('live-start')).toBeTruthy());
    expect(mockFetchSession).toHaveBeenCalledTimes(1);
    expect(onRefreshed).not.toHaveBeenCalled();

    // A session was started elsewhere; a pull should pick it up.
    mockFetchSession.mockResolvedValue({ ok: true, compassEnabled: true, active: true, session: ACTIVE_SESSION });
    mockCheck.mockResolvedValue({ ok: true, compassEnabled: true, active: true, session: ACTIVE_SESSION, delivered: [] });
    await act(async () => {
      view.rerender(<CompassLive refreshNonce={1} onRefreshed={onRefreshed} />);
    });
    await waitFor(() => expect(view.getByTestId('live-active')).toBeTruthy());
    expect(mockFetchSession).toHaveBeenCalledTimes(2);
    expect(onRefreshed).toHaveBeenCalledTimes(1);
  });

  it('polls-now on nonce bump when a session is active and reports done', async () => {
    mockFetchSession.mockResolvedValue({ ok: true, compassEnabled: true, active: true, session: ACTIVE_SESSION });
    mockCheck.mockResolvedValue({ ok: true, compassEnabled: true, active: true, session: ACTIVE_SESSION, delivered: [] });
    const onRefreshed = jest.fn();

    const view = await render(<CompassLive refreshNonce={0} onRefreshed={onRefreshed} />);
    await waitFor(() => expect(view.getByTestId('live-active')).toBeTruthy());
    const checksBefore = mockCheck.mock.calls.length;

    await act(async () => {
      view.rerender(<CompassLive refreshNonce={1} onRefreshed={onRefreshed} />);
    });
    await waitFor(() => expect(onRefreshed).toHaveBeenCalledTimes(1));
    expect(mockCheck.mock.calls.length).toBeGreaterThan(checksBefore);
    // still only the mount fetch — active path is a poll-now, not a re-mount fetch
    expect(mockFetchSession).toHaveBeenCalledTimes(1);
  });
});
