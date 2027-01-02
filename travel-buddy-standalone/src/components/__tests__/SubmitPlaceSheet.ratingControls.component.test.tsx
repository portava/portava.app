/**
 * SubmitPlaceSheet — the OPTIONAL "Your rating" control.
 *
 * Every value (1–5) is its own named, reachable control with its own state,
 * inside a named group. The rating stays optional: pressing the chosen value
 * again clears it (the existing behaviour), and the control says so. While a
 * submit is in flight the stars are disabled. The payload is unchanged:
 * `rating` is the number chosen, or null when none / cleared.
 *
 * Uses the Modal Proxy (TESTING.md Rule 6). Mocked renderer: names, roles and
 * states only; announcements are left to the device script in the Story controls section of docs/qualification/claude-integration-review.md.
 *
 * Run with: node_modules/.bin/jest --runInBand --watchman=false --runTestsByPath src/components/__tests__/SubmitPlaceSheet.ratingControls.component.test.tsx
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { SubmitPlaceSheet } from '../discovery/SubmitPlaceSheet.tsx';
import { submitCommunityPlace } from '../../services/discovery.ts';

// NOTE: intentionally exhaustive — Modal's animation lifecycle corrupts act scopes (TESTING.md Rule 6).
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const R = require('react') as typeof import('react');
  // One component for the whole file: a new one at each drawing would mount the sheet anew and lose what it remembers.
  const Modal = ({ children, visible }: { children: React.ReactNode; visible?: boolean }) =>
    visible ? R.createElement(actual.View as React.ComponentType, null, children) : null;
  return new Proxy(actual, {
    get: (target, prop, receiver) => (prop === 'Modal' ? Modal : Reflect.get(target, prop, receiver)),
  });
});
// NOTE: intentionally exhaustive — expo-image-picker needs native permission modules.
jest.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: jest.fn().mockResolvedValue({ granted: true, status: 'granted' }),
  requestCameraPermissionsAsync: jest.fn().mockResolvedValue({ granted: true, status: 'granted' }),
  launchImageLibraryAsync: jest.fn().mockResolvedValue({ canceled: true }),
  MediaTypeOptions: { Images: 'Images' },
}));
// NOTE: intentionally exhaustive — the media service reaches the API and auth stack.
jest.mock('../../services/media.ts', () => ({ validateMedia: jest.fn(() => ({ ok: true })), uploadMedia: jest.fn() }));
// NOTE: intentionally exhaustive — submitCommunityPlace reaches the API server.
jest.mock('../../services/discovery.ts', () => ({ submitCommunityPlace: jest.fn() }));
// NOTE: intentionally exhaustive — keyboard metrics are unavailable under jest.
jest.mock('../ui/KeyboardSafeView.tsx', () => ({
  KeyboardSafeScrollView: ({ children }: { children?: React.ReactNode }) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const R = require('react') as typeof import('react');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { View } = require('react-native') as typeof import('react-native');
    return R.createElement(View, null, children);
  },
}));
// NOTE: intentionally exhaustive — GpsLocationCapture imports native geo APIs.
jest.mock('../location/GpsLocationCapture.tsx', () => ({ GpsLocationCapture: () => null }));
// NOTE: intentionally exhaustive — no native insets provider under jest.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentionally exhaustive — the picker sheet is not exercised here.
jest.mock('../ui/MediaSourceSheet.tsx', () => ({ MediaSourceSheet: () => null }));

const mockSubmit = submitCommunityPlace as jest.Mock;
const NAMES = ['1 star', '2 stars', '3 stars', '4 stars', '5 stars'];
const star = (n: number) => screen.getByRole('radio', { name: NAMES[n - 1] });
const checkedValues = () => NAMES.filter((name) => screen.getByRole('radio', { name }).props.accessibilityState?.checked === true);
// RNTL resolves fireEvent with the handler's own promise: a press whose request
// is deliberately left pending is started inside act and not awaited further.
const start = async (el: Parameters<typeof fireEvent.press>[0]) => { await act(async () => { void fireEvent.press(el); }); };

beforeEach(() => { mockSubmit.mockReset(); });

it('each text field keeps its name once it is filled: a placeholder is gone by then', async () => {
  await render(<SubmitPlaceSheet visible city="Paris" onClose={jest.fn()} />);
  for (const name of ['Name', 'Neighborhood', 'Description', 'Personal tip', 'Tag']) {
    await fireEvent.changeText(screen.getByLabelText(name), `my ${name}`);
    expect(screen.getByLabelText(name).props.value).toBe(`my ${name}`);
  }
});

it('each value is named and stateful; pressing the chosen value clears the optional rating', async () => {
  await render(<SubmitPlaceSheet visible city="Paris" onClose={jest.fn()} />);
  // The group is labelled but not one element (that would hide the stars from VoiceOver).
  expect(screen.getByLabelText('Your rating, optional').props.accessibilityRole).toBe('radiogroup');
  expect(checkedValues()).toEqual([]);
  await fireEvent.press(star(3));
  expect(checkedValues()).toEqual(['3 stars']);
  expect(screen.getByText('3/5')).toBeTruthy();
  expect(star(3).props.accessibilityHint).toBe('Selected. Activate again to clear your rating.');
  expect(star(4).props.accessibilityHint).toBeUndefined();
  await fireEvent.press(star(5));
  expect(checkedValues()).toEqual(['5 stars']);
  await fireEvent.press(star(5));
  expect(checkedValues()).toEqual([]);
  expect(screen.queryByText('5/5')).toBeNull();
});

it('submits exactly the value on screen, locks the stars in flight, and keeps the payload', async () => {
  let finish!: (v: unknown) => void;
  mockSubmit.mockReturnValue(new Promise((r) => { finish = r; }));
  await render(<SubmitPlaceSheet visible city="Paris" onClose={jest.fn()} />);
  await fireEvent.changeText(screen.getByPlaceholderText('e.g. Secret rooftop bar'), 'My Place');
  await fireEvent.press(star(4));
  await fireEvent.press(star(2));
  await start(screen.getByText('Submit Place'));
  await waitFor(() => expect(mockSubmit).toHaveBeenCalledTimes(1));
  for (const name of NAMES) expect(screen.getByRole('radio', { name })).toBeDisabled();
  await fireEvent.press(star(5));
  expect(checkedValues()).toEqual(['2 stars']);
  expect(mockSubmit.mock.calls[0][0]).toStrictEqual({
    city: 'Paris', name: 'My Place', place_type: 'hidden_gem', category: 'hidden_gem',
    neighborhood: undefined, blurb: undefined, tag: undefined, note: undefined,
    rating: 2, lat: null, lng: null, photos: undefined,
  });
  await act(async () => { finish({ ok: false, error: 'Try again later.' }); });
  expect(await screen.findByText('Try again later.')).toBeTruthy();
  for (const name of NAMES) expect(screen.getByRole('radio', { name })).toBeEnabled();
  // Cleared, the optional score is sent as null — never a stale number.
  mockSubmit.mockResolvedValue({ ok: false, error: 'Still offline.' });
  await fireEvent.press(star(2));
  expect(checkedValues()).toEqual([]);
  await fireEvent.press(screen.getByText('Submit Place'));
  expect(await screen.findByText('Still offline.')).toBeTruthy();
  expect(mockSubmit.mock.calls[1][0]).toEqual(expect.objectContaining({ rating: null }));
});

it('announces independent type, category and location state', async () => {
  await render(<SubmitPlaceSheet visible city="Paris" onClose={jest.fn()} />);
  expect(screen.getByRole('radio', { name: 'Hidden Gem', checked: true })).toBeTruthy();
  await fireEvent.press(screen.getByRole('radio', { name: 'Traveler Pick' }));
  await fireEvent.press(screen.getByRole('radio', { name: 'Category, food' }));
  expect(screen.getByRole('radio', { name: 'Traveler Pick', checked: true })).toBeTruthy();
  expect(screen.getByRole('radio', { name: 'Category, food', checked: true })).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Set exact location (optional)', expanded: false }));
  expect(screen.getByRole('button', { name: 'Hide exact location', expanded: true })).toBeTruthy();
});

it('escape closes an untouched sheet at once, and asks before a choice is dropped', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const answer = async (text: string) => { await act(async () => { alert.mock.calls.at(-1)![2]!.find((b) => b.text === text)!.onPress!(); }); };
  const close = jest.fn();
  const escape = () => fireEvent(screen.getByRole('header', { name: 'Share a Place' }), 'accessibilityEscape');
  await render(<SubmitPlaceSheet visible city="Paris" onClose={close} />);
  await escape();
  expect(alert).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByRole('radio', { name: 'Traveler Pick' }));
  await fireEvent.press(screen.getByRole('radio', { name: 'Category, food' }));
  await escape();
  expect(alert.mock.calls.map(([title]) => title)).toEqual(['Discard your changes?']);
  await answer('Keep editing');
  expect(close).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('radio', { name: 'Category, food', checked: true })).toBeTruthy();
  await escape();
  await answer('Discard');
  expect(close).toHaveBeenCalledTimes(2);
  alert.mockRestore();
});

it('says under the name that it is missing, and takes that back once a name is typed', async () => {
  await render(<SubmitPlaceSheet visible city="Paris" onClose={jest.fn()} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Submit Place' }));
  expect(mockSubmit).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toHaveTextContent('Place name is required.');
  await fireEvent.changeText(screen.getByLabelText('Name'), 'Blue Door');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('says under the city that there is no destination, also with a name', async () => {
  await render(<SubmitPlaceSheet visible city="" onClose={jest.fn()} />);
  expect(screen.getByText('No destination yet')).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText('Name'), 'Blue Door');
  await fireEvent.press(screen.getByRole('button', { name: 'Submit Place' }));
  expect(mockSubmit).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toHaveTextContent(/^Pick a destination first/);
});

it.each(['pending', 'completed'])('never closes a new draft after a %s submission was dismissed', async (phase) => {
  jest.useFakeTimers();
  try {
    let finish!: (v: unknown) => void;
    mockSubmit.mockReturnValue(new Promise((r) => { finish = r; }));
    const close = jest.fn();
    const sheet = (visible: boolean) => <SubmitPlaceSheet visible={visible} city="Paris" onClose={close} />;
    const view = await render(sheet(true));
    const field = () => screen.getByPlaceholderText('e.g. Secret rooftop bar');
    await fireEvent.changeText(field(), 'Old place');
    await start(screen.getByRole('button', { name: 'Submit Place' }));
    expect(mockSubmit).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Submit Place', busy: true })).toBeDisabled();
    if (phase === 'completed') {
      await act(async () => { finish({ ok: true }); });
      expect(screen.getByRole('alert', { name: 'Thanks for sharing!' })).toBeTruthy();
    }
    await fireEvent.press(screen.getByRole('button', { name: 'Close place submission' }));
    await view.rerender(sheet(false));
    await view.rerender(sheet(true));
    await fireEvent.changeText(field(), 'New place');
    if (phase === 'pending') await act(async () => { finish({ ok: true }); });
    await act(async () => { jest.advanceTimersByTime(2500); });
    expect(close).toHaveBeenCalledTimes(1);
    expect(screen.getByDisplayValue('New place')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Submit Place' })).toBeEnabled();
  } finally {
    jest.useRealTimers();
  }
});

it('discards published content when Discovery immediately hides the sheet on success', async () => {
  const close = jest.fn();
  const submitted = jest.fn();
  mockSubmit.mockResolvedValue({ ok: true });
  const sheet = (visible: boolean) => (
    <SubmitPlaceSheet visible={visible} city="Paris" onClose={close} onSubmitted={submitted} />
  );
  const view = await render(sheet(true));
  await fireEvent.changeText(screen.getByPlaceholderText('e.g. Secret rooftop bar'), 'Published');
  await fireEvent.press(star(4));
  await fireEvent.press(screen.getByRole('button', { name: 'Submit Place' }));
  expect(submitted).toHaveBeenCalledTimes(1);
  await view.rerender(sheet(false));
  await view.rerender(sheet(true));
  expect(screen.getByPlaceholderText('e.g. Secret rooftop bar')).toHaveDisplayValue('');
  expect(checkedValues()).toEqual([]);
  expect(close).not.toHaveBeenCalled();
});
