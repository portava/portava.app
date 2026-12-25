/** A Buddy card's own controls: each is a separate stop, and a report reaches the person, not the listing. */
import React from 'react';
import { AccessibilityInfo } from 'react-native';
import { _resetMenuAnnouncementsForTests } from '../interaction/menuAnnouncements.ts';

afterEach(() => { _resetMenuAnnouncementsForTests(); });
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { expectSeparateAction } from '../../__fixtures__/accessibilityGroup.ts';
import { BuddyCard } from '../BuddyCard.tsx';
import { reportContent } from '../../services/reports.ts';
import { disposeObservedOwnerSession, emitObservedAuthEvent, seedObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';
import { _resetDiscoveryViewerScopeForTests, openDiscoveryLease, setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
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
// NOTE: supply local sign-in changes to the real session observer.
jest.mock('../../lib/supabase.ts', () => {
  const listeners = new Set<unknown>();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners, onAuthStateChange(listener: unknown) {
    listeners.add(listener);
    return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
  } } } };
});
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
afterEach(() => { disposeObservedOwnerSession(); _resetDiscoveryViewerScopeForTests(); });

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

it('stands in for a missing picture with the letter a Thai name begins with, not with the vowel in front of it', async () => {
  await render(<BuddyCard buddy={{ ...BUDDY, displayName: 'เสาวลักษณ์' }} />);
  expect(screen.getByText('ส')).toBeTruthy();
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

describe('while the feedback is on its way', () => {
  let finish!: (ok: boolean) => void;
  beforeEach(async () => {
    seedObservedOwnerSession('viewer-a', 'login-1');
    report.mockResolvedValue({ ok: false, error: 'Not authenticated' });
    mockFeedback.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    await render(<BuddyCard buddy={BUDDY} />);
    await choose('Report');
  });

  it('shows and speaks the refusal when only the token could not be refreshed', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => {});
    await act(async () => { openDiscoveryLease(null); });
    await act(async () => { finish(true); });
    expect(screen.getByText('Synthetic Ana')).toBeTruthy();
    expect(screen.getByText(FAILED)).toBeTruthy();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1300)); });
    expect(announce.mock.calls.map(([message]) => message)).toEqual([FAILED]);
    // The token works again: same account, same message.
    await act(async () => { setDiscoveryViewerFromSession('viewer-a'); });
    expect(screen.getByText(FAILED)).toBeTruthy();
  });

  it('stops without a word after a real sign-out', async () => {
    await act(async () => { emitObservedAuthEvent('SIGNED_OUT', null); setDiscoveryViewerFromSession(null); });
    await act(async () => { finish(true); });
    expect(report).not.toHaveBeenCalled();
    expect(screen.queryByText(FAILED)).toBeNull();
  });
});
