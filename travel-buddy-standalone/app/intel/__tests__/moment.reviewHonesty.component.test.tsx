/**
 * Structured Moment — the author flow says what will actually happen.
 *
 * THE DEFECT. Step 2, "Approve & make it live", calls the admin-only approve
 * route (routes/intel.ts handleApproveClaim → requireAdmin). A traveller who
 * presses it gets 403 `forbidden`, and the screen answered "Could not approve —
 * try again": a retry that can never succeed, on a step it presented as theirs.
 * Refusals a retry cannot fix (no consent, a refused shape) were answered the
 * same way on propose, confirm and correct.
 *
 * CONTROLLED evidence: the capture service is a double; no network.
 */
import React from 'react';
import { render, fireEvent } from '@testing-library/react-native';

// NOTE: intentionally exhaustive — expo-router's real module needs a navigator.
jest.mock('expo-router', () => ({
  router: { back: jest.fn(), push: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => mockParams,
}));
let mockParams: Record<string, string> = {};
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — the native haptics module is absent under jest.
jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn().mockResolvedValue(undefined),
  notificationAsync: jest.fn().mockResolvedValue(undefined),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium', Heavy: 'heavy' },
  NotificationFeedbackType: { Success: 'success', Error: 'error', Warning: 'warning' },
}));
// NOTE: intentional stub — flags and Safe Return are not under test here.
jest.mock('../../../src/hooks/useIntelPrompts', () => ({
  useIntelPrompts: () => ({ captureEnabled: true, safeReturnActive: false }),
}));
const mockPropose = jest.fn();
const mockApprove = jest.fn();
const mockConfirm = jest.fn();
const mockCorrect = jest.fn();
// NOTE: intentionally exhaustive — the real service does an authed fetch with a
// native token store; these cases assert only what the screen does with answers.
jest.mock('../../../src/services/intelCapture', () => ({
  proposeClaim: (...a: unknown[]) => mockPropose(...a),
  approveClaim: (...a: unknown[]) => mockApprove(...a),
  confirmClaim: (...a: unknown[]) => mockConfirm(...a),
  correctClaim: (...a: unknown[]) => mockCorrect(...a),
}));

import MomentScreen from '../moment';

const AUTHOR = { observationId: 'obs-1', subjectId: 'place-1', subjectName: 'Cafe Giang', claimType: 'crowd.level' };

beforeEach(() => {
  [mockPropose, mockApprove, mockConfirm, mockCorrect].forEach((m) => m.mockReset());
  mockParams = { ...AUTHOR };
});

/** A caller the server says may approve (a reviewer) takes step 2 by hand. */
async function proposeThenApprove() {
  mockPropose.mockResolvedValue({ ok: true, claim: { id: 'claim-1' }, canApprove: true });
  const r = await render(<MomentScreen />);
  fireEvent.press(r.getByText('Send to Rumazi'));
  fireEvent.press(await r.findByText('Approve and publish'));
  return r;
}

describe('Moment — approval is a reviewer step', () => {
  it('a traveller proposes and is told it waits for a reviewer: no approve button, no approve call', async () => {
    mockPropose.mockResolvedValue({ ok: true, claim: { id: 'claim-1' }, canApprove: false });
    const r = await render(<MomentScreen />);
    expect(r.getByText('Rumazi checks it')).toBeTruthy();
    fireEvent.press(r.getByText('Send to Rumazi'));
    await r.findByTestId('intel-moment-in-review');
    expect(r.getByText('Waiting to be checked')).toBeTruthy();
    expect(r.queryByText('Approve and publish')).toBeNull();
    expect(mockApprove).not.toHaveBeenCalled();
  });

  it('an older server that sends no canApprove is read as a traveller', async () => {
    mockPropose.mockResolvedValue({ ok: true, claim: { id: 'claim-1' } });
    const r = await render(<MomentScreen />);
    fireEvent.press(r.getByText('Send to Rumazi'));
    await r.findByTestId('intel-moment-in-review');
    expect(r.queryByText('Approve and publish')).toBeNull();
  });

  it('a 403 on approve says the Moment is WAITING FOR REVIEW — no error, no retry button', async () => {
    mockApprove.mockResolvedValue({ ok: false, code: 'forbidden', error: 'Admin role required' });
    const r = await proposeThenApprove();
    await r.findByTestId('intel-moment-in-review');
    expect(r.getByText('Waiting to be checked')).toBeTruthy();
    expect(r.queryByText('Approve and publish')).toBeNull();
    expect(r.queryByText(/try again/i)).toBeNull();
    expect(r.queryByText(/Published/)).toBeNull();
  });

  it('an approval that succeeds (a reviewer) still says the Moment is live', async () => {
    mockApprove.mockResolvedValue({ ok: true });
    const r = await proposeThenApprove();
    await r.findByText(/Published/);
    expect(r.queryByTestId('intel-moment-in-review')).toBeNull();
  });

  it('a TRANSIENT approve failure still offers a retry', async () => {
    mockApprove.mockResolvedValue({ ok: false, code: 'db_error', error: 'x' });
    const r = await proposeThenApprove();
    await r.findByText(/Tap to try again/);
    expect(r.getByText('Approve and publish')).toBeTruthy();
  });
});

describe('Moment — refusals a retry cannot fix do not ask for one', () => {
  it('propose refused as shaped (aggregate-only movement) is not "try again"', async () => {
    mockPropose.mockResolvedValue({ ok: false, code: 'invalid_payload', error: 'movement claims are aggregate-only' });
    const r = await render(<MomentScreen />);
    fireEvent.press(r.getByText('Send to Rumazi'));
    await r.findByText(/can’t be sent as it is/);
    expect(r.queryByText(/try again/i)).toBeNull();
  });

  it('confirm refused for consent points to Settings', async () => {
    mockParams = { claimId: 'claim-9', subjectId: 'place-1', claimType: 'crowd.level' };
    mockConfirm.mockResolvedValue({ ok: false, code: 'invalid_payload', error: 'consent_required' });
    const r = await render(<MomentScreen />);
    fireEvent.press(r.getByTestId('intel-confirm-agree'));
    await r.findByText(/Turn on Intelligence Contributions/);
    expect(r.queryByText(/try again/i)).toBeNull();
  });

  it('a second, different answer is not thanked for: the first answer stays marked and is said to stand', async () => {
    mockParams = { claimId: 'claim-9', subjectId: 'place-1', claimType: 'crowd.level' };
    mockConfirm.mockResolvedValueOnce({ ok: true, deduped: false })
      .mockResolvedValueOnce({ ok: false, code: 'conflict', reason: 'other_answer_stands', stance: 'agree', error: 'You already answered this, and your first answer stands.' });
    const r = await render(<MomentScreen />);
    fireEvent.press(r.getByTestId('intel-confirm-agree'));
    await r.findByText(/Your answer is in/);
    fireEvent.press(r.getByTestId('intel-confirm-unsure'));
    await r.findByText('You already answered this, and your first answer stands.');
    expect(r.queryByText(/Your answer is in/)).toBeNull();
    expect(r.getByTestId('intel-confirm-agree').props.accessibilityState.selected).toBe(true);
    expect(r.getByTestId('intel-confirm-unsure').props.accessibilityState.selected).toBe(false);
  });

  it('an answer about a report that is over says so and asks for no retry', async () => {
    mockParams = { claimId: 'claim-9', subjectId: 'place-1', claimType: 'crowd.level' };
    mockConfirm.mockResolvedValue({ ok: false, code: 'conflict', reason: 'claim_over', error: 'This report is no longer current, so it takes no more answers.' });
    const r = await render(<MomentScreen />);
    fireEvent.press(r.getByTestId('intel-confirm-agree'));
    await r.findByText('This report is no longer current, so it takes no more answers.');
    expect(r.queryByText(/Your answer is in|try again/i)).toBeNull();
  });
});
