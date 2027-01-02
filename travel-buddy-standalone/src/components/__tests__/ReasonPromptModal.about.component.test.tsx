/**
 * ReasonPromptModal: the form says whom or what the reason is for, where the page knows it.
 *
 *   B1  the name stands under the title, and is spoken with the field and with the button
 *   B2  CONTROL: without a name nothing is added
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { ReasonPromptModal } from '../ReasonPromptModal.tsx';

const form = (about?: string | null) => <ReasonPromptModal visible title="Confirm event" about={about} placeholder="Reason…" confirmLabel="Confirm" onCancel={() => {}} onSubmit={onSubmit} />;
const onSubmit = jest.fn();

it('B1 names whom or what the reason is for', async () => {
  await render(form('No show, 5 points less, July 1, 2026'));
  expect(screen.getByTestId('reason-about')).toHaveTextContent('No show, 5 points less, July 1, 2026');
  expect(screen.getByLabelText('Reason. No show, 5 points less, July 1, 2026')).toBe(screen.getByTestId('reason-input'));
  expect(screen.getByRole('button', { name: 'Confirm. No show, 5 points less, July 1, 2026' })).toBeTruthy();
  await fireEvent.changeText(screen.getByTestId('reason-input'), ' seen by the host ');
  await fireEvent.press(screen.getByTestId('reason-confirm-btn'));
  expect(onSubmit).toHaveBeenCalledWith('seen by the host');
});

it.each([undefined, null, ''])('B2 CONTROL: without a name (%p) nothing is added', async (about) => {
  await render(form(about));
  expect(screen.queryByTestId('reason-about')).toBeNull();
  expect(screen.getByLabelText('Reason…')).toBe(screen.getByTestId('reason-input'));
  expect(screen.getByRole('button', { name: 'Confirm' })).toBeTruthy();
});
