/** A gem report that did not arrive is told to the person, and what was chosen and written stays for another try. */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import GemDetailScreen from '../../../app/gems/[id].tsx';
import { reportGem } from '../../services/hiddenGems.ts';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }), useLocalSearchParams: () => ({ id: 'gem-1' }),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — the icon fonts are native.
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
// NOTE: intentionally exhaustive — no location is asked for here.
jest.mock('expo-location', () => ({}));
jest.mock('../../hooks/useNavBarCollapse', () => ({ ...jest.requireActual('../../hooks/useNavBarCollapse'), NavBarFiller: () => null, useNavBarScrollHandler: () => () => {} }));
jest.mock('../../context/SessionContext', () => ({ ...jest.requireActual('../../context/SessionContext'), useSession: () => ({ isAuthed: true, loading: false }) }));
// NOTE: intentionally exhaustive stubs — these load native modules, and none of them is part of a report.
jest.mock('../RouteBuilderSheet', () => ({ RouteBuilderSheet: () => null }));
jest.mock('../discovery/TripWishlistPicker', () => ({ TripWishlistPicker: () => null }));
jest.mock('../ReviewsSection', () => ({ ReviewsSection: () => null }));
jest.mock('../discovery/GemMapPreview', () => ({ GemMapPreview: () => null }));
const mockGem = {
  id: 'gem-1', name: 'Hidden Cove', category: 'nature', neighborhood: null, city: 'Split', country: 'Croatia', coordsPrecision: 'exact', lat: 43.5, lng: 16.4,
  sensitivityLevel: 'public', verificationLevel: 'community', vibeTags: [], saveCount: 5, description: null, priceRange: null, bestTimeToGo: null,
  layoverSafe: false, minimumLayoverMinutes: null, safetyNotes: null, localEtiquette: null,
};
// The report itself is the real hook; only the gem is given.
jest.mock('../../hooks/useHiddenGems', () => ({
  ...jest.requireActual('../../hooks/useHiddenGems'),
  useGemDetail: () => ({ gem: mockGem, savedByMe: false, guideProfile: null, loading: false, error: null, refresh: jest.fn(), refreshQuietly: jest.fn(), toggleSave: jest.fn() }),
}));
jest.mock('../../services/hiddenGems', () => ({ ...jest.requireActual('../../services/hiddenGems'), reportGem: jest.fn() }));

const mockReport = jest.mocked(reportGem);
let said: jest.SpyInstance;
beforeEach(() => { mockReport.mockReset(); said = jest.spyOn(Alert, 'alert').mockImplementation(() => {}); });
afterEach(() => { said.mockRestore(); });

const submit = () => screen.getByRole('button', { name: 'Submit Report' });
async function write() {
  await render(<GemDetailScreen />);
  await fireEvent.press(screen.getByRole('button', { name: 'Report' }));
  await fireEvent.press(screen.getByRole('radio', { name: 'Safety concern' }));
  await fireEvent.changeText(screen.getByLabelText('Additional notes (optional)'), 'Loose rocks');
}

it.each([
  ['no answer came', new TypeError('Network request failed'), 'Check your connection and try again.'],
  ['the server failed', Object.assign(new Error('relation "gem_reports" does not exist'), { status: 500, code: 'db_error' }), 'Please try again.'],
  ['the server gave a reason', Object.assign(new Error('Please try again shortly.'), { status: 503, code: 'degraded_unavailable' }), 'Please try again shortly.'],
])('says so when %s, and sends the same report on the next press', async (_what, error, words) => {
  mockReport.mockRejectedValueOnce(error).mockResolvedValueOnce({ ok: true, alreadyReported: false });
  await write();
  await fireEvent.press(submit());
  expect(said.mock.calls.map(([title, message]) => [title, message])).toEqual([['Could not send this report', words]]);
  expect(screen.queryByText('Report Submitted')).toBeNull();
  expect(screen.getByRole('radio', { name: 'Safety concern', checked: true })).toBeTruthy();
  expect(screen.getByDisplayValue('Loose rocks')).toBeTruthy();
  expect(submit()).toBeEnabled();
  await fireEvent.press(submit());
  expect(await screen.findByText('Report Submitted')).toBeTruthy();
  expect(mockReport.mock.calls).toEqual([['gem-1', 'unsafe', 'Loose rocks'], ['gem-1', 'unsafe', 'Loose rocks']]);
  expect(said).toHaveBeenCalledTimes(1);
});

it('also says so when the sheet was closed before the answer', async () => {
  let fail!: (error: Error) => void;
  mockReport.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
  await write();
  await act(async () => { void fireEvent.press(submit()); });
  await fireEvent.press(screen.getByRole('button', { name: 'Close report' }));
  const question = said.mock.calls.at(-1)!;
  expect(question[0]).toBe('Stop writing?');
  await act(async () => { question[2].find((b: { text: string }) => b.text === 'Stop').onPress(); });
  expect(screen.queryByText('Report this Gem')).toBeNull();
  await act(async () => { fail(new TypeError('Network request failed')); });
  expect(said.mock.calls.at(-1)![0]).toBe('Could not send this report');
});
