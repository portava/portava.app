/**
 * The passport's "New Memory" sheet starts with the "Default memory visibility"
 * of the privacy page. It always started with Private, so a saved default was
 * never used, not even for the next memory.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { CreateMemoryModal } from '../MemoriesTab.tsx';
import { createPassportMemory, getPassportVisibilityPrefs } from '../../services/passportStamps.ts';

// NOTE: intentional stub, the real module needs native measurement.
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: only Modal and ActivityIndicator are replaced: their native animations leave unfinished work behind under Jest.
jest.mock('react-native', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const actual = jest.requireActual('react-native');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const R = require('react') as typeof import('react');
  // Stable reference — same function returned on every 'Modal' access so
  // React's reconciler never sees a type change and remounts the component.
  const MockModal = ({ children, visible }: { children: import('react').ReactNode; visible?: boolean }) =>
    visible ? R.createElement(actual.View as React.ComponentType, null, children) : null;
  // Safe stub — avoids the getter-with-Proxy-receiver issue described above.
  const MockActivityIndicator = () => null;
  return new Proxy(actual, {
    get(target, prop, receiver) {
      if (prop === 'Modal') return MockModal;
      if (prop === 'ActivityIndicator') return MockActivityIndicator;
      return Reflect.get(target, prop, receiver);
    },
  });
});
// NOTE: intentionally exhaustive, the real functions call the server.
jest.mock('../../services/passportStamps', () => ({ createPassportMemory: jest.fn(), updatePassportMemory: jest.fn(), getPassportVisibilityPrefs: jest.fn() }));
// NOTE: intentionally exhaustive, uploads reach the network.
jest.mock('../../services/media', () => ({ uploadMedia: jest.fn() }));
// NOTE: intentional stub, native keyboard measurement.
jest.mock('../ui/KeyboardSafeView', () => {
  const ReactActual = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return {
    KeyboardSafeView: ({ children }: { children: unknown }) =>
      ReactActual.createElement(View, null, children),
  };
});
// NOTE: intentional stub, a native picker that these cases never open.
jest.mock('expo-image-picker', () => ({}));
// NOTE: intentional stub, native video.
jest.mock('../ui/SharedVideoPlayer', () => ({ SharedVideoPlayer: () => null }));
// NOTE: intentional stub, native images.
jest.mock('../ui/VideoThumbnail.tsx', () => ({ VideoThumbnail: () => null }));
// NOTE: intentional stub, the sheet of the native picker.
jest.mock('../ui/MediaSourceSheet', () => ({ MediaSourceSheet: () => null }));
// NOTE: intentional stub, it reaches the network.
jest.mock('../SaveButton', () => ({ SaveButton: () => null }));

const prefs = getPassportVisibilityPrefs as jest.Mock, create = createPassportMemory as jest.Mock;
const saved = (defaultMemoryVisibility: string) => ({ ok: true, data: { defaultMemoryVisibility } });
const LABELS = { public: 'Public', circle_only: 'Circle', trip_crew: 'Crew', private: 'Private' };
const chosen = () => Object.values(LABELS).filter((name) => screen.getByRole('button', { name }).props.accessibilityState.selected);
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 20)); });
const sheet = (visible = true) => <CreateMemoryModal visible={visible} onClose={jest.fn()} onCreated={jest.fn()} />;
async function save() {
  await fireEvent.changeText(screen.getByLabelText('Title'), 'Lanterns');
  await fireEvent.press(screen.getByText('Save Memory'));
  await settle();
}
beforeEach(() => { prefs.mockReset(); create.mockReset().mockResolvedValue({ ok: true, data: { id: 'm1' } }); });

it.each(Object.entries(LABELS))('a saved default of %s starts the sheet with it and is sent', async (word, name) => {
  prefs.mockResolvedValue(saved(word));
  await render(sheet()); await settle();
  expect(chosen()).toEqual([name]);
  await save();
  expect(create.mock.calls[0][0].visibility).toBe(word);
});

it('starts the next memory with the default too, and not with the last choice', async () => {
  prefs.mockResolvedValue(saved('circle_only'));
  const ui = await render(sheet()); await settle();
  await fireEvent.press(screen.getByRole('button', { name: 'Public' }));
  await save();
  expect(create.mock.calls[0][0].visibility).toBe('public');
  prefs.mockResolvedValue(saved('trip_crew')); // changed in the meantime
  await ui.rerender(sheet(false));
  await ui.rerender(sheet()); await settle();
  expect(chosen()).toEqual(['Crew']);
});

it('reads nothing while the sheet is closed', async () => {
  await render(sheet(false)); await settle();
  expect(prefs).not.toHaveBeenCalled();
});

it('is private when the setting cannot be read', async () => {
  for (const failed of [() => prefs.mockResolvedValue({ ok: false, message: 'down' }), () => prefs.mockRejectedValue(new Error('offline')), () => prefs.mockResolvedValue(saved('everybody'))]) {
    failed();
    const ui = await render(sheet()); await settle();
    expect(chosen()).toEqual(['Private']);
    await ui.unmount();
  }
});

it('a setting that arrives late replaces neither a choice nor what was sent', async () => {
  let arrive!: (value: unknown) => void;
  prefs.mockReturnValue(new Promise((done) => { arrive = done; }));
  const ui = await render(sheet());
  await fireEvent.press(screen.getByRole('button', { name: 'Private' }));
  await act(async () => { arrive(saved('public')); });
  expect(chosen()).toEqual(['Private']);
  await ui.unmount();

  prefs.mockReturnValue(new Promise((done) => { arrive = done; }));
  create.mockResolvedValue({ ok: false, message: 'down' });
  await render(sheet());
  await save();
  await act(async () => { arrive(saved('public')); });
  await waitFor(() => expect(chosen()).toEqual(['Private']));
  await save();
  expect(create.mock.calls.map(([sent]) => sent.visibility)).toEqual(['private', 'private']);
});
