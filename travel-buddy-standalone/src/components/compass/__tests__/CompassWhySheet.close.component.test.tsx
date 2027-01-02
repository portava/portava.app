/**
 * CompassWhySheet — closing by name, by system back, by the escape gesture and
 * by the tap-away layer, and late or refused explanations.
 *
 * Accessibility inventory (reviewed checker at e4c0705cf): A11Y-12, line 53. The
 * header X had no name. The tap-away layer around the sheet (FP-2, reviewed as
 * harmless) also made the sheet one stop; it now keeps its touch only.
 *
 * Checks:
 *  - Close and "Got it" are separate named stops;
 *  - each way of closing calls onClose exactly once and nothing else;
 *  - an explanation that arrives after the sheet closed is never shown later;
 *  - a refused explanation shows the general text and the sheet still closes.
 */
import React from 'react';
import { act, render, screen, fireEvent } from '@testing-library/react-native';
import { moveAccessibilityFocusTo } from '../../../platform/input-assistance/components/a11yFocus.ts';
import { expectSeparateAction } from '../../../__fixtures__/accessibilityGroup.ts';
import { CompassWhySheet } from '../CompassWhySheet.tsx';
import { fetchCompassWhy } from '../../../services/compass.ts';

jest.mock('../../../services/compass.ts', () => ({
  ...jest.requireActual('../../../services/compass.ts'),
  fetchCompassWhy: jest.fn(),
}));
// NOTE: replace only the native focus bridge.
jest.mock('../../../platform/input-assistance/components/a11yFocus.ts', () => ({
  ...jest.requireActual('../../../platform/input-assistance/components/a11yFocus.ts'),
  moveAccessibilityFocusTo: jest.fn(() => true),
}));
const why = jest.mocked(fetchCompassWhy);
const TOKEN = 'synthetic-recommendation-token-0003';

/** The host that carries one of the Modal or tap-away handlers. */
function hostWith(prop: string) {
  const stack: unknown[] = [screen.root];
  while (stack.length) {
    const node = stack.pop() as { props?: Record<string, unknown>; children?: unknown[] } | string | null;
    if (!node || typeof node === 'string') continue;
    if (typeof node.props?.[prop] === 'function') return node as Parameters<typeof fireEvent>[0];
    stack.push(...(node.children ?? []));
  }
  throw new Error(`No host with ${prop}`);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

beforeEach(() => jest.clearAllMocks());

describe('CompassWhySheet — closing', () => {
  it('Close and Got it are separate named stops; every way of closing calls onClose once', async () => {
    why.mockResolvedValue({ ok: true, explanation: 'Synthetic: matches your saved places', factors: [] } as never);
    const onClose = jest.fn();
    await render(<CompassWhySheet visible recommendationId={TOKEN} onClose={onClose} />);
    await screen.findByText('Synthetic: matches your saved places');
    const close = screen.getByRole('button', { name: 'Close' });
    const gotIt = screen.getByRole('button', { name: 'Got it' });
    expectSeparateAction(close);
    expectSeparateAction(gotIt);

    await fireEvent.press(close);
    expect(onClose).toHaveBeenCalledTimes(1);
    await fireEvent.press(gotIt);
    expect(onClose).toHaveBeenCalledTimes(2);
    await fireEvent(hostWith('onRequestClose'), 'requestClose');          // Android back
    expect(onClose).toHaveBeenCalledTimes(3);
    await fireEvent(hostWith('onAccessibilityEscape'), 'accessibilityEscape'); // VoiceOver escape
    expect(onClose).toHaveBeenCalledTimes(4);
    await fireEvent.press(hostWith('onAccessibilityEscape'));                // tap-away layer
    expect(onClose).toHaveBeenCalledTimes(5);
    expect(why).toHaveBeenCalledTimes(1);
    expect(why.mock.calls[0]![0]).toBe(TOKEN);
  });

  it('an explanation that arrives after the sheet closed is never shown later', async () => {
    const late = deferred<unknown>();
    why.mockReturnValueOnce(late.promise as never)
      .mockResolvedValueOnce({ ok: true, explanation: 'Synthetic: fresh explanation', factors: [] } as never);
    const onClose = jest.fn();
    const view = await render(<CompassWhySheet visible recommendationId={TOKEN} onClose={onClose} />);
    await view.rerender(<CompassWhySheet visible={false} recommendationId={TOKEN} onClose={onClose} />);
    await act(async () => { late.resolve({ ok: true, explanation: 'Synthetic: stale explanation', factors: [] }); });
    await view.rerender(<CompassWhySheet visible recommendationId={TOKEN} onClose={onClose} />);
    expect(await screen.findByText('Synthetic: fresh explanation')).toBeTruthy();
    expect(screen.queryByText('Synthetic: stale explanation')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('a refused explanation shows the general text and the sheet still closes by name', async () => {
    why.mockResolvedValue({ ok: false } as never);
    const onClose = jest.fn();
    await render(<CompassWhySheet visible recommendationId={TOKEN} onClose={onClose} />);
    expect(await screen.findByText('Based on your travel preferences and recent activity.')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('returns focus to its opener once, and only when the traveler closed it', async () => {
    why.mockResolvedValue({ ok: true, explanation: 'Synthetic: matches your saved places', factors: [] } as never);
    const focus = jest.mocked(moveAccessibilityFocusTo);
    const opener = { current: {} as never };
    const sheet = (visible: boolean) => <CompassWhySheet visible={visible} recommendationId={TOKEN} onClose={() => {}} returnFocusRef={opener} />;
    const view = await render(sheet(true));
    const dismissed = () => (hostWith('onRequestClose') as unknown as { props: { onDismiss?: () => void } }).props.onDismiss;
    let report = dismissed();
    await fireEvent.press(screen.getByRole('button', { name: 'Got it' }));
    await view.rerender(sheet(false));
    await act(async () => { report?.(); report?.(); });
    expect(focus).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledWith(opener.current);

    // Leaving the screen closes the sheet too, and the next screen owns focus.
    focus.mockClear();
    await view.rerender(sheet(true));
    report = dismissed();
    await view.rerender(sheet(false));
    await act(async () => { report?.(); });
    expect(focus).not.toHaveBeenCalled();
  });
});
