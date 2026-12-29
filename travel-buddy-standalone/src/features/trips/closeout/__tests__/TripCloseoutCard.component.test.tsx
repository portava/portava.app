/**
 * TripCloseoutCard — §20.3's question set asked by a screen at last. census-trips TR390, TR385.
 *
 *   - the questions render in the spec's words with the two answers
 *   - an answer posts through the recorder and shows "recorded" only on the server's 201
 *   - a refusal by name (TRIP_KERNEL_UNAVAILABLE) shows "Not recorded", in words — never a tick, never the code
 *   - unavailable says so; off renders nothing
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { render, waitFor, fireEvent } from '@testing-library/react-native';

import { TripCloseoutCard } from '../TripCloseoutCard.tsx';
import type { CloseoutRead, TripCloseout, AnswerResult } from '../tripCloseout.ts';

const TRIP_ID = 'trip-closeout-test';
function closeout(over: Partial<TripCloseout> = {}): TripCloseout {
  return {
    tripId: TRIP_ID, tripStatus: 'completed', performedAt: '2026-09-15T10:00:00Z',
    steps: [{ step: 'reconcile_uncertain_plan_outcomes', status: 'actionable', ids: ['p1'], detail: '1 plan(s)' }, { step: 'project_passport_memory_candidates', status: 'deferred', detail: 'kernel off' }],
    questions: [{ planId: 'p1', question: 'Did you make it to Hoi An?', answers: ['completed', 'skipped'] }],
    unread: [],
    ...over,
  };
}
const loader = (read: CloseoutRead) => jest.fn(async () => read);
const recorder = (result: AnswerResult) => jest.fn(async () => result);

describe('TripCloseoutCard', () => {
  it('asks the question in the spec\'s words with its two answers and summarises the steps', async () => {
    const { findByTestId, getByText } = await render(<TripCloseoutCard tripId={TRIP_ID} load={loader({ state: 'ok', closeout: closeout() })} record={recorder({ state: 'recorded', planId: 'p1', answer: 'completed', duplicate: false })} />);
    await findByTestId('trip-closeout-card');
    expect(getByText('One thing to confirm')).toBeTruthy();
    expect(getByText('Your answers are kept with this trip.')).toBeTruthy();
    expect(getByText('Did you make it to Hoi An?')).toBeTruthy();
    expect(getByText('Yes, made it')).toBeTruthy();
    expect(getByText('No, skipped it')).toBeTruthy();
  });
  it('an answer is recorded through the recorder and shown as recorded only on the server\'s word', async () => {
    const record = recorder({ state: 'recorded', planId: 'p1', answer: 'skipped', duplicate: false });
    const { findByTestId, getByText } = await render(<TripCloseoutCard tripId={TRIP_ID} load={loader({ state: 'ok', closeout: closeout() })} record={record} />);
    fireEvent.press(await findByTestId('trip-closeout-answer-p1-skipped'));
    await findByTestId('trip-closeout-recorded-p1');
    expect(record).toHaveBeenCalledWith(TRIP_ID, 'p1', 'skipped', { idempotencyKey: expect.stringMatching(/^closeout:/) });
    expect(getByText('No, skipped it — recorded')).toBeTruthy();
  });
  it('a refusal by name is "Not recorded" in the traveller\'s words — never a tick, never the code', async () => {
    const record = recorder({ state: 'refused', reason: 'TRIP_KERNEL_UNAVAILABLE', detail: 'trip_kernel_enabled is off: an outcome is recorded only through the kernel' });
    const { findByTestId, getByText, queryByTestId } = await render(<TripCloseoutCard tripId={TRIP_ID} load={loader({ state: 'ok', closeout: closeout() })} record={record} />);
    fireEvent.press(await findByTestId('trip-closeout-answer-p1-completed'));
    await findByTestId('trip-closeout-not-recorded-p1');
    expect(getByText("Not recorded — answers can't be saved yet.")).toBeTruthy();
    expect(queryByTestId('trip-closeout-recorded-p1')).toBeNull();
  });
  it('an answer that got no reply may be recorded: the card says that it does not know, and asks again', async () => {
    const record = jest.fn(async (): Promise<AnswerResult> => ({ state: 'recorded', planId: 'p1', answer: 'completed', duplicate: true }))
      .mockResolvedValueOnce({ state: 'unavailable', detail: 'fetch failed' });
    const { findByTestId, getByText, queryByText, queryByTestId } = await render(<TripCloseoutCard tripId={TRIP_ID} load={loader({ state: 'ok', closeout: closeout() })} record={record} />);
    await fireEvent.press(await findByTestId('trip-closeout-answer-p1-completed'));
    await findByTestId('trip-closeout-unconfirmed-p1');
    expect(queryByText(/Not recorded/)).toBeNull();
    expect(queryByTestId('trip-closeout-recorded-p1')).toBeNull();
    await fireEvent.press(await findByTestId('trip-closeout-answer-p1-completed'));
    await findByTestId('trip-closeout-recorded-p1');
    expect(getByText('Yes, made it — recorded (already was)')).toBeTruthy();
    const [first, again] = record.mock.calls.map((call) => (call as unknown[])[3]);
    expect(again).toEqual(first); // the same tap, so that the server finds the first one
  });
  it('another answer after a lost reply is a new one', async () => {
    const record = recorder({ state: 'unavailable', detail: 'fetch failed' });
    const { findByTestId } = await render(<TripCloseoutCard tripId={TRIP_ID} load={loader({ state: 'ok', closeout: closeout() })} record={record} />);
    for (const word of ['completed', 'skipped', 'completed']) { await fireEvent.press(await findByTestId(`trip-closeout-answer-p1-${word}`)); await findByTestId('trip-closeout-unconfirmed-p1'); }
    expect(new Set(record.mock.calls.map((call) => ((call as unknown[])[3] as { idempotencyKey: string }).idempotencyKey)).size).toBe(3);
  });
  it('a newer answer from another device is shown as the one that stands, and can be changed with a new tap', async () => {
    const record = jest.fn(async (): Promise<AnswerResult> => ({ state: 'recorded', planId: 'p1', answer: 'completed', duplicate: false }))
      .mockResolvedValueOnce({ state: 'unavailable', detail: 'fetch failed' })
      .mockResolvedValueOnce({ state: 'recorded', planId: 'p1', answer: 'skipped', duplicate: true });
    const { findByTestId, getByText, queryByTestId } = await render(<TripCloseoutCard tripId={TRIP_ID} load={loader({ state: 'ok', closeout: closeout() })} record={record} />);
    const yes = async () => fireEvent.press(await findByTestId('trip-closeout-answer-p1-completed'));
    await yes();
    await findByTestId('trip-closeout-unconfirmed-p1');
    await yes();
    await findByTestId('trip-closeout-newer-p1');
    expect(getByText('You have since answered “No, skipped it”, so we kept that. You can still change it.')).toBeTruthy();
    expect(queryByTestId('trip-closeout-recorded-p1')).toBeNull();
    await yes();
    await findByTestId('trip-closeout-recorded-p1');
    const [first, again, changed] = record.mock.calls.map((call) => ((call as unknown[])[3] as { idempotencyKey: string }).idempotencyKey);
    expect(again).toBe(first);
    expect(changed).not.toBe(first); // the kept key would bring the older answer back
  });
  it('an answer that was never sent is "Not recorded", and can be given again', async () => {
    const record = recorder({ state: 'unavailable', detail: 'not signed in', sent: false });
    const { findByTestId, getByText, getByTestId } = await render(<TripCloseoutCard tripId={TRIP_ID} load={loader({ state: 'ok', closeout: closeout() })} record={record} />);
    await fireEvent.press(await findByTestId('trip-closeout-answer-p1-completed'));
    await findByTestId('trip-closeout-not-recorded-p1');
    expect(getByText("Not recorded — your answer couldn't be saved right now.")).toBeTruthy();
    expect(getByTestId('trip-closeout-answer-p1-completed')).toBeTruthy();
  });
  it('unavailable says nothing was asked; off renders nothing', async () => {
    const { findByTestId, getByText } = await render(<TripCloseoutCard tripId={TRIP_ID} load={loader({ state: 'unavailable', detail: 'not crew' })} />);
    await findByTestId('trip-closeout-unavailable');
    expect(getByText(/^Nothing was asked and nothing is answered\.$/)).toBeTruthy();
    const off = await render(<TripCloseoutCard tripId={TRIP_ID} load={loader({ state: 'off' })} />);
    await waitFor(() => expect(off.queryByTestId('trip-closeout-loading')).toBeNull());
    expect(off.toJSON()).toBeNull();
  });
});

// NOTE: intentionally exhaustive — the card is asked only while `trip_kernel_enabled` is on (it is off in
// production); these cases are about a deployment with the kernel, so it is on here. The gate itself:
// TripCloseoutCard.kernelGate.component.test.tsx.
jest.mock('../../../../context/FeatureFlagsContext', () => ({
  useFeatureFlags: () => ({ isEnabled: (k: string) => k === 'trip_kernel_enabled', loading: false }),
}));
