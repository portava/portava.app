/**
 * Two Compass controls reach a 44-point target without moving anything.
 *
 * Reviewed checker at e4c0705cf, still minor after the first repair:
 *  - CompassWhySheet Close (X): a 20-point icon with hitSlop 8 = 36 x 36.
 *  - CompassRemembers Save changes: 28 x 28 with slop 8/8/4/4 = 36 x 44.
 *
 * Checks, on the mounted components:
 *  - Close: the round button is 44 on both sides by itself, without padding or
 *    a margin that would move the header, and it still closes once;
 *  - Save changes: icon + padding + slop reaches 44 on both sides, its sideways
 *    slop stays inside half the 8-point gap to the text box and to Cancel (no
 *    tap lands on a neighbour), and it still saves once.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { CompassWhySheet } from '../CompassWhySheet.tsx';
import { CompassRemembers } from '../CompassRemembers.tsx';
import { fetchOwnedApi } from '../../../services/ownedApiRequest.ts';
import type { CompassMemory } from '../../../services/compass.ts';

// NOTE: The explanation read is local and controlled; nothing leaves the test.
jest.mock('../../../services/ownedApiRequest.ts', () => ({ fetchOwnedApi: jest.fn() }));

type Host = ReturnType<typeof screen.getByRole>;
type Box = { w: number; h: number };

function slop(el: Host) {
  const s = el.props.hitSlop as number | { top?: number; bottom?: number; left?: number; right?: number } | undefined;
  if (typeof s === 'number') return { top: s, bottom: s, left: s, right: s };
  return { top: s?.top ?? 0, bottom: s?.bottom ?? 0, left: s?.left ?? 0, right: s?.right ?? 0 };
}
function padding(el: Host) {
  const st = StyleSheet.flatten(el.props.style) ?? {};
  const p = (side: string, axis: string) => Number(st[`padding${side}`] ?? st[`padding${axis}`] ?? st.padding ?? 0);
  return { top: p('Top', 'Vertical'), bottom: p('Bottom', 'Vertical'), left: p('Left', 'Horizontal'), right: p('Right', 'Horizontal') };
}
function margin(el: Host) {
  const st = StyleSheet.flatten(el.props.style) ?? {};
  const m = (side: string, axis: string) => Number(st[`margin${side}`] ?? st[`margin${axis}`] ?? st.margin ?? 0);
  return { top: m('Top', 'Vertical'), bottom: m('Bottom', 'Vertical'), left: m('Left', 'Horizontal'), right: m('Right', 'Horizontal') };
}
function target(el: Host, icon: Box) {
  const p = padding(el), s = slop(el), box = StyleSheet.flatten(el.props.style) ?? {};
  // A control of a fixed size holds its icon: only the slop comes on top.
  if (typeof box.width === 'number' && typeof box.height === 'number') return { w: box.width + s.left + s.right, h: box.height + s.top + s.bottom };
  return { w: icon.w + p.left + p.right + s.left + s.right, h: icon.h + p.top + p.bottom + s.top + s.bottom };
}

describe('CompassWhySheet Close', () => {
  beforeEach(() => {
    jest.mocked(fetchOwnedApi).mockReset().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) } as never);
  });

  it('is at least 44 x 44, does not move, and closes once', async () => {
    const onClose = jest.fn();
    await render(<CompassWhySheet visible recommendationId={null} onClose={onClose} />);
    await act(async () => {});
    const close = screen.getByRole('button', { name: 'Close' });
    const size = target(close, { w: 20, h: 20 });
    expect(size.w).toBeGreaterThanOrEqual(44);
    expect(size.h).toBeGreaterThanOrEqual(44);
    const p = padding(close), m = margin(close);
    expect([p, m]).toEqual([{ top: 0, bottom: 0, left: 0, right: 0 }, { top: 0, bottom: 0, left: 0, right: 0 }]);
    expect(StyleSheet.flatten(close.props.style)).toMatchObject({ width: 44, height: 44 });
    await fireEvent.press(close);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('CompassRemembers Save changes', () => {
  const MEMORY: CompassMemory = { id: 'synthetic-memory-1', userId: 'synthetic-viewer', scope: 'long_term', circleOwnerId: null,
    tripId: null, conversationId: null, category: 'general', content: 'Likes quiet cafes', source: 'taught', confidence: 1,
    createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' };

  it('is at least 44 x 44, keeps its slop off its neighbours, and saves once', async () => {
    const onEdit = jest.fn();
    await render(<CompassRemembers memories={[MEMORY]} onTeach={jest.fn()} onEdit={onEdit} onForget={jest.fn()} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Edit memory 1 of 1' }));
    const save = screen.getByRole('button', { name: 'Save changes' });
    const cancel = screen.getByRole('button', { name: 'Cancel editing' });
    const size = target(save, { w: 16, h: 16 });
    expect(size.w).toBeGreaterThanOrEqual(44);
    expect(size.h).toBeGreaterThanOrEqual(44);

    // The row's gap is shared: each side's slop may take at most half of it.
    const row = save.parent!;
    let rowNode: typeof row | null = row;
    while (rowNode && StyleSheet.flatten(rowNode.props.style)?.flexDirection !== 'row') rowNode = rowNode.parent;
    const gap = Number(StyleSheet.flatten(rowNode!.props.style)?.gap ?? 0);
    expect(gap).toBe(8);
    expect(slop(save).left).toBeLessThanOrEqual(gap / 2);
    expect(slop(save).right + slop(cancel).left).toBeLessThanOrEqual(gap);

    await fireEvent.changeText(screen.getByLabelText('Memory text'), 'Likes quiet cafes at dawn');
    await fireEvent.press(save);
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenCalledWith('synthetic-memory-1', 'Likes quiet cafes at dawn');
  });
});
