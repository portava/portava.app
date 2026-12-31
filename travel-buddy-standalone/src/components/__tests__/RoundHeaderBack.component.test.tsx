/** The way back in the system's title bar: the phone's own one on a phone, the round one of every page in a browser. */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { Platform, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { headerBack } from '../RoundHeaderBack.tsx';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { ...jest.requireActual('expo-router').router, canGoBack: jest.fn(), back: jest.fn(), replace: jest.fn() },
}));

const OS = Platform.OS;
afterEach(() => { Platform.OS = OS; jest.clearAllMocks(); });
const backs = async (canGoBack: boolean) => {
  await render(<>{headerBack('/(tabs)/media')({ canGoBack })}</>);
  return screen.queryAllByRole('button', { name: 'Back' });
};

it('a phone draws its own while a page lies below, and gets ours when it draws none', async () => {
  expect(await backs(true)).toHaveLength(0);
  expect(await backs(false)).toHaveLength(1);
});

it('a browser always gets exactly one, round and large enough for a finger, and it leads somewhere', async () => {
  Platform.OS = 'web';
  (router.canGoBack as jest.Mock).mockReturnValueOnce(true).mockReturnValueOnce(false);
  const [back, more] = await backs(true);
  expect(more).toBeUndefined();
  const { width, height, borderRadius } = StyleSheet.flatten(back!.props.style);
  expect([width, height, borderRadius]).toEqual([44, 44, 22]);
  await fireEvent.press(back!);
  expect(router.back).toHaveBeenCalledTimes(1);
  await fireEvent.press(back!);
  expect(router.replace).toHaveBeenCalledWith('/(tabs)/media');
});
