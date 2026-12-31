/**
 * Reports that a post is at the wrong place. One stays when its sender deletes the account, and then it names nobody. It is
 * shown like the others, and the others are still shown. What was read stays when a refresh or the next page gets no
 * answer, no report is shown twice, and the list of one tab never lands under the other.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import PlaceMismatchReports from '../place-mismatch-reports.tsx';
import { listPlaceMismatchReports, type PlaceMismatchReport } from '../../../src/services/adminPlaceMismatch.ts';

// NOTE: intentionally exhaustive; insets are not under test.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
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

const page = (from: number, count = 50) => Array.from({ length: count }, (_, i) => report(`r${from + i}`, null));
const answer = (reports: PlaceMismatchReport[], total = 60) => ({ reports, total, status: 'pending' });
const lost = () => Object.assign(new Error('Rumazi did not answer. Please try again.'), { temporary: true as const });
const list = () => screen.container.queryAll((el) => typeof el.props.onEndReached === 'function')[0]!;
const toEnd = () => act(async () => { list().props.onEndReached({ distanceFromEnd: 0 }); });
const pull = () => act(async () => { list().props.refreshControl.props.onRefresh(); });
const shown = () => (list().props.data as PlaceMismatchReport[]).map((r) => r.id);
const service = jest.mocked(listPlaceMismatchReports);
function later() {
  let give!: (value: ReturnType<typeof answer>) => void;
  service.mockReturnValueOnce(new Promise((resolve) => { give = resolve; }));
  return (value: ReturnType<typeof answer>) => act(async () => { give(value); });
}

describe('what was read', () => {
  beforeEach(() => { service.mockReset(); service.mockResolvedValueOnce(answer(page(0))); });

  it('stays when the next page got no answer, which is offered again below it', async () => {
    await render(<PlaceMismatchReports />);
    service.mockRejectedValueOnce(lost());
    await toEnd();
    expect(shown()).toHaveLength(50);
    await toEnd(); // not by itself
    expect(service).toHaveBeenCalledTimes(2);
    service.mockResolvedValueOnce(answer(page(50, 10)));
    await fireEvent.press(await screen.findByRole('button', { name: 'Try again. Load more reports' }));
    expect(service).toHaveBeenLastCalledWith({ status: 'pending', limit: 50, before: 'r49' });
    expect(shown()).toHaveLength(60);
  });

  it('stays when a refresh got no answer, and the page says so', async () => {
    await render(<PlaceMismatchReports />);
    service.mockRejectedValueOnce(lost());
    await pull();
    expect(shown()).toHaveLength(50);
    expect(screen.getByText('The last request failed. These rows were read before it.')).toBeTruthy();
  });

  it('goes when the server refuses this account', async () => {
    await render(<PlaceMismatchReports />);
    service.mockRejectedValueOnce(new Error('Not an administrator any more.'));
    await pull();
    expect(screen.getByText('Not an administrator any more.')).toBeTruthy();
    expect(screen.queryByText('Reason r0')).toBeNull();
  });

  it('is never doubled when the end of the list is reported twice', async () => {
    await render(<PlaceMismatchReports />);
    const give = later();
    await toEnd(); await toEnd();
    await give(answer(page(50, 10)));
    expect(service).toHaveBeenCalledTimes(2);
    expect(new Set(shown()).size).toBe(shown().length);
  });

  it('is replaced by a late refresh, and the next page comes after it', async () => {
    await render(<PlaceMismatchReports />);
    const give = later();
    await pull(); await toEnd();
    expect(service).toHaveBeenCalledTimes(2);
    service.mockResolvedValueOnce(answer(page(150, 10)));
    await give(answer(page(100)));
    expect(service).toHaveBeenLastCalledWith({ status: 'pending', limit: 50, before: 'r149' });
    expect(shown()).toEqual([...page(100), ...page(150, 10)].map((r) => r.id));
  });

  it('never lands under the other tab', async () => {
    await render(<PlaceMismatchReports />);
    const give = later();
    await pull();
    service.mockResolvedValueOnce(answer([report('done', null)], 1));
    await fireEvent.press(screen.getByText('Resolved'));
    await give(answer(page(200)));
    expect(shown()).toEqual(['done']);
  });
});
