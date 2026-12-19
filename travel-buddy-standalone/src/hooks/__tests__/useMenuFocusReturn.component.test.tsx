import { Platform, type View } from 'react-native';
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

it.each(['android', 'web'] as const)('returns focus on %s without a UIKit event', async os => {
  Platform.OS = os;
  const hook = await mount();
  const opener = host();
  hook.result.current.opener.current = opener;
  hook.result.current.request();
  await hook.rerender(false);
  if (os === 'web') {
    expect(opener.focus).toHaveBeenCalledTimes(1);
    expect(moveAccessibilityFocusTo).not.toHaveBeenCalled();
  } else {
    expect(moveAccessibilityFocusTo).toHaveBeenCalledWith(opener);
  }
});
