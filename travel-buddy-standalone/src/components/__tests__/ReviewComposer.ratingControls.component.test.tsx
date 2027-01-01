/**
 * Review composer — the required "Overall Rating" control.
 *
 * Every value (1–5) is its own named, reachable control with its own state,
 * inside a named group. The rating stays REQUIRED: pressing the chosen star
 * again keeps it (there is no clear), and Submit stays disabled at 0. While a
 * submit is in flight the stars are disabled, so the value on screen is the
 * value sent. The submitted payload shape is unchanged.
 *
 * Mocked renderer: names, roles and states are proven here; what VoiceOver
 * and TalkBack announce is left to the device script in the Story controls section of docs/qualification/claude-integration-review.md.
 *
 * Run with: node_modules/.bin/jest --runInBand --watchman=false --runTestsByPath src/components/__tests__/ReviewComposer.ratingControls.component.test.tsx
 */
import React from 'react';
import { Alert } from 'react-native';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react-native';
import ReviewComposerScreen from '../../../app/review/[entityType]/[entityId].tsx';

// NOTE: intentionally exhaustive — requireActual pulls native-module internals.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — requireActual pulls native-module internals.
jest.mock('expo-router', () => ({
  router: { back: jest.fn() },
  useLocalSearchParams: jest.fn(),
}));
jest.mock('../../context/SessionContext.tsx', () => ({
  ...jest.requireActual('../../context/SessionContext.tsx'),
  useSession: () => ({ isAuthed: true }),
}));
jest.mock('../../services/reviews.ts', () => ({
  ...jest.requireActual('../../services/reviews.ts'),
  getMyReview: jest.fn(),
  createReview: jest.fn(),
  updateReview: jest.fn(),
  createEventReview: jest.fn(),
}));

import { useLocalSearchParams } from 'expo-router';
import { getMyReview, createReview, createEventReview } from '../../services/reviews.ts';

const mockParams = useLocalSearchParams as jest.Mock;
const mockGetMyReview = getMyReview as jest.Mock;
const mockCreateReview = createReview as jest.Mock;
const mockCreateEventReview = createEventReview as jest.Mock;

const NAMES = ['1 star', '2 stars', '3 stars', '4 stars', '5 stars'];
const star = (n: number) => screen.getByRole('radio', { name: NAMES[n - 1] });
const checkedValues = () => NAMES.filter((name) => screen.getByRole('radio', { name }).props.accessibilityState?.checked === true);
// RNTL resolves fireEvent with the handler's own promise: a press whose request
// is deliberately left pending is started inside act and not awaited further.
const start = async (el: Parameters<typeof fireEvent.press>[0]) => { await act(async () => { void fireEvent.press(el); }); };

let alertSpy: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  mockParams.mockReturnValue({ entityType: 'place', entityId: 'gem-123', entityName: 'Secret Waterfall' });
  mockGetMyReview.mockResolvedValue({ exists: false });
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => { alertSpy.mockRestore(); });

it('each value is its own named, reachable control in a named group, with exact state', async () => {
  await render(<ReviewComposerScreen />);
  await screen.findByRole('header', { name: 'Leave a Review' });
  // The group is labelled but not one element (that would hide the stars from VoiceOver).
  expect(screen.getByLabelText('Overall rating, required').props.accessibilityRole).toBe('radiogroup');
  for (const name of NAMES) expect(screen.getByRole('radio', { name })).toBeEnabled();
  expect(checkedValues()).toEqual([]);
  await fireEvent.press(star(4));
  expect(checkedValues()).toEqual(['4 stars']);
  expect(screen.getByText('Great')).toBeTruthy();
  await fireEvent.press(star(2));
  expect(checkedValues()).toEqual(['2 stars']);
  expect(screen.getByText('Fair')).toBeTruthy();
});

it('the required rating is not cleared by pressing the chosen value again', async () => {
  await render(<ReviewComposerScreen />);
  await screen.findByRole('header', { name: 'Leave a Review' });
  expect(screen.getByRole('button', { name: 'Submit Review' })).toBeDisabled();
  await fireEvent.press(star(3));
  await fireEvent.press(star(3));
  expect(checkedValues()).toEqual(['3 stars']);
  expect(screen.getByRole('button', { name: 'Submit Review' })).toBeEnabled();
});

it('a prefilled rating is announced as the checked value', async () => {
  mockGetMyReview.mockResolvedValue({ exists: true, reviewId: 'rev-1', rating: 4, body: 'Nice', tags: [], anonymous: false });
  await render(<ReviewComposerScreen />);
  await screen.findByRole('header', { name: 'Edit Your Review' });
  expect(checkedValues()).toEqual(['4 stars']);
});

it('sends exactly the value chosen, locks the stars while in flight, and keeps the payload shape', async () => {
  let finish!: () => void;
  mockCreateReview.mockReturnValue(new Promise<void>((r) => { finish = r; }));
  await render(<ReviewComposerScreen />);
  await screen.findByRole('header', { name: 'Leave a Review' });
  await fireEvent.press(star(5));
  await fireEvent.press(star(3));
  await start(screen.getByRole('button', { name: 'Submit Review' }));
  await waitFor(() => expect(mockCreateReview).toHaveBeenCalledTimes(1));
  for (const name of NAMES) expect(screen.getByRole('radio', { name })).toBeDisabled();
  await fireEvent.press(star(1));
  expect(checkedValues()).toEqual(['3 stars']);
  await act(async () => { finish(); });
  await waitFor(() => expect(alertSpy).toHaveBeenCalledWith('Review submitted', 'Thank you for your review!', expect.any(Array)));
  expect(mockCreateReview).toHaveBeenCalledTimes(1);
  expect(mockCreateReview.mock.calls[0][0]).toStrictEqual({
    entityType: 'place', entityId: 'gem-123', rating: 3, body: undefined, tags: [], anonymous: false,
  });
  for (const name of NAMES) expect(screen.getByRole('radio', { name })).toBeEnabled();
});

it('fast repeated taps on Submit send one review', async () => {
  let finish!: () => void;
  mockCreateEventReview.mockReturnValue(new Promise<void>((r) => { finish = r; }));
  mockParams.mockReturnValue({ entityType: 'event', entityId: 'ev-9', entityName: 'Night market' });
  await render(<ReviewComposerScreen />);
  await screen.findByRole('header', { name: 'Leave a Review' });
  await fireEvent.press(star(2));
  const submit = screen.getByRole('button', { name: 'Submit Review' });
  await start(submit);
  await start(submit);
  await start(submit);
  expect(submit).toBeDisabled();
  expect(submit.props.accessibilityState).toEqual(expect.objectContaining({ busy: true }));
  await act(async () => { finish(); });
  await waitFor(() => expect(alertSpy).toHaveBeenCalledWith('Review submitted', 'Thank you for your review!', expect.any(Array)));
  expect(mockCreateEventReview).toHaveBeenCalledTimes(1);
  expect(mockCreateEventReview.mock.calls[0][0]).toStrictEqual({ eventId: 'ev-9', rating: 2, body: undefined, anonymous: false });
});

it('a refused trip review says when a trip can be reviewed; other refusals keep their own reason', async () => {
  for (const [entityType, reason] of [['trip', /once it is over, if you are on it/], ['place', /confirmed attendance/]] as const) {
    mockParams.mockReturnValue({ entityType, entityId: 'x-1', entityName: 'Paris' });
    mockCreateReview.mockRejectedValue(Object.assign(new Error('refused'), { code: 'review_not_eligible' }));
    const view = await render(<ReviewComposerScreen />);
    await screen.findByRole('header', { name: 'Leave a Review' });
    await fireEvent.press(star(5));
    await fireEvent.press(screen.getByRole('button', { name: 'Submit Review' }));
    await waitFor(() => expect(alertSpy).toHaveBeenLastCalledWith('Not eligible', expect.stringMatching(reason)));
    await view.unmount();
  }
});
