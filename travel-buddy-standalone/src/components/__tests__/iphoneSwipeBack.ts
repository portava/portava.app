/**
 * The iPhone's swipe back, for a test with a real native stack. Import it before the navigation library.
 *
 * UIKit does not run here. When a swipe ends, RNSScreen keeps the page only if the stack told it so beforehand
 * (`preventNativeDismiss`) and reports the refused swipe. Otherwise the page has left the screen, whatever JavaScript
 * decides afterwards.
 */
import { act, screen } from '@testing-library/react-native';

// React Native says this on every phone. The library reads it once: only then do its listeners know what a page last
// answered before the effects of the same commit run, such as the step to the sign-in page.
Object.defineProperty(navigator, 'product', { value: 'ReactNative', configurable: true });

/** Swipes back on the top page of `route`. True when the page is still on the screen. */
export async function swipeBack(route: string): Promise<boolean> {
  const pages = screen.container.queryAll(el => el.type === 'RNSScreen' && el.props.screenId.startsWith(`${route}-`));
  const { preventNativeDismiss, onNativeDismissCancelled, onDismissed } = pages.at(-1)!.props;
  const stays = preventNativeDismiss === true;
  await act(async () => { (stays ? onNativeDismissCancelled : onDismissed)({ nativeEvent: { dismissCount: 1 } }); });
  return stays;
}
