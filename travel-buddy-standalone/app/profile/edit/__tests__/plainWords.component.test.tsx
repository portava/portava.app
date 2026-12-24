/** What a person reads when the server refuses or does not answer: a sentence of the page, never a code. */
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react-native';
import CallingSettingsScreen from '../calling';
import YourReportsScreen from '../reports';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
const mockCalls = jest.fn(), mockReports = jest.fn();
jest.mock('../../../../src/services/callPreferences', () => ({ ...jest.requireActual('../../../../src/services/callPreferences'), getCallPreferences: () => mockCalls() }));
jest.mock('../../../../src/services/moderation', () => ({ ...jest.requireActual('../../../../src/services/moderation'), getMyModerationReports: () => mockReports() }));

it.each([
  ['a code of the server', 'feature_disabled', 'Could not load calling settings.'],
  ['a status', 'API 404', 'Could not load calling settings.'],
  ['no answer', 'Network request failed', 'Could not load calling settings. Check your connection.'],
  ["CONTROL: the server's own sentence", 'Calling is not open in your country yet.', 'Calling is not open in your country yet.'],
])('Calling: %s', async (_what, error, said) => {
  mockCalls.mockResolvedValue({ ok: false, error });
  await render(<CallingSettingsScreen />);
  expect(await screen.findByText(said)).toBeTruthy();
  if (said !== error) expect(screen.queryByText(new RegExp(error))).toBeNull();
});

it.each([['HTTP 404'], ['Load failed']])('Your reports: "%s" is not shown, and not taken for "no reports"', async (error) => {
  mockReports.mockResolvedValue({ ok: false, error, message: error });
  await render(<YourReportsScreen />);
  await waitFor(() => expect(screen.getByText(/could not|couldn[’']t/i)).toBeTruthy());
  expect(screen.queryByText(new RegExp(error))).toBeNull();
  expect(screen.queryByText(/No reports submitted/)).toBeNull();
});
