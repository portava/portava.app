/** A Buddy card's own controls: each is a separate stop, and a report reaches the person, not the listing. */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { expectSeparateAction } from '../../__fixtures__/accessibilityGroup.ts';
import { BuddyCard } from '../BuddyCard.tsx';
import { reportContent } from '../../services/reports.ts';
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import type { BuddyProfile } from '../../services/rentABuddy.ts';

// NOTE: observe navigation without the device stack.
jest.mock('expo-router', () => ({ router: { push: jest.fn() }, useFocusEffect: () => undefined }));
jest.mock('../../services/reports.ts', () => ({
  ...jest.requireActual('../../services/reports.ts'),
  reportContent: jest.fn(),
}));
jest.mock('../../hooks/compass/useCompassFeedback.ts', () => ({
  ...jest.requireActual('../../hooks/compass/useCompassFeedback.ts'),
  useCompassFeedback: () => ({ sendFeedback: mockFeedback }),
}));
const mockFeedback = jest.fn();
const report = jest.mocked(reportContent);

const LISTING = '00000000-0000-4000-8000-000000000001';
const PERSON = '00000000-0000-4000-8000-000000000002';
const BUDDY = {
  id: LISTING, userId: PERSON, displayName: 'Synthetic Ana', city: 'Cebu', country: 'PH', categories: ['city'],
  languages: ['English'], verified: true, averageRating: 5, reviewCount: 1, hourlyRateUsd: 1, status: 'active', galleryUrls: [],
} as unknown as BuddyProfile;
const FAILED = 'Could not send the report. Try again.';
const choose = async (name: string) => {
  await fireEvent.press(screen.getByRole('button', { name: 'More options' }));
  await fireEvent.press(screen.getByRole('button', { name }));
  await act(async () => {});
};
beforeEach(() => {
  jest.clearAllMocks();
  mockFeedback.mockResolvedValue(true);
  setDiscoveryViewerFromSession('viewer-a');
});
afterEach(() => { _resetDiscoveryViewerScopeForTests(); });

it('reports the person behind the listing', async () => {
  report.mockResolvedValue({ ok: true, data: { reportId: 'saved' } });
  await render(<BuddyCard buddy={BUDDY} />);
  await choose('Report');
  expect(report).toHaveBeenCalledTimes(1);
  expect(report.mock.calls[0]![0]).toMatchObject({ target_type: 'user', target_id: PERSON });
  expect(screen.queryByText('Synthetic Ana')).toBeNull();
});

it('brings the card back and says why when the report is refused, until the next try', async () => {
  report.mockResolvedValue({ ok: false, error: 'Cannot report this user' });
  await render(<BuddyCard buddy={BUDDY} />);
  await choose('Report');
  expect(screen.getByText('Synthetic Ana')).toBeTruthy();
  expect(screen.getByText(FAILED)).toBeTruthy();
  report.mockResolvedValue({ ok: true, data: { reportId: 'saved' } });
  await choose('Report');
  expect(screen.queryByText('Synthetic Ana')).toBeNull();
});

it('brings the card back when a hide is refused', async () => {
  mockFeedback.mockResolvedValue(false);
  await render(<BuddyCard buddy={BUDDY} />);
  await choose('Hide this');
  expect(screen.getByText('Could not update your picks. Try again.')).toBeTruthy();
});

it('offers every control inside the card as its own button', async () => {
  await render(<BuddyCard buddy={BUDDY} />);
  for (const name of ['Save buddy', 'View Profile', 'Book', 'More options']) expectSeparateAction(screen.getByRole('button', { name }));
  expectSeparateAction(screen.getByRole('link'));
});

it('names its section, so a moderator can tell where the report came from', async () => {
  report.mockResolvedValue({ ok: true, data: { reportId: 'saved' } });
  await render(<BuddyCard buddy={BUDDY} />);
  await choose('Report');
  expect(report.mock.calls[0]![0].reason_detail).toContain('section rent_a_buddy');
});

it('offers no Report on the viewer\'s own listing', async () => {
  setDiscoveryViewerFromSession(PERSON);
  await render(<BuddyCard buddy={BUDDY} />);
  await fireEvent.press(screen.getByRole('button', { name: 'More options' }));
  expect(screen.queryByRole('button', { name: 'Report' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Hide this' })).toBeTruthy();
});

it('does not ask for another try when the report limit is reached', async () => {
  report.mockResolvedValue({ ok: false, limited: true, error: 'Too many reports. Please try again later.' });
  await render(<BuddyCard buddy={BUDDY} />);
  await choose('Report');
  expect(screen.getByText('You have reached the report limit. Try again later.')).toBeTruthy();
  expect(screen.queryByText(FAILED)).toBeNull();
});

it('removes the refusal once another choice succeeds', async () => {
  report.mockResolvedValue({ ok: false });
  await render(<BuddyCard buddy={BUDDY} />);
  await choose('Report');
  expect(screen.getByText(FAILED)).toBeTruthy();
  await choose('Too expensive');
  expect(screen.queryByText(FAILED)).toBeNull();
});

it('shows a refusal only to the account that acted', async () => {
  report.mockResolvedValue({ ok: false });
  await render(<BuddyCard buddy={BUDDY} />);
  await choose('Report');
  await act(async () => { setDiscoveryViewerFromSession('viewer-b'); });
  expect(screen.queryByText(FAILED)).toBeNull();
});

it('does not send a report under the next account', async () => {
  let finish!: (ok: boolean) => void;
  mockFeedback.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  await render(<BuddyCard buddy={BUDDY} />);
  await choose('Report');
  await act(async () => { setDiscoveryViewerFromSession('viewer-b'); });
  await act(async () => { finish(true); });
  expect(report).not.toHaveBeenCalled();
});
