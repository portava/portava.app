/**
 * Adding a passport on an iPhone: the list of countries and the expiry date have to come up over the open form, the
 * country has to arrive in it, and the page has to take touches once the form has closed itself after saving.
 *
 * The page is the real one. Played are the stored passports and the phone itself (iphoneSheets.tsx).
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { addPassport } from '../../services/entryRequirements.ts';
import PassportManagerScreen from '../../../app/profile/edit/passports.tsx';
import { MOVE_MS, phone, wait } from './iphoneSheets.tsx';

// NOTE: intentional stub — sheets as an iPhone shows them.
jest.mock('react-native/Libraries/Modal/Modal', () => ({ __esModule: true, default: require('./iphoneSheets.tsx').IphoneModal }));
// NOTE: intentionally exhaustive — react-native-safe-area-context needs a native provider.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('../../hooks/useNavBarCollapse', () => ({ ...jest.requireActual('../../hooks/useNavBarCollapse'), NavBarFiller: () => null, useNavBarScrollHandler: () => () => {} }));
jest.mock('../../services/entryRequirements.ts', () => ({ ...jest.requireActual('../../services/entryRequirements.ts'), readMyPassports: async () => ({ ok: true, data: [] }), addPassport: jest.fn() }));

const pressId = (id: string) => act(async () => { fireEvent.press(screen.getByTestId(id)); });
const pressLabel = (label: string) => act(async () => { fireEvent.press(screen.getByLabelText(label)); });
/** Only what is drawn in a sheet that is really on the screen is found. */
const countries = () => screen.queryByTestId('country-search-input') !== null;
const calendar = () => screen.queryByText('Done') !== null;
let saved: () => void;

beforeEach(async () => {
  jest.useFakeTimers();
  phone.reset();
  jest.mocked(addPassport).mockReset().mockImplementation((() => new Promise(resolve => { saved = () => resolve({ id: 'pp', issuingCountry: 'PH', label: '', expiryDate: null, isPrimary: true }); })) as never);
  await render(<PassportManagerScreen />);
  await wait(100);
  await pressId('add-passport-btn');
  await wait(MOVE_MS + 50);
  await pressId('country-picker-btn');
  await wait(MOVE_MS + 50);
});
async function choose() {
  await act(async () => { fireEvent.changeText(screen.getByTestId('country-search-input'), 'Phil'); });
  await pressId('country-option-PH');
  await wait(MOVE_MS + 50);
}
afterEach(async () => {
  await cleanup();
  await jest.runOnlyPendingTimersAsync();
  jest.useRealTimers();
});

it('the country list comes up over the form, and the chosen country is saved', async () => {
  expect(countries()).toBe(true);
  await choose();
  expect([countries(), screen.queryByText('Philippines') !== null]).toEqual([false, true]);
  await pressId('passport-form-save-btn');
  expect(jest.mocked(addPassport).mock.calls).toEqual([[expect.objectContaining({ issuingCountry: 'PH' })]]);
});

// Each press in a case of its own: a list that has come up already would hide what the second one does.
describe.each([
  ['the country list', () => pressId('country-picker-btn')], ['the expiry date', () => pressLabel('Expiry date: Select expiry date')],
] as const)('%s rests', (_name, ask) => {
  it.each([
    ['while the form is saved', 'saving'],
    ['after that, until the form has closed', 'saved'], // it says "Saved" and closes a moment later
  ] as const)('%s', async (_when, when) => {
    await choose();
    await pressId('passport-form-save-btn');
    if (when === 'saving') await ask();
    await wait(200);
    await act(async () => { saved(); });
    await wait(400);
    if (when === 'saved') await ask();
    await wait(4 * MOVE_MS);
    expect([countries(), calendar(), phone.page.up?.state ?? 'none', phone.frozen]).toEqual([false, false, 'none', false]);
  });
});

it('asks before a chosen country is dropped, and not when nothing was chosen', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await choose();
  await pressLabel('Close');
  expect(alert.mock.calls.map(([title]) => title)).toEqual(['Discard your changes?']);
  expect(phone.page.up?.state).toBe('open');
  await act(async () => { alert.mock.calls[0]![2]!.find((b) => b.text === 'Discard')!.onPress!(); });
  await wait(2 * MOVE_MS);
  await pressId('add-passport-btn');
  await wait(MOVE_MS + 50);
  await pressLabel('Close');
  await wait(2 * MOVE_MS);
  expect([alert.mock.calls.length, phone.page.up?.state ?? 'none']).toEqual([1, 'none']);
  alert.mockRestore();
});

it('the expiry date comes up over the form', async () => {
  await choose();
  await pressLabel('Expiry date: Select expiry date');
  await wait(MOVE_MS + 50);
  expect(calendar()).toBe(true);
});
