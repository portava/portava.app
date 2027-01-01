/** A history that could not be read is not a post that was never edited. */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

const mockHistory = jest.fn();
jest.mock('../../services/postEngagement.ts', () => ({
  ...jest.requireActual('../../services/postEngagement.ts'),
  getEditHistory: (...args: unknown[]) => mockHistory(...args),
}));

import { EditHistorySheet } from '../EditHistorySheet.tsx';

it('says that the edits could not be loaded, and reads them again', async () => {
  mockHistory.mockResolvedValueOnce(null).mockResolvedValueOnce([]);
  await render(<EditHistorySheet visible postId="p1" onClose={() => {}} />);
  expect(await screen.findByText('The edits could not be loaded.')).toBeTruthy();
  expect(screen.queryByText('No edits recorded yet.')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('No edits recorded yet.')).toBeTruthy();
  expect(mockHistory).toHaveBeenCalledTimes(2);
});
