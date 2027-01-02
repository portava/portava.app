/**
 * WatchStamp.webrender.test.tsx — real runtime repro of the "stamp tap does
 * nothing" bug, run under jest-expo/web + real react-dom so the actual
 * useWatchStamp + WatchItemOverlay code paths run (not native-renderer mocks).
 * Mirrors clicking the rail stamp icon in the live preview.
 *
 * Since 2027-01-02 (audit A0) the rail button answers in place, at the press:
 * there is no stamp travelling across the window, so the hook runs here with
 * no StampAnimationProvider around it, and the fill is there before any timer.
 *
 * Runs via jest.web.config.js (pnpm run test:component).
 */
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';

// NOTE: intentional stub — navigation context unavailable in Jest; only
// router.push/useFocusEffect are required by the components under test.
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() },
  useFocusEffect: (_cb: () => void) => {},
}));
// NOTE: intentional stub — real insets not under test.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: any) => children,
}));
// NOTE: intentional stub — real haptics unavailable under jsdom; only the
// two members the stamp's haptic uses are needed.
jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn().mockResolvedValue(undefined),
  ImpactFeedbackStyle: { Heavy: 'heavy' },
}));

// NOTE: deliberately narrow — this suite only exercises the stamp/unstamp
// network calls; spread requireActual so any other export added later
// (e.g. getMyRecentStamps) still resolves to the real implementation
// instead of undefined.
const mockStampEntity = jest.fn();
jest.mock('../../../services/stamps.ts', () => ({
  ...jest.requireActual('../../../services/stamps.ts'),
  stampEntity: (...a: unknown[]) => mockStampEntity(...a),
  unstampEntity: jest.fn(),
}));

import { WatchItemOverlay } from '../WatchItemOverlay.tsx';
import { useWatchStamp } from '../../../hooks/useWatchStamp.ts';
import type { MediaFeedItem } from '../../../types/media.ts';

function makeItem(): MediaFeedItem {
  return {
    id: 'item-hanoi-1',
    videoUrl: 'https://example.com/x.mp4',
    posterUrl: null,
    duration: null,
    creator: { id: 'chloed', displayName: 'Chloe D', username: 'chloed', avatarUrl: null },
    caption: 'Hanoi',
    hashtags: [],
    place: null,
    linkedEntity: null,
    audioLabel: null,
    likeCount: 0,
    commentCount: 0,
    saveCount: 0,
    likedByMe: false,
    savedByMe: false,
    stampCount: 0,
    isStampedByViewer: false,
  } as MediaFeedItem;
}

function Harness() {
  const item = makeItem();
  const stamp = useWatchStamp(item);
  return (
    <WatchItemOverlay
      item={item}
      currentUserId="viewer-1"
      isSaved={false}
      onComment={() => {}}
      onSave={() => {}}
      onMore={() => {}}
      stampGroupRef={stamp.stampGroupRef}
      stampVisualIsStamped={stamp.visualIsStamped}
      stampVisualCount={stamp.visualCount}
      stampButtonStyle={stamp.buttonStyle}
      onStampPress={stamp.handleStampPress}
    />
  );
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  mockStampEntity.mockReset();
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  jest.clearAllMocks();
});

describe('Watch rail stamp button — real runtime repro', () => {
  it('a press stamps at once: one request, the rail drawn stamped, no provider and no timer needed', async () => {
    let answer!: (v: unknown) => void;
    mockStampEntity.mockReturnValue(new Promise((r) => { answer = r; }));

    await act(async () => { root.render(<Harness />); });

    const button = container.querySelector('[aria-label="Stamp"]') as HTMLElement | null;
    expect(button).not.toBeNull();

    await act(async () => {
      button?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });

    // Before the server has answered, and with no animation to wait for:
    expect(mockStampEntity.mock.calls).toEqual([['media', 'item-hanoi-1']]);
    expect(container.querySelector('[aria-label="Unstamp"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Stamp"]')).toBeNull();
    expect(container.innerHTML.includes('rotate(-7')).toBe(true); // the icon's stamped state

    await act(async () => { answer({ ok: true, data: { count: 1, isStamped: true } }); });
    expect(container.querySelector('[aria-label="Unstamp"]')).not.toBeNull();
    expect(mockStampEntity).toHaveBeenCalledTimes(1);
  });
});
