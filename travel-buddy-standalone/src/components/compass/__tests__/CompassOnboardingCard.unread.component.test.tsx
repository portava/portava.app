/**
 * The first questions of Compass, when it is not known whether they were answered before.
 *
 * A failed read looked like a newcomer. Somebody who had answered long ago got the card, and
 * finishing it replaced their interests and set their safety setting back to the standard. The same
 * happened to somebody with stored answers whose city is not known: for them the card is right.
 *
 *   O1  an unread setting or preference: no card
 *   O2  CONTROL: a newcomer gets it, and the answers are sent
 *   O3  answers that were not saved are told, and the card stays with them
 *   O4  the card starts with the stored answers, and only what was changed is sent
 *   O5  a city that could not be read is not a missing one
 *   O6  skipping the last question keeps the answers given before
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { Alert } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { CompassOnboardingCard } from '../CompassOnboardingCard.tsx';
import { fetchCompassPreferences, fetchCompassSettings, patchCompassPreferences, patchCompassSettings } from '../../../services/compass.ts';

// NOTE: intentionally exhaustive; the card only leaves for the preferences page.
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('../../../services/compass.ts', () => ({
  ...jest.requireActual('../../../services/compass.ts'),
  fetchCompassSettings: jest.fn(), fetchCompassPreferences: jest.fn(),
  patchCompassSettings: jest.fn(async () => ({ ok: true })), patchCompassPreferences: jest.fn(),
  postCompassAnalyticsEvent: jest.fn(async () => {}),
}));

const settings = fetchCompassSettings as jest.Mock;
const prefs = fetchCompassPreferences as jest.Mock;
const save = patchCompassPreferences as jest.Mock;
const FIRST = 'What interests you?';
let alert: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  settings.mockResolvedValue({ ok: true, data: { onboarding_completed: false } });
  prefs.mockResolvedValue({ ok: true, data: { user_id: 'me' } });
  save.mockResolvedValue({ ok: true });
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => { alert.mockRestore(); });

it.each([
  ['the settings', settings],
  ['the preferences', prefs],
])('O1 stays away when %s could not be read', async (_what, read) => {
  read.mockResolvedValue({ ok: false, error: 'http_503' });
  await render(<CompassOnboardingCard />);
  await waitFor(() => expect(prefs).toHaveBeenCalled());
  expect(screen.queryByText(FIRST)).toBeNull();
});

async function answer() {
  await render(<CompassOnboardingCard />);
  await screen.findByText(FIRST);
  await fireEvent.press(screen.getByText('food'));
  await fireEvent.press(screen.getByText('Next'));
  await fireEvent.press(screen.getByText('Solo'));
  await fireEvent.press(screen.getByText('Next'));
}
const finish = () => fireEvent.press(screen.getByText(/finish|done|start/i));

it('O2 CONTROL: a newcomer gets the questions, and the answers are sent', async () => {
  await answer();
  await finish();
  await waitFor(() => expect(patchCompassSettings).toHaveBeenCalledWith({ onboarding_completed: true }));
  expect(save).toHaveBeenCalledWith({ interests: ['food'], travel_styles: ['solo'] });
  expect(alert).not.toHaveBeenCalled();
});

it('O3 answers that were not saved are told, and can be sent again', async () => {
  save.mockResolvedValueOnce({ ok: false, error: 'http_503' });
  await answer();
  await finish();
  await waitFor(() => expect(alert).toHaveBeenCalledWith('Not saved', expect.any(String)));
  expect(patchCompassSettings).not.toHaveBeenCalled();
  await finish();
  await waitFor(() => expect(patchCompassSettings).toHaveBeenCalledTimes(1));
  expect(save).toHaveBeenCalledTimes(2);
});

const STORED = { user_id: 'me', interests: ['beach', 'culture', 'art'], travel_styles: ['family', 'groups'], safety_preference: 'very_safe' };
const chosen = (name: string) => screen.getByRole('button', { name }).props.accessibilityState.selected;
const next = () => fireEvent.press(screen.getByText('Next'));

it('O4 keeps the stored answers of somebody whose city is not known', async () => {
  prefs.mockResolvedValue({ ok: true, data: STORED });
  await render(<CompassOnboardingCard />);
  await screen.findByText(FIRST);
  expect(['beach', 'culture', 'food'].map(chosen)).toEqual([true, true, false]);
  await fireEvent.press(screen.getByText('food'));
  await next();
  expect(['Solo', 'Groups', 'Both'].map(chosen)).toEqual([false, true, false]);
  await fireEvent.press(screen.getByText('Solo'));
  await next();
  await finish();
  await waitFor(() => expect(patchCompassSettings).toHaveBeenCalledWith({ onboarding_completed: true }));
  // "art" and "family" cannot be shown here, and stay. The safety setting was not touched, so it is not sent.
  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith({ interests: ['beach', 'culture', 'art', 'food'], travel_styles: ['family', 'solo'] });
});

it('O4 sends nothing when nothing was changed, and takes a stored answer back only when it was', async () => {
  prefs.mockResolvedValue({ ok: true, data: { ...STORED, safety_preference: 'strict' } });
  for (const change of [false, true]) {
    jest.mocked(patchCompassSettings).mockClear();
    const view = await render(<CompassOnboardingCard />);
    await screen.findByText(FIRST);
    if (change) await fireEvent.press(screen.getByText('beach'));
    await next();
    await next();
    const only = screen.getByRole('switch', { name: 'Verified users only' });
    expect(only.props.value).toBe(true);
    if (change) await fireEvent(only, 'valueChange', false);
    await finish();
    await waitFor(() => expect(patchCompassSettings).toHaveBeenCalledWith({ onboarding_completed: true }));
    expect(save.mock.calls).toEqual(change ? [[{ interests: ['culture', 'art'], safety_preference: 'standard' }]] : []);
    await view.unmount();
  }
});

it.each([
  ['a city that is not known', { current_city: null }, STORED.interests, true],
  ['a known city', { current_city: 'Da Nang' }, STORED.interests, false],
  ['a city that could not be read', { current_city: null, current_city_unavailable: true }, STORED.interests, false],
  ['no interests, and a city that could not be read', { current_city: null, current_city_unavailable: true }, [], true],
])('O5 %s', async (_what, city, interests, shown) => {
  settings.mockResolvedValue({ ok: true, data: { onboarding_completed: false, ...city } });
  prefs.mockResolvedValue({ ok: true, data: { user_id: 'me', interests } });
  await render(<CompassOnboardingCard />);
  await waitFor(() => expect(prefs).toHaveBeenCalled());
  expect(screen.queryByText(FIRST) !== null).toBe(shown);
});

it('O6 skipping the last question keeps the answers given before, and not the one that was skipped', async () => {
  await answer();
  await fireEvent(screen.getByRole('switch', { name: 'Verified users only' }), 'valueChange', true);
  await fireEvent.press(screen.getByText('Skip'));
  await waitFor(() => expect(patchCompassSettings).toHaveBeenCalledWith({ onboarding_completed: true }));
  expect(save).toHaveBeenCalledWith({ interests: ['food'], travel_styles: ['solo'] });
  expect(screen.queryByText('Safety preference')).toBeNull();
});

it('O6 skipping every question sends no answers', async () => {
  await render(<CompassOnboardingCard />);
  await screen.findByText(FIRST);
  for (let step = 0; step < 3; step += 1) await fireEvent.press(screen.getAllByText('Skip')[0]!);
  await waitFor(() => expect(patchCompassSettings).toHaveBeenCalledWith({ onboarding_completed: true }));
  expect(save).not.toHaveBeenCalled();
});
