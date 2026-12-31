/** What an administrator began to write about one picture and then dropped is not in the sheet of the next one. */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import AdminPlaceImages from '../place-images/index.tsx';

// NOTE: intentionally exhaustive; the real router leaks its global state between test files.
jest.mock('expo-router', () => ({ useFocusEffect: jest.fn(), router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() } }));
// NOTE: intentionally exhaustive; insets are not under test.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentionally exhaustive; who may open an admin page has its own suites.
jest.mock('../../../src/hooks/useRequireAdmin', () => ({ useRequireAdmin: jest.fn() }));
// NOTE: intentionally exhaustive; the image layer is not under test.
jest.mock('../../../src/components/CachedImage', () => ({ CachedImage: () => null }));
const mockRow = (id: string) => ({
  id, entity_type: 'place', entity_id: `place-${id}`, canonical_place_id: null, source_image_url: null, source_url: null, image_source_type: null,
  accuracy_status: 'unverified', reference_asset_ids: null, generation_method: null, generated_with_ai: false, disclaimer_required: false,
  verified_by: null, verified_at: null, created_at: '2026-12-01T00:00:00Z', reportCount: 0, needsReview: true,
});
const mockReject = jest.fn();
const mockAnswer = (id: string, source_provider: string | null = null) => ({ ok: true, data: { visual: { ...mockRow(id), source_provider }, place: null, userReports: [], needsReview: true } });
const mockDetail = jest.fn(async (id: string) => mockAnswer(id));
jest.mock('../../../src/services/adminPlaceImages', () => ({
  ...jest.requireActual('../../../src/services/adminPlaceImages'),
  getPlaceImageQueue: async () => ({ ok: true, data: { items: [mockRow('a'), mockRow('b')], pagination: { page: 1, limit: 50, total: 2, hasMore: false } } }),
  getPlaceImageDetail: (id: string) => mockDetail(id),
  rejectPlaceImage: (...a: unknown[]) => mockReject(...a),
}));

it('a reason that was dropped is gone', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await render(<AdminPlaceImages />);
  await fireEvent.press(await screen.findByText('place-a'));
  await fireEvent.press(await screen.findByLabelText('Reject'));
  await fireEvent.changeText(screen.getByLabelText('Reason for rejection (required)'), 'Shows a face');
  await fireEvent.press(screen.getByLabelText('Close'));
  expect(alert.mock.calls.map(([title]) => title)).toEqual(['Stop writing?']);
  await act(async () => { alert.mock.calls[0]![2]!.find((b) => b.text === 'Stop')!.onPress!(); });

  await fireEvent.press(screen.getByText('place-b'));
  await screen.findByLabelText('Reject');
  expect(screen.queryByLabelText('Confirm reject')).toBeNull();
  expect(screen.queryByDisplayValue('Shows a face')).toBeNull();
  await fireEvent.press(screen.getByLabelText('Close'));
  expect(alert).toHaveBeenCalledTimes(1);
  expect(mockReject).not.toHaveBeenCalled();
  alert.mockRestore();
});

/** The buttons stand still under the sheet and the forms open at its top: without the focus nothing is seen of them further down. */
it('a form that opens takes the focus, so the sheet moves to it', async () => {
  await render(<AdminPlaceImages />);
  await fireEvent.press(await screen.findByText('place-a'));
  await fireEvent.press(await screen.findByLabelText('Reject'));
  expect(screen.getByLabelText('Reason for rejection (required)').props.autoFocus).toBe(true);
  await fireEvent.press(screen.getByLabelText('Replace'));
  expect(screen.getByLabelText('New image URL').props.autoFocus).toBe(true);
});

it('the late answer about one picture is not shown over the next one', async () => {
  let late!: (answer: ReturnType<typeof mockAnswer>) => void;
  mockDetail.mockImplementationOnce(() => new Promise((resolve) => { late = resolve; })).mockImplementationOnce(async (id) => mockAnswer(id, 'provider of b'));
  await render(<AdminPlaceImages />);
  await fireEvent.press(await screen.findByText('place-a'));
  await fireEvent.press(screen.getByLabelText('Close'));
  await fireEvent.press(screen.getByText('place-b'));
  await screen.findByText('provider of b');
  await act(async () => { late(mockAnswer('a', 'provider of a')); });
  expect(mockDetail.mock.calls.slice(-2)).toEqual([['a'], ['b']]);
  expect([screen.queryByText('provider of a'), !!screen.queryByText('provider of b')]).toEqual([null, true]);
});
