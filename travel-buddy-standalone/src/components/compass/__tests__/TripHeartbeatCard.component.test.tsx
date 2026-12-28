/**
 * TripHeartbeatCard component tests (Phase 13 Trip Autopilot).
 *
 * Verifies:
 *  - renders health status + concrete issue reasons from the heartbeat
 *  - pending proposals render with Apply / Keep-as-is actions
 *  - confirming a proposal calls the resolve service with 'confirm'
 *  - hidden entirely when Compass is disabled (honest fallback)
 */
import React from 'react';
import { act, render, screen, waitFor, fireEvent, within } from '@testing-library/react-native';

const mockFetchHeartbeat = jest.fn();
const mockRunCheck = jest.fn();
const mockFetchProposals = jest.fn();
const mockResolve = jest.fn();
const mockFetchSettings = jest.fn();
const mockPutSettings = jest.fn();

// NOTE: intentionally exhaustive — TripHeartbeatCard imports exactly these four
// functions; requireActual would drag in supabase/env config into the jest env.
jest.mock('../../../services/compass', () => ({
  fetchTripHeartbeat: (...a: unknown[]) => mockFetchHeartbeat(...a),
  runTripAutopilotCheck: (...a: unknown[]) => mockRunCheck(...a),
  fetchAutopilotProposals: (...a: unknown[]) => mockFetchProposals(...a),
  resolveAutopilotProposal: (...a: unknown[]) => mockResolve(...a),
  fetchAutopilotSettings: (...a: unknown[]) => mockFetchSettings(...a),
  putAutopilotSettings: (...a: unknown[]) => mockPutSettings(...a),
}));

import { TripHeartbeatCard } from '../TripHeartbeatCard.tsx';

const HEARTBEAT = {
  status: 'at_risk',
  issues: [
    {
      type: 'timing_conflict',
      severity: 'high',
      itemIds: ['i1', 'i2'],
      reason: '"Harbor tour" ends 17:30, "Dinner" starts 18:00 — only 30 min gap but getting there takes about 40 min.',
    },
  ],
  risks: [{ type: 'weather', label: 'Rain on 2026-07-22', detail: 'Rain, 12 mm — plans that day may need an indoor backup.' }],
  pendingProposals: 1,
  itemCounts: { fixed: 1, flexible: 2, optional: 0, total: 3 },
  nextItem: { id: 'i1', title: 'Harbor tour', startsAt: null, dayDate: null },
};

const PROPOSAL = {
  id: 'prop-1',
  issueType: 'timing_conflict',
  severity: 'attention',
  reason: 'Suggest starting "Dinner" 40 min later.',
  changes: [],
  status: 'pending',
  createdAt: '2026-07-21T00:00:00Z',
  resolvedAt: null,
};

const SETTINGS = {
  enabled: true,
  allowMoveFlexible: true,
  allowMoveOptional: true,
  allowRemoveOptional: false,
};

describe('TripHeartbeatCard', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFetchHeartbeat.mockResolvedValue({ ok: true, compassEnabled: true, heartbeat: HEARTBEAT });
    mockRunCheck.mockResolvedValue({ ok: true });
    mockFetchProposals.mockResolvedValue({ ok: true, proposals: [PROPOSAL] });
    mockResolve.mockResolvedValue({ ok: true, applied: 1, blocked: [] });
    mockFetchSettings.mockResolvedValue({ ok: true, compassEnabled: true, settings: SETTINGS });
    mockPutSettings.mockImplementation(async (_tripId: string, patch: Record<string, boolean>) => ({
      ok: true,
      compassEnabled: true,
      settings: { ...SETTINGS, ...patch },
    }));
  });

  it('renders status, issue reasons, risks, and a pending proposal', async () => {
    await render(<TripHeartbeatCard tripId="trip-1" />);
    await waitFor(() => expect(screen.getByTestId('trip-heartbeat-card')).toBeTruthy());
    expect(screen.getByText('At risk')).toBeTruthy();
    expect(screen.getByText(/Harbor tour.*40 min/)).toBeTruthy();
    expect(screen.getByText(/Rain on 2026-07-22/)).toBeTruthy();
    expect(screen.getByTestId('autopilot-proposal-prop-1')).toBeTruthy();
    expect(screen.getByText(/Suggest starting "Dinner"/)).toBeTruthy();
  });

  it('confirming a proposal calls resolve with confirm', async () => {
    await render(<TripHeartbeatCard tripId="trip-1" />);
    await waitFor(() => expect(screen.getByTestId('autopilot-confirm-prop-1')).toBeTruthy());
    fireEvent.press(screen.getByTestId('autopilot-confirm-prop-1'));
    await waitFor(() => expect(mockResolve).toHaveBeenCalledWith('prop-1', 'confirm'));
  });

  it('its controls are buttons, busy and disabled while they work', async () => {
    let answered!: (answer: unknown) => void, checked!: (answer: unknown) => void;
    mockResolve.mockReturnValue(new Promise((resolve) => { answered = resolve; }));
    mockRunCheck.mockReturnValue(new Promise((resolve) => { checked = resolve; }));
    await render(<TripHeartbeatCard tripId="trip-1" />);
    await waitFor(() => expect(screen.getByTestId('autopilot-confirm-prop-1')).toBeTruthy());
    const button = (name: string) => screen.getByRole('button', { name });

    expect(button('Autopilot permissions').props.accessibilityState).toMatchObject({ expanded: false });
    await fireEvent.press(button('Autopilot permissions'));
    expect(button('Autopilot permissions').props.accessibilityState).toMatchObject({ expanded: true });

    for (const name of ['Apply', 'Keep as is']) expect(button(name).props.accessibilityState).toMatchObject({ busy: false, disabled: false });
    await act(async () => { void fireEvent.press(button('Apply')); });
    for (const name of ['Apply', 'Keep as is']) expect(button(name).props.accessibilityState).toMatchObject({ busy: true, disabled: true });
    await act(async () => { answered({ ok: true, applied: 1, blocked: [] }); });

    await act(async () => { void fireEvent.press(button('Check my trip now')); });
    expect(button('Checking…').props.accessibilityState).toMatchObject({ busy: true, disabled: true });
    await act(async () => { checked({ ok: true }); });
    expect(button('Check my trip now').props.accessibilityState).toMatchObject({ busy: false, disabled: false });
  });

  it('says what was not done, and why, until the next answer', async () => {
    const TRY_AGAIN = 'This could not be finished right now. Please try again in a moment.';
    const answers: [Record<string, unknown>, string[]][] = [
      [{ ok: true, applied: 0, blocked: ['Dinner: item is Fixed — never auto-moved'] }, ['Dinner: item is Fixed — never auto-moved']],
      [{ ok: true, applied: 1, blocked: ['Dinner: TRIP_AUTH_NOT_CREW', 'Museum: item no longer exists'] }, ['Dinner: this could not be changed', 'Museum: item no longer exists']],
      [{ ok: true, applied: 0, blocked: ['evidence no longer holds: the timing conflict'], expired: true }, ['This is no longer needed.']],
      [{ ok: false, error: 'http_503' }, [TRY_AGAIN]],
      [{ ok: false, error: 'network_error' }, [TRY_AGAIN]],
      [{ ok: false, error: 'http_403' }, ['You cannot change this plan at the moment.']],
      [{ ok: false, error: 'http_409' }, ['This suggestion is no longer open.']],
      [{ ok: false, error: 'under_way' }, ['This suggestion is being carried out just now. Look at it again in a minute.']],
      [{ ok: true, applied: 1, blocked: [] }, []],
    ];
    await render(<TripHeartbeatCard tripId="trip-1" />);
    await waitFor(() => expect(screen.getByTestId('autopilot-confirm-prop-1')).toBeTruthy());
    expect(screen.queryByTestId('autopilot-not-done')).toBeNull();
    for (const [answer, lines] of answers) {
      const read = mockFetchProposals.mock.calls.length;
      mockResolve.mockResolvedValueOnce(answer);
      await fireEvent.press(screen.getByTestId('autopilot-confirm-prop-1'));
      await waitFor(() => expect(mockFetchProposals.mock.calls.length).toBe(read + 1));
      await waitFor(() => expect(screen.getByTestId('autopilot-confirm-prop-1').props.accessibilityState?.disabled).not.toBe(true));
      const said = screen.queryByTestId('autopilot-not-done');
      expect(said ? within(said).getAllByText(/./).map((line) => line.props.children) : []).toEqual(lines);
      if (said) expect(said.props.accessibilityRole).toBe('alert');
    }
  });

  it('a suggestion that could not be turned down says so, and a new check clears the line', async () => {
    mockResolve.mockResolvedValue({ ok: false, error: 'http_500' });
    await render(<TripHeartbeatCard tripId="trip-1" />);
    await waitFor(() => expect(screen.getByTestId('autopilot-decline-prop-1')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('autopilot-decline-prop-1'));
    await waitFor(() => expect(screen.getByTestId('autopilot-not-done')).toBeTruthy());
    expect(screen.getByTestId('autopilot-proposal-prop-1')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('trip-heartbeat-check'));
    await waitFor(() => expect(screen.queryByTestId('autopilot-not-done')).toBeNull());
  });

  it('a check that did not run says so', async () => {
    const alert = jest.spyOn(require('react-native').Alert, 'alert').mockImplementation(() => {});
    mockRunCheck.mockResolvedValueOnce({ ok: false, error: 'http_500' });
    await render(<TripHeartbeatCard tripId="trip-1" />);
    await fireEvent.press(await screen.findByTestId('trip-heartbeat-check'));
    await waitFor(() => expect(alert).toHaveBeenCalledWith('Could not check this trip', expect.any(String)));
    await fireEvent.press(screen.getByTestId('trip-heartbeat-check'));
    await waitFor(() => expect(mockRunCheck).toHaveBeenCalledTimes(2));
    expect(alert).toHaveBeenCalledTimes(1);
    alert.mockRestore();
  });

  it('renders nothing when Compass is disabled', async () => {
    mockFetchHeartbeat.mockResolvedValue({ ok: true, compassEnabled: false });
    await render(<TripHeartbeatCard tripId="trip-1" />);
    await waitFor(() => expect(screen.queryByTestId('trip-heartbeat-card')).toBeNull());
  });

  it('opens the permissions panel and toggling a grant persists via PUT', async () => {
    await render(<TripHeartbeatCard tripId="trip-1" />);
    await waitFor(() => expect(screen.getByTestId('autopilot-settings-toggle')).toBeTruthy());
    fireEvent.press(screen.getByTestId('autopilot-settings-toggle'));
    await waitFor(() => expect(screen.getByTestId('autopilot-settings-panel')).toBeTruthy());
    expect(screen.getByTestId('autopilot-switch-enabled')).toBeTruthy();
    expect(screen.getByTestId('autopilot-switch-allowMoveFlexible')).toBeTruthy();
    expect(screen.getByTestId('autopilot-switch-allowMoveOptional')).toBeTruthy();
    expect(screen.getByTestId('autopilot-switch-allowRemoveOptional')).toBeTruthy();

    expect(screen.getByRole('switch', {name:'Move flexible plans'}).props.value).toBe(true);
    const remove = screen.getByRole('switch', {name:'Remove optional plans'});
    expect(remove.props.value).toBe(false);
    await fireEvent(remove, 'valueChange', true);
    await waitFor(() =>
      expect(mockPutSettings).toHaveBeenCalledWith('trip-1', { allowRemoveOptional: true }),
    );
  });

  it('turning Autopilot off hides Check my trip now but keeps the health view', async () => {
    mockFetchSettings.mockResolvedValue({
      ok: true,
      compassEnabled: true,
      settings: { ...SETTINGS, enabled: false },
    });
    await render(<TripHeartbeatCard tripId="trip-1" />);
    await waitFor(() => expect(screen.getByTestId('trip-heartbeat-card')).toBeTruthy());
    expect(screen.getByText('At risk')).toBeTruthy();
    expect(screen.getByTestId('autopilot-off-note')).toBeTruthy();
    expect(screen.queryByTestId('trip-heartbeat-check')).toBeNull();
  });
});
