/**
 * The first questions of Compass, when it is not known whether they were answered before.
 *
 * A failed read looked like a newcomer. Somebody who had answered long ago got the card, and
 * finishing it replaced their interests and set their safety setting back to the standard.
 *
 *   O1  an unread setting or preference: no card
 *   O2  CONTROL: a newcomer gets it, and the answers are sent
 *   O3  answers that were not saved are told, and the card stays with them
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
  expect(save).toHaveBeenCalledWith({ interests: ['food'], travel_styles: ['solo'], safety_preference: 'standard' });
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
