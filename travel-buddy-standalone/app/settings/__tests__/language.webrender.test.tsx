/** The language screen in a browser, where react-native-web leaves out what a phone does by itself. */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Alert } from 'react-native';
import LanguageScreen from '../language';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../../src/context/SessionContext'),
  useSession: () => ({ isAuthed: false }),
}));

let root: Root;
const rows = () => Array.from(document.querySelectorAll<HTMLElement>('[role="radio"]'));
const press = (row: HTMLElement, key: string) => act(async () => {
  for (const type of ['keydown', 'keyup']) row.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true }));
});

beforeEach(async () => {
  localStorage.setItem('portava-language.json', JSON.stringify({ choice: 'en', restartedInto: null }));
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => { root.render(<LanguageScreen />); });
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  document.body.innerHTML = '';
  localStorage.clear();
  jest.restoreAllMocks();
});

it('tells a screen reader which language is chosen', () => {
  expect(rows().map((row) => row.getAttribute('aria-checked'))).toEqual(['false', 'true', ...Array(9).fill('false')]); // the phone's language, English, and the nine others
});

it.each([' ', 'Enter'])('asks once when a language is picked with the key "%s"', async (key) => {
  await press(rows()[2], key);
  expect(jest.mocked(Alert.alert).mock.calls.map(([title]) => title)).toEqual(['Change to Tiếng Việt?']);
});

it('shows to its end that nobody has checked a translation, however large the letters are', () => {
  const note = Array.from(rows()[2].querySelectorAll<HTMLElement>('*')).find((one) => one.children.length === 0 && one.textContent!.startsWith('Translated by a machine'))!;
  expect([note.style.webkitLineClamp ?? '', getComputedStyle(note).textOverflow]).toEqual(['', '']);
});
