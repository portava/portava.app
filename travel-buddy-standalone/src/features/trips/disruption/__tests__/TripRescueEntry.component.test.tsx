/**
 * TripRescueEntry — §17.3's entry under §17.2's switch. census-trips TR318.
 *
 *   - renders only when the mode is not NORMAL
 *   - the problems are the server's vocabulary; a chosen one asks for a plan
 *   - the plan renders as given; that the crew sees the problem is the server's word, never the card's
 *   - the emergency numbers are one press away at every moment, and nothing on the card is a dead end
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { act, render, waitFor, fireEvent } from '@testing-library/react-native';

import { TripRescueEntry } from '../TripRescueEntry.tsx';
import type { RescueResult, RescueResponse } from '../tripRescue.ts';

const TRIP_ID = 'trip-rescue-test';
const ok = (declared: RescueResponse['declared']): RescueResult => ({
  state: 'ok',
  response: {
    tripId: TRIP_ID,
    plan: { problem: 'lost_crew', severity: 'major', declare: { kind: 'safety', severity: 'major', note: 'lost' },
      steps: [{ order: 1, action: 'Regroup', who: 'crew', detail: 'At the last meeting point.' }], escalation: [{ to: 'trip_crew', why: 'They know where you were.', when: 'now' }],
      compass: { may: [], mustNot: [] }, safeReturn: 'offer', explanation: [] },
    declared,
  },
});

describe('TripRescueEntry', () => {
  it('renders nothing under NORMAL, and the problems under a switch', async () => {
    const off = await render(<TripRescueEntry tripId={TRIP_ID} attentionMode="NORMAL" request={jest.fn()} />);
    expect(off.toJSON()).toBeNull();
    const { findByTestId, getByText } = await render(<TripRescueEntry tripId={TRIP_ID} attentionMode="SAFETY_EVENT" request={jest.fn()} />);
    await findByTestId('trip-rescue-entry');
    expect(getByText('Need help right now?')).toBeTruthy();
    expect(getByText('Lost the crew')).toBeTruthy();
    expect(getByText('Emergency')).toBeTruthy();
  });
  it('a chosen problem asks the server and renders its plan with "declared" in the server\'s words', async () => {
    const request = jest.fn(async () => ok({ ok: true, disruptionId: 'd1', duplicate: false, reason: null, skipped: null }));
    const { findByTestId, getByText } = await render(<TripRescueEntry tripId={TRIP_ID} attentionMode="AT_RISK_MODE" request={request} />);
    fireEvent.press(await findByTestId('trip-rescue-problem-lost_crew'));
    await findByTestId('trip-rescue-plan');
    expect(request).toHaveBeenCalledWith(TRIP_ID, 'lost_crew');
    expect(getByText('Lost the crew')).toBeTruthy();
    expect(getByText('1. Regroup')).toBeTruthy(); expect(getByText('At the last meeting point.')).toBeTruthy();
    expect(getByText('Contact your crew. They know where you were.')).toBeTruthy();
    expect(getByText('This is noted on the trip, where your crew can see it.')).toBeTruthy();
  });
  it('with the kernel off the plan still renders and the card says that the crew does not see it; a failed request tells the traveller to call local emergency services', async () => {
    const request = jest.fn(async () => ok({ ok: false, disruptionId: null, duplicate: false, reason: null, skipped: 'trip_kernel_enabled is false' }));
    const { findByTestId, getByText } = await render(<TripRescueEntry tripId={TRIP_ID} attentionMode="SAFETY_EVENT" request={request} />);
    fireEvent.press(await findByTestId('trip-rescue-problem-emergency'));
    await findByTestId('trip-rescue-declared');
    expect(getByText('This could not be noted on the trip. Tell your crew yourself.')).toBeTruthy();
    const failing = jest.fn(async () => ({ state: 'unavailable' as const, detail: 'network down' }));
    const r2 = await render(<TripRescueEntry tripId={TRIP_ID} attentionMode="SAFETY_EVENT" request={failing} />);
    fireEvent.press(await r2.findByTestId('trip-rescue-problem-stranded'));
    await r2.findByTestId('trip-rescue-unavailable');
    expect(r2.getByText(/^We could not load the advice\. If you are not safe, call the local emergency number\.$/)).toBeTruthy();
    await waitFor(() => expect(failing).toHaveBeenCalled());
  });
  it('the emergency numbers are there before, during and after the question, and without an answer', async () => {
    let answer: (r: RescueResult) => void = () => {};
    const request = jest.fn(() => new Promise<RescueResult>((resolve) => { answer = resolve; }));
    const { getByTestId, findByTestId, findByText } = await render(<TripRescueEntry tripId={TRIP_ID} attentionMode="SAFETY_EVENT" request={request} />);
    expect(getByTestId('trip-rescue-numbers')).toBeTruthy();
    await fireEvent.press(getByTestId('trip-rescue-problem-emergency'));
    expect(getByTestId('trip-rescue-numbers')).toBeTruthy();
    await act(async () => { answer({ state: 'unavailable', detail: 'network down' }); });
    await findByTestId('trip-rescue-unavailable');
    await fireEvent.press(getByTestId('trip-rescue-numbers'));
    await findByText('Emergency Help');
  });
  it('asks again after a failure, and goes back to the list of problems', async () => {
    const request = jest.fn(async (): Promise<RescueResult> => ({ state: 'unavailable', detail: 'network down' }));
    const { getByTestId, findByTestId, queryByTestId } = await render(<TripRescueEntry tripId={TRIP_ID} attentionMode="SAFETY_EVENT" request={request} />);
    await fireEvent.press(getByTestId('trip-rescue-problem-stranded'));
    await fireEvent.press(await findByTestId('trip-rescue-retry'));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    expect(request).toHaveBeenLastCalledWith(TRIP_ID, 'stranded');
    await fireEvent.press(await findByTestId('trip-rescue-back'));
    expect(getByTestId('trip-rescue-problem-emergency')).toBeTruthy(); expect(queryByTestId('trip-rescue-unavailable')).toBeNull();
  });
  it('writes to the crew, and offers Safe Return only where the plan has it and none is running', async () => {
    const chat = jest.fn(), start = jest.fn(), request = jest.fn(async () => ok({ ok: true, disruptionId: 'd1', duplicate: false, reason: null, skipped: null }));
    const { getByTestId, findByTestId, queryByTestId, rerender } = await render(<TripRescueEntry tripId={TRIP_ID} attentionMode="SAFETY_EVENT" request={request} onOpenChat={chat} onStartSafeReturn={start} />);
    await fireEvent.press(getByTestId('trip-rescue-chat')); expect(chat).toHaveBeenCalledTimes(1);
    expect(queryByTestId('trip-rescue-safe-return')).toBeNull();
    await fireEvent.press(getByTestId('trip-rescue-problem-lost_crew'));
    await fireEvent.press(await findByTestId('trip-rescue-safe-return')); expect(start).toHaveBeenCalledTimes(1);
    await rerender(<TripRescueEntry tripId={TRIP_ID} attentionMode="SAFETY_EVENT" request={request} onOpenChat={chat} />);
    expect(queryByTestId('trip-rescue-safe-return')).toBeNull();
  });
});
