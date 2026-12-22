import React from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { moveAccessibilityFocusTo } from '../../../platform/input-assistance/components/a11yFocus.ts';
import { PassportOwnerMenuSheet } from '../PassportOwnerMenuSheet.tsx';

const mockModal = jest.fn();
// NOTE: UIKit reports dismissal after its animation, outside the renderer. Expose that event.
jest.mock('react-native', () => {
  const rn = jest.requireActual('react-native');
  return new Proxy(rn, { get(target, property, receiver) {
    if (property === 'Modal') return (props: any) => {
      mockModal(props);
      return props.visible ? require('react').createElement(target.View, null, props.children) : null;
    };
    return Reflect.get(target, property, receiver);
  } });
});
// NOTE: replace only the native focus bridge.
jest.mock('../../../platform/input-assistance/components/a11yFocus.ts', () => ({
  ...jest.requireActual('../../../platform/input-assistance/components/a11yFocus.ts'),
  moveAccessibilityFocusTo: jest.fn(() => true),
}));

const native = Platform.OS;
const opener = { current: { name: 'opener' } as unknown as View };
const onClose = jest.fn();
const onSwitchTab = jest.fn();
function Host() {
  const [visible, setVisible] = React.useState(true);
  const close = () => { onClose(); setVisible(false); };
  return <PassportOwnerMenuSheet visible={visible} onClose={close} returnFocusRef={opener} username="me"
    onEditProfile={jest.fn()} onSwitchTab={tab => { onSwitchTab(tab); setVisible(false); }} />;
}
async function dismissed() {
  expect(moveAccessibilityFocusTo).not.toHaveBeenCalled();
  // Android waits for its window to settle; iOS reports the dismissal.
  if (Platform.OS !== 'ios') { await act(async () => { jest.advanceTimersByTime(5000); }); return; }
  await act(async () => { const { onDismiss } = mockModal.mock.lastCall![0]; onDismiss?.(); onDismiss?.(); });
}
beforeEach(() => { jest.useFakeTimers(); jest.clearAllMocks(); });
afterEach(async () => { await cleanup(); Platform.OS = native; jest.useRealTimers(); });

const exits: [string, () => Promise<unknown> | unknown][] = [
  ['close button', () => fireEvent.press(screen.getByRole('button', { name: 'Close menu' }))],
  ['screen reader escape', () => fireEvent(screen.getByTestId('owner-menu-root'), 'accessibilityEscape')],
  ['system back', () => act(async () => { mockModal.mock.lastCall![0].onRequestClose(); })],
];
describe.each(['ios', 'android'] as const)('owner Passport menu on %s', os => {
  it.each(exits)('returns focus to the opener once after the %s', async (_name, exit) => {
    Platform.OS = os;
    await render(<Host />);
    await exit();
    expect(onClose).toHaveBeenCalledTimes(1);
    await dismissed();
    expect(moveAccessibilityFocusTo).toHaveBeenCalledTimes(1);
    expect(moveAccessibilityFocusTo).toHaveBeenCalledWith(opener.current);
  });

  it('leaves focus to the destination when a menu item is chosen', async () => {
    Platform.OS = os;
    await render(<Host />);
    await fireEvent.press(screen.getByTestId('owner-menu-my-memories'));
    expect(onSwitchTab).toHaveBeenCalledTimes(1);
    await dismissed();
    expect(moveAccessibilityFocusTo).not.toHaveBeenCalled();
  });
});

it('contains the screen reader and does not expose an unnamed backdrop', async () => {
  await render(<Host />);
  const root = screen.getByTestId('owner-menu-root');
  expect(root.props.accessibilityViewIsModal).toBe(true);
  const backdrop = screen.getByTestId('owner-menu-backdrop');
  expect(backdrop.props.accessible).toBe(false);
  expect(StyleSheet.flatten(backdrop.props.style).position).toBe('absolute');
});
