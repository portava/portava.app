/**
 * Admin, AI visuals, History: the rows on screen belong to the filter that is chosen. When the list for a new filter
 * cannot be read, the rows of the filter before must go, or they pass for its answer.
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/hooks/useRequireAdmin', () => ({ ...jest.requireActual('../../../src/hooks/useRequireAdmin'), useRequireAdmin: jest.fn() }));
jest.mock('../../../src/services/adminVisuals', () => ({
  ...jest.requireActual('../../../src/services/adminVisuals'),
  getVisualStats: jest.fn(async () => ({ ok: false })),
  getVisualHistory: jest.fn(),
}));
import { getVisualHistory } from '../../../src/services/adminVisuals';
import AdminVisualsScreen from '../visuals/index';

const history = jest.mocked(getVisualHistory);
const page = { visuals: [{ id: 'v1', entity_type: 'event', entity_id: '11111111-1111', purpose: 'header', provider: 'none', status: 'ready', created_at: '2027-01-05T10:00:00Z' }], total: 1 };

it('takes the rows of the filter before away when the new filter cannot be read, and shows them again after a retry', async () => {
  history.mockResolvedValueOnce({ ok: true, data: page } as never).mockResolvedValueOnce({ ok: false, error: 'db_error' } as never).mockResolvedValueOnce({ ok: true, data: page } as never);
  await render(<AdminVisualsScreen />);
  await fireEvent.press(screen.getByText('History'));
  expect(await screen.findByText('event · 11111111…')).toBeTruthy();
  expect(screen.getByText('1 total')).toBeTruthy();

  await fireEvent.press(screen.getByText('blocked'));
  expect(await screen.findByText('The history could not be loaded.')).toBeTruthy();
  expect(history).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, status: 'blocked' }));
  expect(screen.queryByText('event · 11111111…')).toBeNull();
  expect(screen.queryByText('1 total')).toBeNull();
  expect(screen.queryByText('No results')).toBeNull();

  await fireEvent.press(screen.getByLabelText('Retry'));
  expect(await screen.findByText('event · 11111111…')).toBeTruthy();
});
