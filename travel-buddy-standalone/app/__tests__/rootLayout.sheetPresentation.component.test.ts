/**
 * Root Stack presentation of /create and /media/add-gem, read off the source (see rootStack.ts).
 *
 *   - /create closes by its own X alone: the X keeps the draft and waits while a post or a photo is being saved. With
 *     the gesture on, a swipe from the edge took the composer away and silently lost a captured photo or video. It is
 *     not a sheet, because it opens other pages while it stays (see rootLayout.waysBack).
 *   - /media/add-gem draws a dimmed backdrop and a rounded bottom sheet. Pushed as an opaque page on the Stack's paper
 *     background, it showed a grey band where the Media tab should have shown through. It must be a transparent modal
 *     with a transparent content background.
 *
 * Run with: npx jest --forceExit app/__tests__/rootLayout.sheetPresentation.component.test.ts
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { APP_ROOT, rootStack } from './rootStack.ts';

describe('root Stack — the create surfaces are presented as what they draw', () => {
  const { screens } = rootStack();

  it('reads a real Stack (not vacuous)', () => {
    expect(screens.get('(tabs)')).toEqual({});
    expect(screens.get('safety-number')).toEqual({ presentation: 'modal', headerShown: false });
  });

  it('/create is a page that no gesture can dismiss', () => {
    expect(existsSync(join(APP_ROOT, 'app', 'create.tsx'))).toBe(true);
    expect(screens.get('create')).toEqual({ animation: 'slide_from_bottom', gestureEnabled: false });
  });

  it('/media/add-gem is a transparent modal, so the Media tab shows under its backdrop', () => {
    // The name only reaches the screen while app/media has no _layout of its own;
    // with one, the root Stack's child would be `media` and these options would not apply.
    expect(existsSync(join(APP_ROOT, 'app', 'media', 'add-gem.tsx'))).toBe(true);
    expect(existsSync(join(APP_ROOT, 'app', 'media', '_layout.tsx'))).toBe(false);
    expect(screens.get('media/add-gem')).toMatchObject({
      presentation: 'transparentModal',
      contentStyle: { backgroundColor: 'transparent' },
    });
  });
});
