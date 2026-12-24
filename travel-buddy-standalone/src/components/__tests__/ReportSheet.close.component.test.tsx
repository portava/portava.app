/**
 * ReportSheet — close from every step and from the acknowledgement view.
 *
 * Accessibility inventory: A11Y-12, the three header close buttons (category
 * step, details step, "Report submitted" view) had no name. Mounts the real
 * sheet with a synthetic subject; the moderation and block services are spies.
 *
 * Dismissal must never submit a report, block anyone or mark a report
 * successful. Only a server acknowledgement shows "Report submitted", and a
 * failed submission stays on the details step for a retry (existing rule).
 */
import React from 'react';
import { Alert, Linking } from 'react-native';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { expectSeparateAction } from '../../__fixtures__/accessibilityGroup.ts';
import { ReportSheet } from '../ReportSheet.tsx';
import { submitModerationReport } from '../../services/moderation.ts';
import { blockUser, unblockUser } from '../../services/blocks.ts';
import { useBlockedIds } from '../../context/BlockedIdsContext.tsx';

// NOTE: intentionally exhaustive — the real module imports native Supabase
// bindings and SessionContext that are unsafe under jest-expo.
jest.mock('../../context/BlockedIdsContext.tsx', () => ({ useBlockedIds: jest.fn() }));

jest.mock('../../services/moderation.ts', () => ({
  ...jest.requireActual('../../services/moderation.ts'),
  submitModerationReport: jest.fn(),
}));

jest.mock('../../services/blocks.ts', () => ({
  ...jest.requireActual('../../services/blocks.ts'),
  blockUser: jest.fn(),
  unblockUser: jest.fn(),
}));

// NOTE: intentionally exhaustive — KeyboardAvoidingView internals are not
// needed under jest; a transparent passthrough wrapper is sufficient.
jest.mock('../ui/KeyboardSafeView.tsx', () => ({
  KeyboardSafeScrollView: ({ children, style }: any) => {
    const { View } = require('react-native');
    return <View style={style}>{children}</View>;
  },
}));

const mockSubmit = submitModerationReport as jest.Mock;
const mockBlock = blockUser as jest.Mock;
const mockUnblock = unblockUser as jest.Mock;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

function modalHost() {
  const stack: unknown[] = [screen.root];
  while (stack.length) {
    const node = stack.pop() as { props?: Record<string, unknown>; children?: unknown[] } | string | null;
    if (!node || typeof node === 'string') continue;
    if (typeof node.props?.onRequestClose === 'function') return node as Parameters<typeof fireEvent>[0];
    stack.push(...(node.children ?? []));
  }
  throw new Error('No modal host with onRequestClose');
}

type Spies = { onClose: jest.Mock; onReported: jest.Mock };
function sheet(visible: boolean, spies: Spies) {
  return (
    <ReportSheet visible={visible} onClose={spies.onClose} onReported={spies.onReported}
      subjectType="user" subjectId="synthetic-subject" subjectUserId="synthetic-user-9" subjectName="Sam" />
  );
}

async function open() {
  const spies = { onClose: jest.fn(), onReported: jest.fn() };
  const view = await render(sheet(true, spies));
  return { ...spies, view };
}

const close = () => screen.getByRole('button', { name: 'Close report' });

async function toDetails() {
  await fireEvent.press(screen.getByText('Harassment or bullying'));
  await fireEvent.press(screen.getByText('Next'));
  await screen.findByText('Additional details');
  await fireEvent.changeText(screen.getByPlaceholderText('Describe what happened…'), 'synthetic details');
}

function expectNoOutcome(spies: Spies) {
  expect(mockSubmit).not.toHaveBeenCalled();
  expect(spies.onReported).not.toHaveBeenCalled();
  expect(mockBlock).not.toHaveBeenCalled();
  expect(mockUnblock).not.toHaveBeenCalled();
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  (useBlockedIds as jest.Mock).mockReturnValue({
    blockedIds: new Set<string>(), blockerIds: new Set<string>(), isLoading: false,
    addBlock: jest.fn(), removeBlock: jest.fn(), refresh: jest.fn(),
  });
});
afterEach(() => { jest.mocked(Alert.alert).mockRestore(); });

describe('ReportSheet — close from each step', () => {
  it('closes from the category step without reporting', async () => {
    const spies = await open();
    await fireEvent.press(screen.getByText('Harassment or bullying'));
    expectSeparateAction(close());
    await fireEvent.press(close());
    expect(spies.onClose).toHaveBeenCalledTimes(1);
    expectNoOutcome(spies);
  });

  it('closes from the details step without reporting, and reopens clean', async () => {
    const spies = await open();
    await toDetails();
    expectSeparateAction(close());
    await fireEvent.press(close());
    expect(spies.onClose).toHaveBeenCalledTimes(1);
    expectNoOutcome(spies);
    await spies.view.rerender(sheet(false, spies));
    await spies.view.rerender(sheet(true, spies));
    expect(screen.getByText("What's the issue?")).toBeTruthy();
    expect(screen.queryByDisplayValue('synthetic details')).toBeNull();
    expect(screen.getByTestId('report-sheet-next').props.accessibilityState).toMatchObject({ disabled: true });
  });

  it('the back gesture closes the details step without reporting', async () => {
    const spies = await open();
    await toDetails();
    await fireEvent(modalHost(), 'requestClose');
    expect(spies.onClose).toHaveBeenCalledTimes(1);
    expectNoOutcome(spies);
  });

  it('closes from the acknowledgement view after the server accepted the report', async () => {
    mockSubmit.mockResolvedValue({ ok: true });
    const spies = await open();
    await toDetails();
    await fireEvent.press(screen.getByText('Submit report'));
    await screen.findByText('Report submitted');
    expect(spies.onReported).toHaveBeenCalledTimes(1);
    expectSeparateAction(close());
    await fireEvent.press(close());
    expect(spies.onClose).toHaveBeenCalledTimes(1);
    expect(mockSubmit).toHaveBeenCalledTimes(1);
    expect(spies.onReported).toHaveBeenCalledTimes(1);
    expect(mockBlock).not.toHaveBeenCalled();
  });

  it('a refused submission stays on the details step for a retry', async () => {
    mockSubmit.mockResolvedValueOnce({ ok: false, error: 'synthetic' }).mockResolvedValueOnce({ ok: true });
    const spies = await open();
    await toDetails();
    await fireEvent.press(screen.getByText('Submit report'));
    await waitFor(() => expect(Alert.alert).toHaveBeenCalled());
    expect(screen.queryByText('Report submitted')).toBeNull();
    expect(spies.onReported).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue('synthetic details')).toBeTruthy();
    await fireEvent.press(screen.getByText('Submit report'));
    await screen.findByText('Report submitted');
    expect(spies.onReported).toHaveBeenCalledTimes(1);
  });

  it('closing during a pending submission never shows a stale acknowledgement', async () => {
    const pending = deferred<{ ok: boolean }>();
    mockSubmit.mockReturnValueOnce(pending.promise);
    const spies = await open();
    await toDetails();
    const submitting = fireEvent.press(screen.getByText('Submit report'));
    await waitFor(() => expect(mockSubmit).toHaveBeenCalledTimes(1));
    // Dismiss with the system back gesture: this path does not depend on the close button's name.
    await fireEvent(modalHost(), 'requestClose');
    expect(spies.onClose).toHaveBeenCalledTimes(1);
    await spies.view.rerender(sheet(false, spies));
    await act(async () => { pending.resolve({ ok: true }); });
    await submitting;
    await spies.view.rerender(sheet(true, spies));
    // A new opening starts at the category step: nothing was submitted in it.
    expect(screen.queryByText('Report submitted')).toBeNull();
    expect(screen.getByText("What's the issue?")).toBeTruthy();
    // The server did accept the report the person sent, so the caller still hears it once.
    expect(spies.onReported).toHaveBeenCalledTimes(1);
    expect(mockSubmit).toHaveBeenCalledTimes(1);
    expect(mockBlock).not.toHaveBeenCalled();
  });
});

it('a submitted report from a previous opening cannot dismiss a new draft', async () => {
  jest.clearAllMocks();
  const pending = deferred<{ ok: boolean }>();
  mockSubmit.mockReturnValueOnce(pending.promise);
  const spies = await open();
  await toDetails();
  const submitting = fireEvent.press(screen.getByText('Submit report'));
  await waitFor(() => expect(mockSubmit).toHaveBeenCalledTimes(1));
  await spies.view.rerender(sheet(false, spies));
  await spies.view.rerender(sheet(true, spies));
  await act(async () => { pending.resolve({ ok: true }); });
  await submitting;
  expect(spies.onReported).not.toHaveBeenCalled();
  expect(screen.queryByText(/Report received|Report submitted/)).toBeNull();
  expect(screen.queryByDisplayValue(/synthetic/)).toBeNull();
  await toDetails();
});

it('keeps the selected category, draft and busy submit action identifiable until the receipt arrives', async () => {
  jest.clearAllMocks();
  const pending = deferred<{ ok: boolean }>();
  mockSubmit.mockReturnValueOnce(pending.promise);
  const spies = await open();
  const category = () => screen.getByRole('button', { name: 'Harassment or bullying' });
  expect(category().props.accessibilityState.selected).toBe(false);
  await fireEvent.press(category());
  expect(category().props.accessibilityState.selected).toBe(true);
  await fireEvent.press(screen.getByRole('button', { name: 'Next' }));
  const box = () => screen.getByLabelText('Additional report details (optional)');
  await fireEvent.changeText(box(), 'synthetic details');
  const submit = () => screen.getByRole('button', { name: 'Submit report' });
  const sending = fireEvent.press(submit());
  await waitFor(() => expect(mockSubmit).toHaveBeenCalledTimes(1));
  expect(submit().props.accessibilityState).toMatchObject({ disabled: true, busy: true });
  expect(box().props.editable).toBe(false);
  await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
  expect(box().props.value).toBe('synthetic details');
  expect(spies.onReported).not.toHaveBeenCalled();
  expect(mockSubmit.mock.calls[0][1]()).toBe(true);
  await fireEvent.press(close());
  expect(mockSubmit.mock.calls[0][1]()).toBe(false);
  await act(async () => { pending.resolve({ ok: true }); });
  await sending;
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  expect(spies.onReported).toHaveBeenCalledTimes(1);
});

it('after a safety report, the emergency help opens inside the sheet and leads back to it', async () => {
  jest.clearAllMocks();
  const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
  mockSubmit.mockResolvedValueOnce({ ok: true });
  const spies = await open();
  await fireEvent.press(screen.getByText('Safety concern'));
  await fireEvent.press(screen.getByText('Next'));
  await fireEvent.press(await screen.findByText('Submit report'));
  await fireEvent.press(await screen.findByText('Emergency resources →'));
  expect(await screen.findByTestId('emergency-number-unknown')).toBeTruthy(); // no country is known here, so no number is offered
  await fireEvent(modalHost(), 'requestClose');
  expect(await screen.findByText('Report submitted')).toBeTruthy();
  expect(spies.onClose).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Emergency resources →'));
  await fireEvent.press(await screen.findByText("I'm okay — close"));
  expect(screen.getByText('Report submitted')).toBeTruthy();
  expect(openURL).not.toHaveBeenCalled();
  openURL.mockRestore();
});
