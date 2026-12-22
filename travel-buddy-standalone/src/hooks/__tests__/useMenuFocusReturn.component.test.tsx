import { AppState, Platform, type View } from 'react-native';
import { renderHook } from '@testing-library/react-native';
import { moveAccessibilityFocusTo } from '../../platform/input-assistance/components/a11yFocus.ts';
import { useMenuFocusReturn } from '../useMenuFocusReturn.ts';

// NOTE: only replace the native focus bridge. The menu and its opener refs stay live.
jest.mock('../../platform/input-assistance/components/a11yFocus.ts', () => ({
  ...jest.requireActual('../../platform/input-assistance/components/a11yFocus.ts'),
  moveAccessibilityFocusTo: jest.fn(),
}));

const native = Platform.OS;
const host = () => ({ focus: jest.fn() }) as unknown as View;
const mount = () => renderHook((visible: boolean) => useMenuFocusReturn(visible), { initialProps: true });
afterEach(() => {
  Platform.OS = native;
  jest.clearAllMocks();
});

it('waits for UIKit to dismiss and returns to the invoking row once', async () => {
  Platform.OS = 'ios';
  const hook = await mount();
  hook.result.current.opener.current = host();
  const row = { current: host() };
  hook.result.current.request(row);
  await hook.rerender(false);
  expect(moveAccessibilityFocusTo).not.toHaveBeenCalled();
  hook.result.current.onDismiss();
  hook.result.current.onDismiss();
  expect(moveAccessibilityFocusTo).toHaveBeenCalledTimes(1);
  expect(moveAccessibilityFocusTo).toHaveBeenCalledWith(row.current);
});

it('leaves focus to a subsequent dialog and ignores a stale dismissal or a removed row', async () => {
  Platform.OS = 'ios';
  const hook = await mount();
  hook.result.current.opener.current = host();
  await hook.rerender(false);
  hook.result.current.onDismiss();
  await hook.rerender(true);
  hook.result.current.request();
  await hook.rerender(false);
  await hook.rerender(true);
  hook.result.current.onDismiss();
  const row: { current: View | null } = { current: host() };
  hook.result.current.request(row);
  await hook.rerender(false);
  row.current = null;
  hook.result.current.onDismiss();
  await hook.rerender(true);
  hook.result.current.request({ current: host() });
  const delayed = hook.result.current.onDismiss;
  await hook.unmount();
  delayed();
  expect(moveAccessibilityFocusTo).not.toHaveBeenCalled();
});

it('returns focus on web at once', async () => {
  Platform.OS = 'web';
  const hook = await mount();
  const opener = host();
  hook.result.current.opener.current = opener;
  hook.result.current.request();
  await hook.rerender(false);
  expect(opener.focus).toHaveBeenCalledTimes(1);
  expect(moveAccessibilityFocusTo).not.toHaveBeenCalled();
});

describe('on Android', () => {
  beforeEach(() => { Platform.OS = 'android'; jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });
  const closed = async (hook: Awaited<ReturnType<typeof mount>>) => {
    const opener = host();
    hook.result.current.opener.current = opener;
    hook.result.current.request();
    await hook.rerender(false);
    return opener;
  };

  it('waits until the window has focus again, for every native menu', async () => {
    const listen = jest.mocked(AppState.addEventListener).mockClear();
    const hook = await mount();
    const opener = await closed(hook);
    jest.advanceTimersByTime(700);
    const windowFocused = listen.mock.calls.find(([event]) => event === 'focus')?.[1] as (() => void) | undefined;
    windowFocused?.();
    jest.advanceTimersByTime(1799);
    expect(moveAccessibilityFocusTo).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(moveAccessibilityFocusTo).toHaveBeenCalledTimes(1);
    expect(moveAccessibilityFocusTo).toHaveBeenCalledWith(opener);
  });

  it('returns at once, and only once, when an overlay reports its own dismissal', async () => {
    const hook = await mount();
    const opener = await closed(hook);
    hook.result.current.onDismiss();
    expect(moveAccessibilityFocusTo).toHaveBeenCalledWith(opener);
    jest.advanceTimersByTime(5000);
    expect(moveAccessibilityFocusTo).toHaveBeenCalledTimes(1);
  });

  it('gives way when any other menu opens first', async () => {
    const hook = await mount();
    await closed(hook);
    await mount();
    jest.advanceTimersByTime(5000);
    expect(moveAccessibilityFocusTo).not.toHaveBeenCalled();
  });

  it('does nothing once its screen has gone', async () => {
    const hook = await mount();
    await closed(hook);
    await hook.unmount();
    jest.advanceTimersByTime(5000);
    expect(moveAccessibilityFocusTo).not.toHaveBeenCalled();
  });
});
