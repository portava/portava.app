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
 *   O7  what was chosen elsewhere while the card was open stays
 *   O8  the answers go to the account they were read for, or nowhere
 *   O9  a second press while the answers are being saved sends nothing more
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { Alert } from 'react-native';
import { router } from 'expo-router';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { CompassOnboardingCard } from '../CompassOnboardingCard.tsx';
import {
  fetchCompassPreferences, fetchCompassSettings, patchCompassPreferences, patchCompassSettings, postCompassAnalyticsEvent,
} from '../../../services/compass.ts';

// NOTE: intentionally exhaustive; the card only leaves for the preferences page.
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('../../../services/compass.ts', () => ({
  ...jest.requireActual('../../../services/compass.ts'),
  fetchCompassSettings: jest.fn(), fetchCompassPreferences: jest.fn(),
  patchCompassSettings: jest.fn(async () => ({ ok: true })), patchCompassPreferences: jest.fn(),
  postCompassAnalyticsEvent: jest.fn(async () => {}),
}));

type Login = { ownerId: string; isCurrent: () => boolean };
let mockLogin: Login | null;
jest.mock('../../../services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../../services/messagingOwnerRequest.ts'),
  captureMessagingLogin: () => mockLogin,
}));
/** Signs somebody in; the login before it ends. */
const signIn = (ownerId: string): Login => {
  const login: Login = { ownerId, isCurrent: () => mockLogin === login };
  mockLogin = login;
  return login;
};

const settings = fetchCompassSettings as jest.Mock;
const prefs = fetchCompassPreferences as jest.Mock;
const save = patchCompassPreferences as jest.Mock;
const FIRST = 'What interests you?';
let alert: jest.SpyInstance;
let me: Login;
const DONE = () => [{ onboarding_completed: true }, me] as const;
const counted = () => jest.mocked(postCompassAnalyticsEvent).mock.calls.map(([event, login]) => [event.event_name, login]);
beforeEach(() => {
  jest.clearAllMocks();
  me = signIn('me');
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

it('every step is left by buttons, and those that wait for the save say so', async () => {
  const named = (names: string[]) => names.forEach((name) => expect(screen.getAllByRole('button', { name })).not.toHaveLength(0));
  await render(<CompassOnboardingCard />);
  await screen.findByText(FIRST);
  named(['Not now']);
  // one way to skip, and "Next" waits for an answer: the two buttons side by side both said "Skip"
  expect(screen.getAllByRole('button', { name: 'Skip' })).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Next' }).props.accessibilityState).toMatchObject({ disabled: true });
  await fireEvent.press(screen.getByText('food'));
  named(['Skip', 'Next']);
  await fireEvent.press(screen.getByRole('button', { name: 'Next' }));
  named(['Back']);
  expect(screen.getAllByRole('button', { name: 'Skip' })).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Next' }).props.accessibilityState).toMatchObject({ disabled: true });
  await fireEvent.press(screen.getByText('Solo'));
  await fireEvent.press(screen.getByRole('button', { name: 'Next' }));
  named(['Back', 'Skip', 'Not now', 'Done']);

  save.mockReturnValue(new Promise(() => {}));
  await act(async () => { void fireEvent.press(screen.getByRole('button', { name: 'Skip' })); });
  for (const name of ['Skip', 'Not now']) {
    expect(screen.getByRole('button', { name }).props.accessibilityState).toMatchObject({ disabled: true });
  }
});

it('O2 CONTROL: a newcomer gets the questions, and the answers are sent', async () => {
  await answer();
  await finish();
  await waitFor(() => expect(patchCompassSettings).toHaveBeenCalledWith(...DONE()));
  expect(save).toHaveBeenCalledWith({ list_changes: { interests: { add: ['food'], remove: [] }, travel_styles: { add: ['solo'], remove: ['group'] } } }, me);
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

const STORED = { user_id: 'me', interests: ['beach', 'culture', 'art'], travel_styles: ['family', 'group'], safety_preference: 'very_safe' };
const chosen = (name: string) => screen.getByRole('button', { name }).props.accessibilityState.selected;
const next = () => fireEvent.press(screen.getByText('Next'));

it('O2 "Both" is saved as the two chips of the preferences page, and shown again as "Both"', async () => {
  prefs.mockResolvedValue({ ok: true, data: { user_id: 'me', travel_styles: ['solo'] } });
  const view = await render(<CompassOnboardingCard />);
  await screen.findByText(FIRST);
  await fireEvent.press(screen.getByText('food'));
  await next();
  await fireEvent.press(screen.getByText('Both'));
  await next();
  await finish();
  await waitFor(() => expect(save).toHaveBeenCalledWith({ list_changes: { interests: { add: ['food'], remove: [] }, travel_styles: { add: ['solo', 'group'], remove: [] } } }, me));
  await view.unmount();
  prefs.mockResolvedValue({ ok: true, data: { user_id: 'me', travel_styles: ['solo', 'group'] } });
  await render(<CompassOnboardingCard />);
  await screen.findByText(FIRST);
  await fireEvent.press(screen.getAllByText('Skip')[0]!);
  expect(screen.getByRole('button', { name: 'Both' }).props.accessibilityState.selected).toBe(true);
});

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
  await waitFor(() => expect(patchCompassSettings).toHaveBeenCalledWith(...DONE()));
  // "art" and "family" cannot be shown here, and stay. The safety setting was not touched, so it is not sent.
  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith({ list_changes: { interests: { add: ['food'], remove: [] }, travel_styles: { add: ['solo'], remove: ['group'] } } }, me);
});

it('O4 sends nothing when nothing was changed, and takes a stored answer back only when it was', async () => {
  prefs.mockResolvedValue({ ok: true, data: { ...STORED, safety_preference: 'standard', verified_users_only: true } });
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
    await waitFor(() => expect(patchCompassSettings).toHaveBeenCalledWith(...DONE()));
    expect(save.mock.calls).toEqual(change ? [[{ list_changes: { interests: { add: [], remove: ['beach'] } }, verified_users_only: false }, me]] : []);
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
  await waitFor(() => expect(patchCompassSettings).toHaveBeenCalledWith(...DONE()));
  expect(save).toHaveBeenCalledWith({ list_changes: { interests: { add: ['food'], remove: [] }, travel_styles: { add: ['solo'], remove: ['group'] } } }, me);
  expect(screen.queryByText('Safety preference')).toBeNull();
  // The answers before it were kept, so the questions were answered and not skipped.
  expect(counted()).toEqual([['compass_onboarding_completed', me]]);
});

it('O6 skipping every question sends no answers', async () => {
  await render(<CompassOnboardingCard />);
  await screen.findByText(FIRST);
  for (let step = 0; step < 3; step += 1) await fireEvent.press(screen.getAllByText('Skip')[0]!);
  await waitFor(() => expect(patchCompassSettings).toHaveBeenCalledWith(...DONE()));
  expect(save).not.toHaveBeenCalled();
  expect(counted()).toEqual([['compass_onboarding_skipped', me]]);
});

/** Opens the card with the stored answers, chooses "food" and "Solo", and stops at the last question. */
async function answerWithStored() {
  prefs.mockResolvedValue({ ok: true, data: STORED });
  await render(<CompassOnboardingCard />);
  await screen.findByText(FIRST);
  await fireEvent.press(screen.getByText('food'));
  await fireEvent.press(screen.getByText('beach'));
  await next();
  await fireEvent.press(screen.getByText('Solo'));
  await next();
}

it('O7 what was chosen on the preferences page while the card was open stays', async () => {
  await answerWithStored();
  // "nature" and "couple" were added there, "art" was taken away, and only verified people were asked for.
  prefs.mockResolvedValue({ ok: true, data: { user_id: 'me', interests: ['beach', 'culture', 'nature'], travel_styles: ['family', 'couple', 'group'], safety_preference: 'strict' } });
  await finish();
  await waitFor(() => expect(patchCompassSettings).toHaveBeenCalledWith(...DONE()));
  // Only what was tapped here is sent, so nothing of it is overwritten.
  expect(save.mock.calls).toEqual([[{ list_changes: { interests: { add: ['food'], remove: ['beach'] }, travel_styles: { add: ['solo'], remove: ['group'] } } }, me]]);
});

it('O7 "Verified users only" is its own choice, and shows as chosen when the card comes again', async () => {
  await answer();
  await fireEvent(screen.getByRole('switch', { name: 'Verified users only' }), 'valueChange', true);
  await finish();
  await waitFor(() => expect(patchCompassSettings).toHaveBeenCalledWith(...DONE()));
  expect(save.mock.calls[0]![0].verified_users_only).toBe(true);
  expect(save.mock.calls[0]![0]).not.toHaveProperty('safety_preference');
});

it('O7 the old answer of this card, now "Very safe only", is shown and not loosened here', async () => {
  prefs.mockResolvedValue({ ok: true, data: STORED });
  await render(<CompassOnboardingCard />);
  await screen.findByText(FIRST);
  await next();
  await next();
  const only = screen.getByRole('switch', { name: 'Verified users only' });
  expect([only.props.value, only.props.disabled ?? only.props.accessibilityState?.disabled]).toEqual([true, true]);
  expect(screen.getByText(/Included in your safety preference/)).toBeTruthy();
  await finish();
  await waitFor(() => expect(patchCompassSettings).toHaveBeenCalledWith(...DONE()));
  expect(save).not.toHaveBeenCalled();
});

it.each(['Done', 'Skip', 'Not now'])('O8 "%s" sends nothing of one account to another', async (button) => {
  await answerWithStored();
  prefs.mockClear();
  signIn('somebody-else');
  await fireEvent.press(screen.getByText(button));
  for (const request of [prefs, save, patchCompassSettings, postCompassAnalyticsEvent]) expect(request).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();
  expect(alert).not.toHaveBeenCalled();
});

it('O8 the login changes while the answers are being saved: the next account reads nothing of it', async () => {
  await answerWithStored();
  let refuse!: (answer: unknown) => void;
  save.mockReturnValueOnce(new Promise((resolve) => { refuse = resolve; }));
  await act(async () => { void finish(); }); // not waited for: the answer is still to come
  expect(save).toHaveBeenCalledTimes(1);
  signIn('somebody-else');
  await act(async () => { refuse({ ok: false, error: 'network_error' }); });
  expect(alert).not.toHaveBeenCalled();
  expect(patchCompassSettings).not.toHaveBeenCalled();
});

it('O8 the login changes after the answers were saved: the next account stays where it is', async () => {
  await answerWithStored();
  let answered!: (answer: unknown) => void;
  jest.mocked(patchCompassSettings).mockReturnValueOnce(new Promise((resolve) => { answered = resolve as never; }));
  await act(async () => { void finish(); });
  expect(patchCompassSettings).toHaveBeenCalledWith(...DONE());
  signIn('somebody-else');
  await act(async () => { answered({ ok: true }); });
  expect(router.push).not.toHaveBeenCalled();
});

it('O8 the same person may have signed in again meanwhile', async () => {
  await answerWithStored();
  me = signIn('me');
  await finish();
  await waitFor(() => expect(patchCompassSettings).toHaveBeenCalledWith(...DONE()));
  expect(save).toHaveBeenCalledWith({ list_changes: { interests: { add: ['food'], remove: ['beach'] }, travel_styles: { add: ['solo'], remove: ['group'] } } }, me);
  await waitFor(() => expect(router.push).toHaveBeenCalledWith('/compass-preferences'));
});

it('O8 asks for nothing while nobody is known to be signed in', async () => {
  mockLogin = null;
  await render(<CompassOnboardingCard />);
  expect(settings).not.toHaveBeenCalled();
  expect(prefs).not.toHaveBeenCalled();
  expect(screen.queryByText(FIRST)).toBeNull();
});

it.each(['Done', 'Skip'])('O9 "%s" pressed twice saves the answers once', async (button) => {
  await answerWithStored();
  let answered!: (answer: unknown) => void;
  save.mockReturnValue(new Promise((resolve) => { answered = resolve; }));
  const pressed = button === 'Done' ? screen.getByRole('button', { name: 'Done' }) : screen.getByText(button);
  for (let time = 0; time < 2; time += 1) await act(async () => { void fireEvent.press(pressed); });
  await act(async () => { void fireEvent.press(screen.getByText('Not now')); });
  expect(patchCompassSettings).not.toHaveBeenCalled();
  await act(async () => { answered({ ok: true }); });
  await waitFor(() => expect(patchCompassSettings).toHaveBeenCalledWith(...DONE()));
  expect(save).toHaveBeenCalledTimes(1);
  expect(patchCompassSettings).toHaveBeenCalledTimes(1);
  expect(counted()).toEqual([['compass_onboarding_completed', me]]);
});
