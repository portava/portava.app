import React from 'react';
import { AppState, Platform, Text, type AppStateStatus } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { moveAccessibilityFocusTo } from '../../../platform/input-assistance/components/a11yFocus.ts';
import { FullscreenPhoto } from '../FullscreenPhoto.tsx';

const mockModal = jest.fn();
const mockModalUnmount = jest.fn();
// NOTE: like UIKit, a Modal that has unmounted cannot report its dismissal.
jest.mock('react-native', () => {
  const rn = jest.requireActual('react-native');
  const MockModal = (props: any) => {
    const React = require('react');
    mockModal(props);
    React.useEffect(() => () => { mockModalUnmount(); }, []);
    return props.visible ? React.createElement(rn.View, null, props.children) : null;
  };
  return new Proxy(rn, { get(target, property, receiver) {
    return property === 'Modal' ? MockModal : Reflect.get(target, property, receiver);
  } });
});
// NOTE: replace only the native focus bridge.
jest.mock('../../../platform/input-assistance/components/a11yFocus.ts', () => ({
  ...jest.requireActual('../../../platform/input-assistance/components/a11yFocus.ts'),
  moveAccessibilityFocusTo: jest.fn(() => true),
}));

const native = Platform.OS;
const photo = () => <FullscreenPhoto uri="https://example.com/a.jpg"><Text>Thumbnail</Text></FullscreenPhoto>;
async function dismissed() {
  expect(moveAccessibilityFocusTo).not.toHaveBeenCalled();
  // Android waits for its window to settle; iOS reports the dismissal.
  if (Platform.OS !== 'ios') { await act(async () => { jest.advanceTimersByTime(5000); }); return; }
  expect(mockModalUnmount).not.toHaveBeenCalled();
  await act(async () => { const { onDismiss } = mockModal.mock.lastCall![0]; onDismiss?.(); onDismiss?.(); });
}
beforeEach(() => { jest.useFakeTimers(); jest.clearAllMocks(); });
afterEach(async () => { await cleanup(); jest.restoreAllMocks(); Platform.OS = native; jest.useRealTimers(); });

it('does not mount a native modal for a photo that has not been opened', async () => {
  await render(photo());
  expect(mockModal).not.toHaveBeenCalled();
});

const exits: [string, () => Promise<unknown> | unknown][] = [
  ['close button', () => fireEvent.press(screen.getByLabelText('Close full-screen photo'))],
  ['screen reader escape', () => fireEvent(screen.getByTestId('fullscreen-photo-root'), 'accessibilityEscape')],
  ['system back', () => act(async () => { mockModal.mock.lastCall![0].onRequestClose(); })],
];
describe.each(['ios', 'android'] as const)('full-screen photo on %s', os => {
  it.each(exits)('returns focus to the photo once after the %s and can reopen', async (_name, exit) => {
    Platform.OS = os;
    await render(photo());
    for (let round = 0; round < 2; round++) {
      (moveAccessibilityFocusTo as jest.Mock).mockClear();
      await fireEvent.press(screen.getByLabelText('View photo full screen'));
      await exit();
      expect(screen.queryByTestId('fullscreen-photo-canvas')).toBeNull();
      await dismissed();
      expect(moveAccessibilityFocusTo).toHaveBeenCalledTimes(1);
      expect((moveAccessibilityFocusTo as jest.Mock).mock.calls[0][0]).toBeTruthy();
    }
  });

  it('does not take focus when the app leaves the foreground', async () => {
    Platform.OS = os;
    const listeners = new Set<(state: AppStateStatus) => void>();
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, listener) => {
      listeners.add(listener); return { remove: () => { listeners.delete(listener); } };
    });
    await render(photo());
    await fireEvent.press(screen.getByLabelText('View photo full screen'));
    await act(async () => { listeners.forEach(listener => listener('background')); });
    expect(screen.queryByTestId('fullscreen-photo-canvas')).toBeNull();
    await dismissed();
    expect(moveAccessibilityFocusTo).not.toHaveBeenCalled();
  });
});
