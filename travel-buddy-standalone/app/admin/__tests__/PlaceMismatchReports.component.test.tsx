/**
 * Reports that a post is at the wrong place. One stays when its sender deletes the account, and then it names nobody. It is
 * shown like the others, and the others are still shown.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { render, screen } from '@testing-library/react-native';
import PlaceMismatchReports from '../place-mismatch-reports.tsx';
import { listPlaceMismatchReports, type PlaceMismatchReport } from '../../../src/services/adminPlaceMismatch.ts';

// NOTE: intentionally exhaustive; who may open an admin page has its own suites.
jest.mock('../../../src/hooks/useRequireAdmin', () => ({ useRequireAdmin: jest.fn() }));
// NOTE: intentionally exhaustive; the session is not under test.
jest.mock('../../../src/context/SessionContext', () => ({ useSession: () => ({ isAuthed: true, loading: false }) }));
jest.mock('../../../src/services/adminPlaceMismatch', () => ({
  ...jest.requireActual('../../../src/services/adminPlaceMismatch'),
  listPlaceMismatchReports: jest.fn(),
}));

const report = (id: string, reporter_id: string | null) => ({
  id, reporter_id, post_id: 'post-1', reported_place_id: null, reason: `Reason ${id}`, status: 'pending', resolved_action: null, resolved_at: null,
  created_at: '2026-12-01T10:00:00Z', post_content: null, place_name: null,
}) as PlaceMismatchReport;

it('a report without its sender says so, and does not take the list with it', async () => {
  jest.mocked(listPlaceMismatchReports).mockResolvedValue({ reports: [report('a', null), report('b', 'bbbbbbbb-1111-4111-8111-111111111111')], total: 2, status: 'pending' });
  await render(<PlaceMismatchReports />);
  expect(await screen.findByText('Reason a')).toBeTruthy();
  expect(screen.getByText('unknown')).toBeTruthy();
  expect(screen.getByText('Reason b')).toBeTruthy();
  expect(screen.getByText('bbbbbbbb…')).toBeTruthy();
});
