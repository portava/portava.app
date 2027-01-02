/** The report service takes only a place's own UUID, so the menu sends that or offers no Report. */
import React from 'react';
import { _resetMenuAnnouncementsForTests } from '../../interaction/menuAnnouncements.ts';

afterEach(() => { _resetMenuAnnouncementsForTests(); });
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { CompassFeedbackMenu } from '../CompassFeedbackMenu.tsx';
import { reportContent } from '../../../services/reports.ts';

jest.mock('../../../services/reports.ts', () => ({
  ...jest.requireActual('../../../services/reports.ts'),
  reportContent: jest.fn(async () => ({ ok: false, error: 'refused' })),
}));
jest.mock('../../../hooks/compass/useCompassFeedback.ts', () => ({
  ...jest.requireActual('../../../hooks/compass/useCompassFeedback.ts'),
  useCompassFeedback: () => ({ sendFeedback: async () => true }),
}));
const ID = '00000000-0000-4000-8000-000000000007';
const report = jest.mocked(reportContent);
beforeEach(() => { report.mockClear(); });

it.each([`db/${ID}`, ID])('reports %s by its UUID and hands the failure to the list', async id => {
  const restore = jest.fn();
  await render(<CompassFeedbackMenu recommendationId={id} itemType="place" onRestore={restore} />);
  await fireEvent.press(screen.getByLabelText('More options'));
  await fireEvent.press(screen.getByRole('button', { name: 'Report' }));
  await act(async () => {});
  expect(report.mock.calls[0]![0]).toMatchObject({ target_type: 'place', target_id: ID });
  expect(restore).toHaveBeenCalledWith('Could not send the report. Try again.');
});

it.each(['node/123', 'way/9', 'db/not-a-uuid'])('offers no Report for %s, and keeps the other choices', async id => {
  await render(<CompassFeedbackMenu recommendationId={id} itemType="place" />);
  await fireEvent.press(screen.getByLabelText('More options'));
  expect(screen.queryByRole('button', { name: 'Report' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Not safe' })).toBeTruthy();
});
