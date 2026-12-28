import React, { useEffect, useState } from 'react';
import { AccessibilityInfo, TextInput, View, useWindowDimensions } from 'react-native';
import { cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { BrowserFrame, type BrowserFrameProps } from '../BrowserFrame.tsx';

// NOTE: deterministic insets isolate the frame; device-specific inset behavior is outside this renderer test.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 24, right: 0, bottom: 20, left: 0 }),
}));
// NOTE: controlled dimensions exercise the same mounted form across portrait, landscape and larger text settings.
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: jest.fn() }));

function props(changes: Partial<BrowserFrameProps> = {}): BrowserFrameProps {
  return {
    source: { title: 'Da Nang days', subtitle: 'Dinner plans' },
    url: 'https://example.org/dinner?day=1#menu',
    title: 'A table by the river',
    loading: false,
    progress: 1,
    canGoBack: false,
    canGoForward: false,
    expanded: false,
    onExpandedChange: jest.fn(),
    menuOpen: false,
    onMenuChange: jest.fn(),
    onClose: jest.fn(),
    onBack: jest.fn(),
    onForward: jest.fn(),
    onReload: jest.fn(),
    onShare: jest.fn(),
    onCopy: jest.fn(),
    onExternal: jest.fn(),
    onDismissNotice: jest.fn(),
    children: <View testID="website" />,
    ...changes,
  };
}

beforeEach(() => {
  jest.mocked(useWindowDimensions).mockReset().mockReturnValue({ width: 390, height: 844, scale: 3, fontScale: 1 });
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  jest.spyOn(AccessibilityInfo, 'addEventListener').mockReturnValue({ remove: jest.fn() });
});
afterEach(async () => { await cleanup(); jest.restoreAllMocks(); });

it('keeps an edited webpage mounted through expansion, options and a landscape text-size change', async () => {
  const mounted = jest.fn();
  const removed = jest.fn();
  function WebsiteForm() {
    const [value, setValue] = useState('');
    useEffect(() => { mounted(); return removed; }, []);
    return <TextInput testID="website-form" value={value} onChangeText={setValue} />;
  }
  const initial = props({ children: <WebsiteForm /> });
  const view = await render(<BrowserFrame {...initial} />);
  await fireEvent.changeText(screen.getByTestId('website-form'), 'Keep my dinner request');

  await view.rerender(<BrowserFrame {...initial} expanded menuOpen />);
  const hiddenPage = screen.getByTestId('browser-page-content', { includeHiddenElements: true });
  expect(hiddenPage.props.accessibilityElementsHidden).toBe(true);
  expect(hiddenPage.props.importantForAccessibility).toBe('no-hide-descendants');
  expect(hiddenPage.props.pointerEvents).toBe('none');
  expect(screen.getByTestId('website-form', { includeHiddenElements: true }).props.value).toBe('Keep my dinner request');

  jest.mocked(useWindowDimensions).mockReturnValue({ width: 844, height: 390, scale: 3, fontScale: 2 });
  await view.rerender(<BrowserFrame {...initial} />);
  expect(screen.getAllByTestId('browser-expansion-handle')).toHaveLength(1);
  expect(screen.getByTestId('website-form').props.value).toBe('Keep my dinner request');
  expect(mounted).toHaveBeenCalledTimes(1);
  expect(removed).not.toHaveBeenCalled();
});

it('forwards toolbar actions and only requests expansion when the handle is tapped', async () => {
  const initial = props();
  await render(<BrowserFrame {...initial} />);
  await fireEvent.press(screen.getByTestId('browser-expansion-handle'));
  expect(initial.onExpandedChange).toHaveBeenCalledWith(true);
  expect(initial.onClose).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId('browser-domain'));
  expect(initial.onMenuChange).toHaveBeenCalledWith(true);
  await fireEvent.press(screen.getByTestId('browser-share'));
  expect(initial.onShare).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByTestId('browser-close'));
  expect(initial.onClose).toHaveBeenCalledTimes(1);
});

it('shows the full selectable URL and disables unavailable history actions', async () => {
  const initial = props({ menuOpen: true, canGoBack: true });
  await render(<BrowserFrame {...initial} />);
  expect(screen.getByTestId('browser-full-url').props.selectable).toBe(true);
  expect(screen.getByText(initial.url)).toBeTruthy();
  expect(screen.getByTestId('browser-menu-scroll')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Forward' }));
  expect(initial.onForward).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
  expect(initial.onBack).toHaveBeenCalledTimes(1);
  expect(initial.onMenuChange).toHaveBeenCalledWith(false);
  await fireEvent.press(screen.getByRole('button', { name: 'Copy link' }));
  expect(initial.onCopy).toHaveBeenCalledTimes(1);
});

it('keeps return-to-call available in both expansion states and removes finished loading feedback', async () => {
  const onReturnToCall = jest.fn();
  const initial = props({ onReturnToCall, loading: true, progress: 0.4 });
  const view = await render(<BrowserFrame {...initial} />);
  expect(screen.getByRole('progressbar').props.accessibilityValue.now).toBe(40);
  await fireEvent.press(screen.getByRole('button', { name: 'Return to call' }));
  await view.rerender(<BrowserFrame {...initial} menuOpen />);
  await fireEvent.press(screen.getByRole('button', { name: 'Stop loading' }));
  expect(initial.onReload).toHaveBeenCalledTimes(1);
  await view.rerender(<BrowserFrame {...initial} expanded loading={false} progress={1} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Return to call' }));
  expect(onReturnToCall).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('progressbar')).toBeNull();
});
