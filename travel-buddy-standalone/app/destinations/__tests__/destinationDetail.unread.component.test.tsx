/**
 * A destination of the passport when part of it cannot be read.
 *
 * "Destination not found." and "No memories for this destination." are said only
 * about sections that were read. An unread one says so, and there is a retry.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import DestinationDetailScreen from '../[city].tsx';
import { usePassport } from '../../../src/hooks/usePassport.ts';
import { listMyTrips } from '../../../src/services/trips.ts';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() },
  useLocalSearchParams: jest.fn(() => ({
    city: require('../../../src/utils/destinationGrouping.ts').encodeDestinationKey('cebu|'),
  })),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — the real hook reads the whole passport over the network.
jest.mock('../../../src/hooks/usePassport', () => ({
  usePassport: jest.fn(), isProfileStaleSince: jest.fn(() => false), markProfileStale: jest.fn(),
}));
// NOTE: intentional stub — the trips service imports Supabase; its answer is set per case.
jest.mock('../../../src/services/trips', () => ({ listMyTrips: jest.fn() }));

const passport = usePassport as jest.Mock;
const trips = listMyTrips as jest.Mock;
const reload = jest.fn();
const MEMORY = {
  id: 'm1', userId: 'me', city: 'Cebu', country: null, title: 'Memory in Cebu', description: null, photoUrl: null,
  earnedAt: '2026-05-01T00:00:00Z',
};
const TRIP = {
  id: 't1', title: 'Island days', destinationCity: 'Cebu', destinationCountry: null, startDate: '2026-05-01', endDate: '2026-05-04', coverUrl: null,
};
const read = (over: Record<string, unknown> = {}) => ({
  memories: [], stamps: [], postcards: [], loading: false,
  sectionLoading: { memories: false, stamps: false, postcards: false },
  memoriesUnreadable: false, postcardsUnreadable: false, stampsError: null, reload, ...over,
});
const NOT_FOUND = 'Destination not found.';
const FAILED = 'This destination could not be loaded.';

beforeEach(() => { jest.clearAllMocks(); trips.mockResolvedValue([]); });

it.each([
  ['memories', { memoriesUnreadable: true }],
  ['stamps', { stampsError: 'initial' }],
  ['postcards', { postcardsUnreadable: true }],
])('unread %s: the place is not called missing, and a retry reads everything again', async (_what, over) => {
  passport.mockReturnValue(read(over));
  await render(<DestinationDetailScreen />);
  await screen.findByText(FAILED);
  expect(screen.queryByText(NOT_FOUND)).toBeNull();
  await fireEvent.press(screen.getByText('Try again'));
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(trips).toHaveBeenCalledTimes(2);
});

it('unread trips: the same, and the place appears once they are read', async () => {
  trips.mockRejectedValueOnce(new Error('offline'));
  passport.mockReturnValue(read());
  await render(<DestinationDetailScreen />);
  await screen.findByText(FAILED);
  passport.mockReturnValue(read({ memories: [MEMORY] }));
  await fireEvent.press(screen.getByText('Try again'));
  await waitFor(() => expect(screen.getAllByText('Cebu').length).toBeGreaterThan(0));
  expect(screen.queryByText(FAILED)).toBeNull();
});

it('a section that is still loading is waited for, not reported as missing', async () => {
  passport.mockReturnValue(read({ sectionLoading: { memories: true, stamps: false, postcards: false } }));
  await render(<DestinationDetailScreen />);
  await waitFor(() => expect(trips).toHaveBeenCalled());
  expect(screen.queryByText(NOT_FOUND)).toBeNull();
  expect(screen.queryByText(FAILED)).toBeNull();
});

it.each([
  ['stamps', { stampsError: 'initial' }],
  ['postcards', { postcardsUnreadable: true }],
])('a known place names the %s that were not read, and only those as unread', async (section, over) => {
  passport.mockReturnValue(read({ memories: [MEMORY], ...over }));
  await render(<DestinationDetailScreen />);
  await screen.findByText(`Your ${section} could not be loaded.`);
  expect(screen.queryByText(`No ${section} for this destination.`)).toBeNull();
  expect(screen.getByText(`No ${section === 'stamps' ? 'postcards' : 'stamps'} for this destination.`)).toBeTruthy();
});

it('a place known from a trip names its unread memories, and a place with a memory its unread trips', async () => {
  passport.mockReturnValue(read({ memoriesUnreadable: true }));
  trips.mockResolvedValue([TRIP]);
  const view = await render(<DestinationDetailScreen />);
  await screen.findByText('Your memories could not be loaded.');
  expect(screen.queryByText('No memories for this destination.')).toBeNull();
  await view.unmount();

  passport.mockReturnValue(read({ memories: [MEMORY] }));
  trips.mockRejectedValue(new Error('offline'));
  await render(<DestinationDetailScreen />);
  await screen.findByText('Your trips could not be loaded.');
  expect(screen.queryByText('No trips for this destination.')).toBeNull();
});

it('a known place writes no "(0)" for a section that was not read, and offers to read it again', async () => {
  passport.mockReturnValue(read({ memories: [MEMORY], postcardsUnreadable: true }));
  await render(<DestinationDetailScreen />);
  await screen.findByText('Memories (1)');
  expect(screen.getByText('Postcards')).toBeTruthy();
  expect(screen.queryByText('Postcards (0)')).toBeNull();
  expect(screen.getByText('Stamps (0)')).toBeTruthy();
  await fireEvent.press(screen.getByText('Try again'));
  expect(reload).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(trips).toHaveBeenCalledTimes(2));
});

it('a known place waits for a section that is still loading', async () => {
  passport.mockReturnValue(read({ memories: [MEMORY], sectionLoading: { memories: false, stamps: true, postcards: false } }));
  await render(<DestinationDetailScreen />);
  await screen.findByText('Memories (1)');
  expect(screen.getByLabelText('Loading stamps')).toBeTruthy();
  expect(screen.getByText('Stamps')).toBeTruthy();
  expect(screen.queryByText('No stamps for this destination.')).toBeNull();
  expect(screen.getByText('Postcards (0)')).toBeTruthy();
  expect(screen.getByText('No postcards for this destination.')).toBeTruthy();
});

it('CONTROL: with everything read and nothing there, the place is not found', async () => {
  passport.mockReturnValue(read());
  await render(<DestinationDetailScreen />);
  await screen.findByText(NOT_FOUND);
  expect(screen.queryByText(FAILED)).toBeNull();
});
