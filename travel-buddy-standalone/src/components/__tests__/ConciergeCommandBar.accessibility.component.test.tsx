import React from 'react';
import { act, render, fireEvent } from '@testing-library/react-native';
import { expectSeparateAction } from '../../__fixtures__/accessibilityGroup.ts';
import { ConciergeCommandBar } from '../ConciergeCommandBar.tsx';
import { sendConciergeCommand, confirmCommandAction, declineCommandAction } from '../../services/intelligence.ts';

jest.mock('../../services/intelligence.ts', () => ({
  ...jest.requireActual('../../services/intelligence.ts'),
  sendConciergeCommand: jest.fn(), confirmCommandAction: jest.fn(), declineCommandAction: jest.fn(),
}));

it('names Send during a request and separates confirmation from cancellation', async () => {
  const data = { commandId: 'c1', intent: 'plan', summary: 'One change', suggestions: [], proposedActions: [
    { id: 'a1', label: 'Add lunch', kind: 'add', params: {}, requires_confirmation: true },
  ] };
  let settle!: () => void;
  jest.mocked(sendConciergeCommand).mockImplementationOnce(() => new Promise(resolve => {
    settle = () => resolve({ ok: true, data });
  }));
  const view = await render(<ConciergeCommandBar tripId="trip-1" />);
  const button = (name: string) => view.getByRole('button', { name });
  const send = () => button('Send request to Telegraph');
  expectSeparateAction(send());
  expect(send().props.accessibilityState.disabled).toBe(true);
  await fireEvent.changeText(view.getByPlaceholderText('Plan tonight, find food, fill free time…'), 'Lunch');
  await fireEvent.press(send());
  expect(send().props.accessibilityState).toMatchObject({ busy: true, disabled: true });
  await fireEvent.press(send());
  expect(sendConciergeCommand).toHaveBeenCalledTimes(1);
  await act(async () => { settle(); });
  await fireEvent.press(button('Add lunch'));
  expectSeparateAction(button('Confirm'));
  expectSeparateAction(button('Cancel'));
  expect(confirmCommandAction).not.toHaveBeenCalled();
  let finish!: () => void;
  jest.mocked(declineCommandAction).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ ok: true });
  }));
  await fireEvent.press(button('Cancel'));
  expect(view.queryByRole('button', { name: 'Confirm' })).toBeNull();
  await act(async () => { finish(); });
  expect(declineCommandAction).toHaveBeenCalledWith('c1');
  expect(confirmCommandAction).not.toHaveBeenCalled();
});
