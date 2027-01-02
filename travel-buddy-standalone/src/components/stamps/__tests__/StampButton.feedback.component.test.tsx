/**
 * StampButton — what a press shows, and where (audit A0, 2027-01-02).
 *
 * Before: a press launched a 160 px stamp from the button to a fixed point of
 * the window (half its width, 42% of its height) and flipped the fill and the
 * count only at that "impact". So:
 *   - the stamp landed wherever that point happened to be: another card, a
 *     header, an unrelated control;
 *   - removing a stamp played the same travelling stamp, ink and heavy haptic
 *     as adding one;
 *   - while any item's stamp was in the air, every other stamp button in the
 *     app was disabled and silently dropped its tap;
 *   - a refused request still drew "stamped" at impact, after the refusal;
 *   - a measurement that came back late stepped the count a second time.
 *
 * Pinned here: the button answers in place, at once, once per accepted add,
 * and asks for no landing point anywhere else.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { render, act, fireEvent } from '@testing-library/react-native';

// NOTE: intentionally exhaustive — react-native-reanimated initialises native
// worklets on import which crash under jest-expo without special Babel config.
jest.mock('react-native-reanimated', () => {
  const RN = jest.requireActual('react-native');
  return { __esModule: true, default: { View: RN.View } };
});
// NOTE: intentionally exhaustive — the local press/count animation is reanimated-only.
jest.mock('../../../hooks/useStampAnimation', () => ({
  useStampAnimation: () => ({ buttonStyle: {}, countStyle: {}, playStamp: () => {}, playUnstamp: () => {} }),
}));

// The button's own Views answer measure() as a device would: at once, or (held)
// only when the test lets the answer through — a late measurement.
let mockHoldMeasure = false;
const mockHeldMeasures: Array<() => void> = [];
jest.mock('react-native', () => {
  const RN = jest.requireActual('react-native');
  const React = jest.requireActual('react');
  const MeasuredView = React.forwardRef((props: object, ref: unknown) => {
    React.useImperativeHandle(ref, () => ({
      measure: (cb: (...a: number[]) => void) => {
        // A 20×20 button whose top-left corner is at (300, 1100): low on a 750×1334 window.
        const answer = () => cb(0, 0, 20, 20, 300, 1100);
        if (mockHoldMeasure) mockHeldMeasures.push(answer); else answer();
      },
    }));
    return React.createElement(RN.View, props);
  });
  return new Proxy(RN, { get: (t: Record<string, unknown>, k: string) => (k === 'View' ? MeasuredView : t[k]) });
});

type Trigger = { launchX: number; launchY: number; contentX?: number; contentY?: number; onImpact: () => void; onComplete?: () => void };
const mockTriggers: Trigger[] = [];
let mockOtherItemAnimating = false;
// NOTE: intentionally exhaustive — the provider module pulls in reanimated and
// haptics. Every request for a screen-level stamp is recorded, with where it
// was told to land.
jest.mock('../../../context/StampAnimationContext', () => ({
  useStampAnimationContext: () => ({
    triggerStamp: (t: Trigger) => { mockTriggers.push(t); },
    isAnimating: mockOtherItemAnimating,
    cancelStamp: () => {},
  }),
}));

const mockImpact = jest.fn().mockResolvedValue(undefined);
// NOTE: intentionally exhaustive — there is no haptic engine under jest; the
// test counts the impacts asked for.
jest.mock('expo-haptics', () => ({
  impactAsync: (...a: unknown[]) => mockImpact(...a),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium', Heavy: 'heavy' },
}));

const mockStamp = jest.fn();
const mockUnstamp = jest.fn();
jest.mock('../../../services/stamps.ts', () => ({
  ...jest.requireActual('../../../services/stamps.ts'),
  stampEntity: (...a: unknown[]) => mockStamp(...a),
  unstampEntity: (...a: unknown[]) => mockUnstamp(...a),
}));

import { Alert } from 'react-native';
import { StampButton } from '../StampButton.tsx';

const selected = (r: Awaited<ReturnType<typeof render>>) => r.getByRole('button').props.accessibilityState?.selected;

beforeEach(() => {
  mockStamp.mockReset(); mockUnstamp.mockReset(); mockImpact.mockClear();
  mockTriggers.length = 0; mockHeldMeasures.length = 0;
  mockHoldMeasure = false; mockOtherItemAnimating = false;
});

describe('StampButton — where the stamp lands', () => {
  it('asks for no landing point outside its own item', async () => {
    mockStamp.mockResolvedValue({ ok: true, data: { isStamped: true, count: 4 } });
    const r = await render(<StampButton entityType="post" entityId="low-card" initialCount={3} initialIsStamped={false} />);
    await act(async () => { fireEvent.press(r.getByRole('button')); });
    // Before: one request, told to land at contentX 375, contentY 560.28 (the
    // middle of the window) for a button at (310, 1110).
    expect(mockTriggers.map((t) => ({ x: t.contentX, y: t.contentY }))).toEqual([]);
  });

  it('changes the fill and the count together, at the press', async () => {
    mockStamp.mockReturnValue(new Promise(() => {}));
    const r = await render(<StampButton entityType="post" entityId="p1" initialCount={3} initialIsStamped={false} />);
    await act(async () => { fireEvent.press(r.getByRole('button')); });
    expect(selected(r)).toBe(true);
    expect(r.getByText('4')).toBeTruthy();
    expect(r.getByRole('button').props.accessibilityLabel).toBe('Remove stamp');
  });
});

describe('StampButton — one intent, one outcome', () => {
  it('an accepted add gives one haptic at the button and one request', async () => {
    mockStamp.mockResolvedValue({ ok: true, data: { isStamped: true, count: 4 } });
    const r = await render(<StampButton entityType="post" entityId="p1" initialCount={3} initialIsStamped={false} />);
    await act(async () => { fireEvent.press(r.getByRole('button')); });
    expect(mockStamp).toHaveBeenCalledTimes(1);
    expect(mockImpact).toHaveBeenCalledTimes(1);
  });

  it('hands the one cue to the item when the item draws its own mark', async () => {
    mockStamp.mockResolvedValue({ ok: true, data: { isStamped: true, count: 4 } });
    const cue = jest.fn();
    const r = await render(<StampButton entityType="post" entityId="p1" initialCount={3} initialIsStamped={false} localBurst onLocalBurst={cue} />);
    await act(async () => { fireEvent.press(r.getByRole('button')); });
    expect(cue).toHaveBeenCalledTimes(1);
    // The mark's owner fires the haptic at contact; the button must not add a second one.
    expect(mockImpact).not.toHaveBeenCalled();
  });

  it('two presses before the first render still give one request and one cue', async () => {
    mockStamp.mockReturnValue(new Promise(() => {}));
    const cue = jest.fn();
    const r = await render(<StampButton entityType="post" entityId="p1" initialCount={3} initialIsStamped={false} localBurst onLocalBurst={cue} />);
    await act(async () => { const b = r.getByRole('button'); fireEvent.press(b); fireEvent.press(b); });
    expect(mockStamp).toHaveBeenCalledTimes(1);
    expect(cue).toHaveBeenCalledTimes(1);
    expect(r.getByText('4')).toBeTruthy();
  });

  it('removing a stamp is quiet: no stamp in the air, no haptic, no cue', async () => {
    mockUnstamp.mockResolvedValue({ ok: true, data: { isStamped: false, count: 2 } });
    const cue = jest.fn();
    const r = await render(<StampButton entityType="post" entityId="p1" initialCount={3} initialIsStamped onLocalBurst={cue} />);
    await act(async () => { fireEvent.press(r.getByRole('button')); });
    expect(mockUnstamp).toHaveBeenCalledTimes(1);
    expect(mockStamp).not.toHaveBeenCalled();
    expect(mockTriggers).toEqual([]);
    expect(mockImpact).not.toHaveBeenCalled();
    expect(cue).not.toHaveBeenCalled();
    expect(selected(r)).toBe(false);
    expect(r.getByText('2')).toBeTruthy();
  });
});

describe('StampButton — the state is not the animation\'s to keep', () => {
  it('a stamp in the air on another item does not swallow a tap here', async () => {
    mockOtherItemAnimating = true;
    mockStamp.mockResolvedValue({ ok: true, data: { isStamped: true, count: 4 } });
    const r = await render(<StampButton entityType="post" entityId="p2" initialCount={3} initialIsStamped={false} />);
    expect(r.getByRole('button').props.accessibilityState?.disabled).not.toBe(true);
    await act(async () => { fireEvent.press(r.getByRole('button')); });
    expect(mockStamp).toHaveBeenCalledTimes(1);
    expect(selected(r)).toBe(true);
  });

  it('a refused stamp goes back, says so, and is never drawn as stamped afterwards', async () => {
    const said = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockStamp.mockResolvedValue({ ok: false, message: 'API 503' });
    const r = await render(<StampButton entityType="post" entityId="p1" initialCount={3} initialIsStamped={false} />);
    await act(async () => { fireEvent.press(r.getByRole('button')); });
    // Before: the travelling stamp's impact came after the refusal and drew "stamped" and 4.
    await act(async () => { mockTriggers.forEach((t) => t.onImpact()); });
    expect(selected(r)).toBe(false);
    expect(r.getByText('3')).toBeTruthy();
    expect(r.queryByText('4')).toBeNull();
    expect(said.mock.calls.map(([title]) => title)).toEqual(['Could not stamp this']);
    said.mockRestore();
  });

  it('a measurement that comes back late cannot step the count a second time', async () => {
    mockHoldMeasure = true;
    mockStamp.mockResolvedValue({ ok: true, data: { isStamped: true, count: 4 } });
    const r = await render(<StampButton entityType="post" entityId="p1" initialCount={3} initialIsStamped={false} />);
    await act(async () => { fireEvent.press(r.getByRole('button')); });
    expect(r.getByText('4')).toBeTruthy();
    // The measurement arrives after the server has answered 4.
    await act(async () => { mockHeldMeasures.forEach((answer) => answer()); });
    await act(async () => { mockTriggers.forEach((t) => t.onImpact()); });
    expect(r.queryByText('5')).toBeNull();
    expect(r.getByText('4')).toBeTruthy();
  });

  it('a measurement that never comes back leaves a working, correct button', async () => {
    mockHoldMeasure = true;
    mockStamp.mockResolvedValue({ ok: true, data: { isStamped: true, count: 4 } });
    mockUnstamp.mockResolvedValue({ ok: true, data: { isStamped: false, count: 3 } });
    const r = await render(<StampButton entityType="post" entityId="p1" initialCount={3} initialIsStamped={false} />);
    await act(async () => { fireEvent.press(r.getByRole('button')); });
    expect(selected(r)).toBe(true);
    await act(async () => { fireEvent.press(r.getByRole('button')); });
    expect(mockUnstamp).toHaveBeenCalledTimes(1);
    expect(selected(r)).toBe(false);
    expect(r.getByText('3')).toBeTruthy();
  });
  // Review of the join, 2027-01-02: a button that is given another item must not wait for the request of the item before it.
  it('a request that is still open for one item does not hold the button for the next one', async () => {
    const asked: string[] = [];
    const held = (id: string) => ({ count: 3, isStamped: false, isLoading: false, toggle: () => { asked.push(id); return new Promise<{ isStamped: boolean; count: number | null }>(() => {}); } });
    const r = await render(<StampButton entityType="post" entityId="one" controlledStamp={held('one')} />);
    await act(async () => { fireEvent.press(r.getByRole('button')); fireEvent.press(r.getByRole('button')); });
    expect(asked).toEqual(['one']); // two presses on one item are still one request
    await r.rerender(<StampButton entityType="post" entityId="two" controlledStamp={held('two')} />);
    await act(async () => { fireEvent.press(r.getByRole('button')); });
    expect(asked).toEqual(['one', 'two']);
  });
});
