/**
 * The page says what each location mode really does: what "Default" means in it, that "Trusted circle" shows the circle
 * nothing until the switch is on, and what the server said about a choice that it cannot store. The real screen, over the
 * answers of the server. That the words are the server's own rule is tested there (locationModeSurfaces.test.ts).
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { Alert } from 'react-native';
import LocationAvailabilityScreen from '../location.tsx';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn() }, useNavigation: () => ({ addListener: () => () => {} }),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../../src/lib/supabase.ts', () => ({ ...jest.requireActual('../../../../src/lib/supabase.ts'), isSupabaseConfigured: true }));
jest.mock('../../../../src/services/apiToken.ts', () => ({ ...jest.requireActual('../../../../src/services/apiToken.ts'), freshToken: async () => 'synthetic' }));
jest.mock('../../../../src/services/circle', () => ({
  ...jest.requireActual('../../../../src/services/circle'), getCircleSettings: jest.fn(async () => ({ ok: false })),
}));
jest.mock('../../../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../../../src/context/SessionContext'), useSession: () => ({ isAuthed: true, configured: true, userId: 'alice' }),
}));
// NOTE: intentionally exhaustive. Native inset hooks are not there in jest; these are all that SettingsUI uses.
jest.mock('../../../../src/hooks/useBottomInset', () => ({ PlainBottomFiller: () => null, useBottomInset: () => 0, useLayoverAwareBottomInset: () => 0 }));
// NOTE: intentional stub. A section of its own that reads the API.
jest.mock('../../../../src/components/map/MapPrivacySection.tsx', () => ({ MapPrivacySection: () => null }));
jest.mock('../../../../src/components/ui/KeyboardSafeView', () => {
  const R = require('react'), { View } = require('react-native');
  const Plain = ({ children }: { children: React.ReactNode }) => R.createElement(View, null, children);
  return { ...jest.requireActual('../../../../src/components/ui/KeyboardSafeView'), KeyboardSafeView: Plain, KeyboardSafeScrollView: Plain };
});

const prior = global.fetch;
const answer = (data: unknown, status = 200) => ({ ok: status < 300, status, json: async () => data });
let stored: Record<string, unknown>, patchReply: () => unknown;
const sent: unknown[] = [];
beforeEach(() => {
  sent.length = 0; patchReply = () => answer({ ok: true });
  global.fetch = jest.fn(async (url: any, init?: any) => {
    if (!String(url).endsWith('/api/me/location-preferences')) return answer({}, 404);
    if (!init?.method) return answer(stored);
    sent.push(JSON.parse(init.body));
    return patchReply();
  }) as any;
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(async () => { await cleanup(); global.fetch = prior; jest.restoreAllMocks(); });

const open = async (locationMode: string, more: object = {}) => { stored = { locationMode, sharingPaused: false, ...more }; await render(<LocationAvailabilityScreen />); await screen.findByText('Pause sharing'); };
const press = async (role: 'button' | 'radio', name: string | RegExp) => { await act(async () => { fireEvent.press(screen.getByRole(role, { name })); }); };
const rowText = (name: string) => screen.getByRole('button', { name }).props.accessibilityValue?.text;

// Without a choice for "Pulse posts" the composer decides for each post; no mode puts a limit on it, except where nothing is shown.
const EACH_POST = 'what you choose for each post', NO_PLACE = 'no place is shown on new posts';
const DEFAULTS: Array<[mode: string, pulse: string, discovery: string]> = [
  ['off', NO_PLACE, 'No location'],
  ['city_only', EACH_POST, 'City only'],
  ['nearby', EACH_POST, 'Neighborhood'],
  ['live_during_activity', EACH_POST, 'City only, Neighborhood during an activity'],
  ['trusted_circle_live', EACH_POST, 'No location'],
];
for (const [mode, pulse, discovery] of DEFAULTS) {
  it(`"Default" says what it does in the mode ${mode}, in the rows and in the sheets`, async () => {
    await open(mode);
    expect([rowText('Pulse posts'), rowText('Discovery')]).toEqual([`Default: ${pulse}`, `Default (${discovery})`]);
    await press('button', 'Pulse posts');
    expect(screen.getByRole('radio', { name: /^Default/ }).props.accessibilityLabel).toMatch(new RegExp(`^Default: ${pulse}`, 'i'));
    await press('button', 'Close');
    await press('button', 'Discovery');
    expect(screen.getByRole('radio', { name: /^Default/ }).props.accessibilityLabel).toContain(`: ${discovery}`);
  });
}

it('while sharing is paused or off, no place is on a new post, whatever was chosen for posts', async () => {
  await open('nearby', { sharingPaused: true });
  expect(rowText('Pulse posts')).toBe(`Default: ${NO_PLACE}`);
  await cleanup();
  for (const [mode, more] of [['nearby', { sharingPaused: true }], ['off', {}]] as const) {
    await open(mode, { ...more, pulseVisibility: 'venue_tagged' });
    expect(rowText('Pulse posts')).toBe('Venue tagged. Now no place is shown on new posts');
    await cleanup();
  }
  await open('trusted_circle_live', { pulseVisibility: 'venue_tagged' });
  expect(rowText('Pulse posts')).toBe('Venue tagged');
});

it('a choice for Discovery that the mode narrows is not shown as if it were in force', async () => {
  await open('trusted_circle_live', { discoveryVisibility: 'neighborhood' });
  expect(rowText('Discovery')).toBe('Neighborhood. Not shown in this location mode');
  await cleanup();
  await open('live_during_activity', { discoveryVisibility: 'neighborhood' });
  expect(rowText('Discovery')).toBe('Neighborhood during an activity, otherwise City only');
  await cleanup();
  await open('nearby', { discoveryVisibility: 'neighborhood' });
  expect(rowText('Discovery')).toBe('Neighborhood');
});

describe('Trusted circle', () => {
  const beside = () => screen.getByTestId('location-mode-circle-switch');
  it('says beside the mode that the circle sees nothing yet, and offers the switch there', async () => {
    await open('trusted_circle_live');
    expect(rowText('Trusted circle')).toMatch(/Only your trusted circle can see your approximate location, and only while sharing with them is on/);
    expect(beside().props.value).toBe(false);
    expect(screen.getByText("Off. Your circle doesn't see your location until you switch this on.")).toBeTruthy();
    await act(async () => { fireEvent(beside(), 'valueChange', true); });
    expect(sent).toEqual([{ trustedCircleShare: true }]);
    expect(beside().props.value).toBe(true);
    expect(screen.getByText('On. Your circle sees your approximate location.')).toBeTruthy();
    expect(screen.queryByText(/^Off\. Your circle/)).toBeNull();
  });
  it('does not say that the circle sees somebody who is hidden', async () => {
    for (const hidden of [{ sharingPaused: true }, { discoveryVisibility: 'no_location' }]) {
      await open('trusted_circle_live', { trustedCircleShare: true, ...hidden });
      expect(screen.queryByText(/^On\. Your circle/)).toBeNull();
      expect(screen.getByText("You're hidden now, so your circle sees nothing.")).toBeTruthy();
      await cleanup();
    }
  });
  it('is not offered beside another mode', async () => {
    await open('nearby');
    expect(screen.queryByTestId('location-mode-circle-switch')).toBeNull();
  });
});

it('Live during activity says what is seen outside of one, and that a meetup without a trip is none', async () => {
  await open('live_during_activity');
  expect(rowText('Live during activity')).toMatch(/only while a trip, event or meetup you joined is running\. Otherwise only your city\. A meetup that isn't part of a trip doesn't count\.$/);
});

describe('a choice that the server cannot store yet', () => {
  const SENTENCE = "This choice can't be saved yet. Nothing was changed.";
  for (const [row, was, now] of [['Pulse posts', `Default: ${EACH_POST}`, /^Venue tagged/], ['Discovery', 'Default (Neighborhood)', /^City only/]] as const) {
    it(`${row}: the server's sentence is shown, and the row goes back to what is stored`, async () => {
      patchReply = () => answer({ error: 'choice_not_available_yet', message: SENTENCE }, 409);
      await open('nearby');
      await press('button', row);
      await press('radio', now);
      expect(Alert.alert).toHaveBeenCalledWith('Save failed', SENTENCE);
      expect(rowText(row)).toBe(was);
    });
  }
  it('another failure still says to try again', async () => {
    patchReply = () => answer({ error: 'invalid_payload', message: 'Expected string, received number' }, 400);
    await open('nearby');
    await press('button', 'Pulse posts');
    await press('radio', /^City only/);
    expect(Alert.alert).toHaveBeenCalledWith('Save failed', 'Could not save preferences. Please try again.');
  });
});

it('Discovery offers map precision and hiding, independent of the place shown on posts', async () => {
  await open('nearby', { pulseVisibility: 'exact_hidden', discoveryVisibility: 'venue_tagged' });
  expect(rowText('Discovery')).toBe('Neighborhood');
  await press('button', 'Discovery');
  expect(screen.getByRole('radio', { name: /^Neighborhood/ }).props.accessibilityState.checked).toBe(true);
  expect(screen.queryByRole('radio', { name: /^Venue tagged/ })).toBeNull();
  await press('radio', /^No location/);
  expect(sent).toEqual([{ discoveryVisibility: 'no_location' }]);
  expect(rowText('Pulse posts')).toBe('Exact hidden');
  expect(rowText('Discovery')).toBe('No location');
  expect(screen.getByTestId('location-invisible-mode-notice')).toBeTruthy();
  await press('button', 'Discovery');
  await press('radio', /^Default/);
  expect(sent[1]).toEqual({ discoveryVisibility: null });
  expect(rowText('Discovery')).toBe('Default (Neighborhood)');
});

it('reads the stored Pulse limit again when the save reply was lost', async () => {
  await open('nearby', { pulseVisibility: 'no_location', discoveryVisibility: 'city_only' });
  patchReply = () => { stored.pulseVisibility = 'neighborhood'; throw new Error('reply lost'); };
  await press('button', 'Pulse posts');
  await press('radio', /^Neighborhood/);
  expect(sent).toEqual([{ pulseVisibility: 'neighborhood' }]);
  expect(rowText('Pulse posts')).toBe('Neighborhood');
  expect(rowText('Discovery')).toBe('City only');
  expect(Alert.alert).not.toHaveBeenCalled();
});
