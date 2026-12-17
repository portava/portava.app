/**
 * CompassRemembers — who a new memory is for, which memories are listed, and
 * the memory card actions, as a screen reader meets them.
 *
 * Accessibility inventory (reviewed checker at e4c0705cf):
 *  - A11Y-10, line 163: a circle "Remember for" chip showed its choice by colour only;
 *  - A11Y-10, line 188: a list filter chip showed its choice by colour only;
 *  - A11Y-12, line 238: Cancel editing (X) had no name;
 *  - A11Y-13, lines 235, 249, 252: Save (check), Edit (pencil) and Forget (bin) had no name.
 *
 * Mounts the real component with a personal target and two synthetic circles.
 * Every callback is a spy: nothing reaches a service, and no real memory is used.
 *
 * Checks:
 *  - "Remember for" is one radio choice among Just me and each circle, each a
 *    separate stop, and the chosen one is announced as selected;
 *  - the list filters are tabs that only filter: choosing a filter never chooses
 *    who a new memory is for, and choosing who it is for never filters the list;
 *  - a circle that is no longer offered is never taught to: what is sent is
 *    what the chips show;
 *  - Edit, Save, Cancel and Forget are named, separate, and act only on the
 *    memory they belong to; Forget hands the id to the screen, which confirms;
 *  - switching the list filter while editing never applies the draft to another memory;
 *  - no label carries memory text, an internal id or a confidence value.
 */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react-native';
import { expectSeparateAction } from '../../../__fixtures__/accessibilityGroup.ts';
import { CompassRemembers, type CompassRemembersProps } from '../CompassRemembers.tsx';
import type { CompassMemory, CompassMemoryScope } from '../../../services/compass.ts';

const CIRCLES = [
  { ownerId: 'synthetic-owner-lisbon', name: 'Lisbon Crew' },
  { ownerId: 'synthetic-owner-hanoi', name: 'Hanoi Walkers' },
];

function memory(id: string, content: string, scope: CompassMemoryScope, extra: Partial<CompassMemory> = {}): CompassMemory {
  return {
    id, userId: 'synthetic-user', scope, circleOwnerId: null, tripId: null, conversationId: null,
    category: 'general', content, source: 'taught', confidence: 0.73,
    createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', ...extra,
  };
}

const LONG = memory('synthetic-mem-long', 'Synthetic: prefers quiet cafes', 'long_term', { category: 'food' });
const TRIP = memory('synthetic-mem-trip', 'Synthetic: early flights this trip', 'trip');
const CIRCLE = memory('synthetic-mem-circle', 'Synthetic: the crew likes night markets', 'circle', { circleOwnerId: 'synthetic-owner-lisbon' });

type Spies = { onScopeChange: jest.Mock; onTeach: jest.Mock; onEdit: jest.Mock; onForget: jest.Mock };

function element(spies: Spies, over: Partial<CompassRemembersProps> = {}) {
  return (
    <CompassRemembers
      memories={[LONG, TRIP, CIRCLE]}
      circles={CIRCLES}
      scope={null}
      {...spies}
      {...over}
    />
  );
}

function spies(): Spies {
  return { onScopeChange: jest.fn(), onTeach: jest.fn(), onEdit: jest.fn(), onForget: jest.fn() };
}

const radio = (name: string) => screen.getByRole('radio', { name });
const tab = (name: string) => screen.getByRole('tab', { name });
const button = (name: string) => screen.getByRole('button', { name });
const selected = (el: ReturnType<typeof screen.getByRole>) => el.props.accessibilityState?.selected;

async function teach(statement: string) {
  await fireEvent.changeText(screen.getByTestId('teach-input'), statement);
  await fireEvent.press(button('Remember'));
}

describe('CompassRemembers — who a memory is for', () => {
  it('offers Just me and each circle as separate radio choices and announces the chosen one', async () => {
    const s = spies();
    await render(element(s));
    const row = screen.getByTestId('teach-target-row');
    expect(row.props.accessibilityRole).toBe('radiogroup');

    const me = radio('Remember for just me');
    const lisbon = radio('Remember for Lisbon Crew');
    const hanoi = radio('Remember for Hanoi Walkers');
    for (const choice of [me, lisbon, hanoi]) expectSeparateAction(choice);
    expect([selected(me), selected(lisbon), selected(hanoi)]).toEqual([true, false, false]);

    await fireEvent.press(radio('Remember for Hanoi Walkers'));
    expect([
      selected(radio('Remember for just me')),
      selected(radio('Remember for Lisbon Crew')),
      selected(radio('Remember for Hanoi Walkers')),
    ]).toEqual([false, false, true]);
    // Choosing who a memory is for is not a list filter.
    expect(s.onScopeChange).not.toHaveBeenCalled();
    expect(selected(tab('Show all memories'))).toBe(true);

    await teach('Synthetic statement for Hanoi');
    expect(s.onTeach).toHaveBeenCalledTimes(1);
    expect(s.onTeach).toHaveBeenCalledWith('Synthetic statement for Hanoi', 'synthetic-owner-hanoi');

    await fireEvent.press(radio('Remember for just me'));
    await teach('Synthetic statement for me');
    expect(s.onTeach).toHaveBeenLastCalledWith('Synthetic statement for me');
    expect(s.onTeach.mock.calls[1]).toHaveLength(1);
    expect(s.onEdit).not.toHaveBeenCalled();
    expect(s.onForget).not.toHaveBeenCalled();
  });

  it('list filters are tabs that only filter, and never choose who a memory is for', async () => {
    const s = spies();
    const view = await render(element(s));
    expect(screen.getByTestId('scope-filter-row').props.accessibilityRole).toBe('tablist');
    const names = ['Show all memories', 'Show long-term memories', "Show this trip's memories", 'Show memories from circles'];
    for (const name of names) expectSeparateAction(tab(name));
    expect(names.map((name) => selected(tab(name)))).toEqual([true, false, false, false]);

    // Filtering to circle memories asks the screen to filter, once, and nothing else.
    await fireEvent.press(tab('Show memories from circles'));
    expect(s.onScopeChange).toHaveBeenCalledTimes(1);
    expect(s.onScopeChange).toHaveBeenCalledWith('circle');
    await view.rerender(element(s, { scope: 'circle', memories: [CIRCLE] }));
    expect(names.map((name) => selected(tab(name)))).toEqual([false, false, false, true]);
    // The "Circles" filter did not pick a circle as the target.
    expect(selected(radio('Remember for just me'))).toBe(true);
    await teach('Synthetic personal statement');
    expect(s.onTeach).toHaveBeenCalledWith('Synthetic personal statement');
    expect(s.onTeach.mock.calls[0]).toHaveLength(1);

    // A chosen circle survives a filter change: the filter does not move the target.
    await fireEvent.press(radio('Remember for Lisbon Crew'));
    await fireEvent.press(tab('Show long-term memories'));
    expect(s.onScopeChange).toHaveBeenLastCalledWith('long_term');
    await view.rerender(element(s, { scope: 'long_term', memories: [LONG] }));
    expect(selected(radio('Remember for Lisbon Crew'))).toBe(true);
    await teach('Synthetic crew statement');
    expect(s.onTeach).toHaveBeenLastCalledWith('Synthetic crew statement', 'synthetic-owner-lisbon');
    expect(s.onEdit).not.toHaveBeenCalled();
    expect(s.onForget).not.toHaveBeenCalled();
  });

  it('a removed circle must be selected again if it returns later', async () => {
    const s = spies();
    const view = await render(element(s));
    await fireEvent.press(radio('Remember for Hanoi Walkers'));
    await view.rerender(element(s, { circles: [CIRCLES[0]!] }));
    expect(selected(radio('Remember for just me'))).toBe(true);
    await view.rerender(element(s));
    expect(selected(radio('Remember for just me'))).toBe(true);
    await teach('Synthetic personal statement');
    expect(s.onTeach).toHaveBeenCalledWith('Synthetic personal statement');
  });

  it('never teaches to a circle that is no longer offered: what is sent is what the chips show', async () => {
    const s = spies();
    const view = await render(element(s));
    await fireEvent.press(radio('Remember for Hanoi Walkers'));

    // The circle list reloads without Hanoi Walkers.
    await view.rerender(element(s, { circles: [CIRCLES[0]!] }));
    expect(screen.queryByRole('radio', { name: 'Remember for Hanoi Walkers' })).toBeNull();
    expect(selected(radio('Remember for just me'))).toBe(true);
    await teach('Synthetic statement after Hanoi left');
    expect(s.onTeach).toHaveBeenLastCalledWith('Synthetic statement after Hanoi left');
    expect(s.onTeach.mock.calls[0]).toHaveLength(1);

    // The circle list comes back empty: no target row, so the memory is personal.
    await fireEvent.press(radio('Remember for Lisbon Crew'));
    await view.rerender(element(s, { circles: [] }));
    expect(screen.queryByTestId('teach-target-row')).toBeNull();
    await teach('Synthetic statement with no circles shown');
    expect(s.onTeach).toHaveBeenLastCalledWith('Synthetic statement with no circles shown');
    expect(s.onTeach.mock.calls[1]).toHaveLength(1);
  });

  it('Remember keeps its name while busy and a pending teach ignores the press', async () => {
    const s = spies();
    const view = await render(element(s, { teaching: true }));
    const remember = button('Remember');
    expectSeparateAction(remember);
    expect(remember.props.accessibilityState).toMatchObject({ busy: true, disabled: true });
    await fireEvent.changeText(screen.getByTestId('teach-input'), 'Synthetic statement while busy');
    await fireEvent.press(remember);
    expect(s.onTeach).not.toHaveBeenCalled();

    await view.rerender(element(s, { teaching: false }));
    expect(button('Remember').props.accessibilityState).toMatchObject({ busy: false, disabled: true });
    await fireEvent.changeText(screen.getByTestId('teach-input'), 'Synthetic draft after the save');
    expect(button('Remember').props.accessibilityState).toMatchObject({ busy: false, disabled: false });
  });
});

describe('CompassRemembers — memory card actions', () => {
  it('names Edit and Forget per memory, and Save and Cancel act only on the memory being edited', async () => {
    const s = spies();
    await render(element(s));
    for (const n of [1, 2, 3]) {
      expectSeparateAction(button(`Edit memory ${n} of 3`));
      expectSeparateAction(button(`Forget memory ${n} of 3`));
    }

    await fireEvent.press(button('Edit memory 2 of 3'));
    const input = screen.getByLabelText('Memory text');
    expect(input.props.value).toBe(TRIP.content);
    expectSeparateAction(button('Save changes'));
    expectSeparateAction(button('Cancel editing'));
    // The memory being edited no longer offers Edit or Forget; the others still do.
    expect(screen.queryByRole('button', { name: 'Edit memory 2 of 3' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Forget memory 2 of 3' })).toBeNull();
    expect(button('Forget memory 1 of 3')).toBeTruthy();

    await fireEvent.changeText(input, 'Synthetic: late flights this trip');
    await fireEvent.press(button('Save changes'));
    expect(s.onEdit).toHaveBeenCalledTimes(1);
    expect(s.onEdit).toHaveBeenCalledWith('synthetic-mem-trip', 'Synthetic: late flights this trip');
    expect(screen.queryByLabelText('Memory text')).toBeNull();

    // Cancel discards the draft and saves nothing.
    await fireEvent.press(button('Edit memory 1 of 3'));
    await fireEvent.changeText(screen.getByLabelText('Memory text'), 'Synthetic: discarded draft');
    await fireEvent.press(button('Cancel editing'));
    expect(s.onEdit).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText('Memory text')).toBeNull();
    expect(s.onForget).not.toHaveBeenCalled();
    expect(s.onTeach).not.toHaveBeenCalled();
    expect(s.onScopeChange).not.toHaveBeenCalled();
  });

  it('Forget hands only its own memory to the screen, which confirms before deleting', async () => {
    const s = spies();
    await render(element(s));
    await fireEvent.press(button('Forget memory 3 of 3'));
    expect(s.onForget).toHaveBeenCalledTimes(1);
    expect(s.onForget).toHaveBeenCalledWith('synthetic-mem-circle');
    expect(s.onEdit).not.toHaveBeenCalled();
    expect(s.onTeach).not.toHaveBeenCalled();
  });

  it('switching the list filter while editing never applies the draft to another memory', async () => {
    const s = spies();
    const view = await render(element(s));
    await fireEvent.press(button('Edit memory 2 of 3'));
    await fireEvent.changeText(screen.getByLabelText('Memory text'), 'Synthetic: unsaved trip draft');

    // The edited memory leaves the list: no other memory inherits the edit or its draft.
    await fireEvent.press(tab('Show long-term memories'));
    await view.rerender(element(s, { scope: 'long_term', memories: [LONG] }));
    expect(screen.queryByLabelText('Memory text')).toBeNull();
    await fireEvent.press(button('Edit memory 1 of 1'));
    expect(screen.getByLabelText('Memory text').props.value).toBe(LONG.content);
    await fireEvent.press(button('Save changes'));
    expect(s.onEdit).toHaveBeenCalledTimes(1);
    expect(s.onEdit).toHaveBeenCalledWith('synthetic-mem-long', LONG.content);

    // Back to all memories: the trip memory is not being edited and its draft is gone.
    await view.rerender(element(s, { scope: null }));
    expect(screen.queryByLabelText('Memory text')).toBeNull();
    for (const [id, content] of s.onEdit.mock.calls) {
      expect(id).not.toBe('synthetic-mem-trip');
      expect(content).not.toBe('Synthetic: unsaved trip draft');
    }

    // A filter that keeps the edited memory keeps editing that same memory.
    await fireEvent.press(button('Edit memory 2 of 3'));
    await fireEvent.changeText(screen.getByLabelText('Memory text'), 'Synthetic: kept trip draft');
    await view.rerender(element(s, { scope: 'trip', memories: [TRIP] }));
    await fireEvent.press(button('Save changes'));
    expect(s.onEdit).toHaveBeenLastCalledWith('synthetic-mem-trip', 'Synthetic: kept trip draft');
    expect(s.onEdit).toHaveBeenCalledTimes(2);
  });

  it('no label carries memory text, an internal id or a confidence value', async () => {
    const s = spies();
    await render(element(s));
    await fireEvent.press(button('Edit memory 1 of 3'));
    const labelled = [
      ...screen.getAllByRole('button'), ...screen.getAllByRole('radio'), ...screen.getAllByRole('tab'),
      screen.getByLabelText('Memory text'),
    ];
    for (const el of labelled) {
      const label = String(el.props.accessibilityLabel ?? '');
      expect(label).not.toMatch(/Synthetic:|synthetic-|0\.73|73%/);
    }
  });
});
