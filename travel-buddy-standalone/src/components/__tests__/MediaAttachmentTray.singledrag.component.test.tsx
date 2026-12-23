/**
 * MediaAttachmentTray — single-item drag-path tests.
 *
 * Confirms that DraggableMediaCard skips gesture activation when totalCount === 1
 * so the long-press gesture cannot fire and the grip overlay never appears.
 */
import React from 'react';
import { render, act, fireEvent } from '@testing-library/react-native';
import { MediaAttachmentTray } from '../ui/MediaAttachmentTray.tsx';
import type { MediaItem } from '../../hooks/useMediaComposer.ts';
import { getPolicy } from '../../lib/contentMediaPolicy.ts';

// Stub reanimated so gesture shared-values work without native modules.
jest.mock('react-native-reanimated', () => require('react-native-reanimated/mock'));

// Force reduce-motion OFF so DraggableTray (the drag path) renders.
import { AccessibilityInfo } from 'react-native';
jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);

// ── Helpers ──────────────────────────────────────────────────────────────────

function makeItem(id: string, overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    id,
    uri: `file:///test/${id}.jpg`,
    mimeType: 'image/jpeg',
    type: 'image',
    altText: '',
    isCover: false,
    uploadState: 'idle',
    uploadProgress: 0,
    uploadedUrl: null,
    uploadError: null,
    // Required by MediaItem (`'format_unsupported' | null`). Absent from these
    // defaults, so the factory's return type had it as `| undefined`.
    uploadErrorKind: null,
    ...overrides,
  };
}

function makeComposer(items: MediaItem[], reorderItems: jest.Mock = jest.fn()) {
  return {
    policy: getPolicy('memory'),
    items,
    removeItem: jest.fn(),
    reorderItems,
    setCover: jest.fn(),
    setAltText: jest.fn(),
    retryUpload: jest.fn(),
    cancelUpload: jest.fn(),
  };
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('DraggableMediaCard — single-item tray (drag path)', () => {
  it('renders the card without throwing when totalCount === 1', async () => {
    const { getByTestId } = await render(
      <MediaAttachmentTray composer={makeComposer([makeItem('solo')])} />,
    );
    expect(getByTestId('media-card-solo')).toBeTruthy();
  });

  it('onDragStart is never called — reorderItems stays untouched for a single-item tray', async () => {
    const reorderItems = jest.fn();
    const item = makeItem('only');

    await render(
      <MediaAttachmentTray composer={makeComposer([item], reorderItems)} />,
    );

    // Flush any pending async effects (reduce-motion state update, etc.)
    await act(async () => {});

    // With totalCount === 1 there is no GestureDetector, so the long-press
    // gesture cannot fire and onDragStart (which leads to reorderItems) is
    // never invoked — even after effects settle.
    expect(reorderItems).not.toHaveBeenCalled();
  });

  it('grip overlay (dragActive) is never shown for a single-item tray', async () => {
    // dragActive is only true when isActive === index, which comes from
    // onDragStart setting activeIndex state. With totalCount === 1 there is
    // no GestureDetector so the gesture can never fire — dragActive stays false
    // and the gripOverlay View is never rendered.
    const { queryByTestId, getByTestId } = await render(
      <MediaAttachmentTray composer={makeComposer([makeItem('grip-test')])} />,
    );

    // Card renders normally.
    expect(getByTestId('media-card-grip-test')).toBeTruthy();
    // Remove button renders (card content is intact).
    expect(getByTestId('remove-media-grip-test')).toBeTruthy();
    // No drag-state side-effects.
    expect(queryByTestId('drag-active-overlay')).toBeNull();
  });

  it('cards still render normally for a two-item tray (regression guard)', async () => {
    const items = [makeItem('alpha'), makeItem('beta')];
    const { getByTestId } = await render(
      <MediaAttachmentTray composer={makeComposer(items)} />,
    );
    expect(getByTestId('media-card-alpha')).toBeTruthy();
    expect(getByTestId('media-card-beta')).toBeTruthy();
  });
});

describe('attachment order without dragging', () => {
  it.each([false,true])('exposes position, boundaries and both move directions with reduce motion %s', async reduce => {
    jest.mocked(AccessibilityInfo.isReduceMotionEnabled).mockResolvedValueOnce(reduce);
    const reorder = jest.fn();
    const items = ['first','second','third'].map(id => makeItem(id));
    const view = await render(<MediaAttachmentTray composer={makeComposer(items,reorder)} />);
    const earlier = await view.findAllByRole('button', {name:'Move earlier'});
    const later = view.getAllByRole('button', {name:'Move later'});
    expect(earlier).toHaveLength(3);
    expect(later).toHaveLength(3);
    expect(earlier[0]).toBeDisabled();
    expect(later[2]).toBeDisabled();
    expect(earlier[1]!.props.accessibilityValue).toEqual({text:'Attachment 2 of 3'});
    await fireEvent.press(earlier[1]!);
    await fireEvent.press(later[1]!);
    expect(reorder.mock.calls).toEqual([[1,0],[1,2]]);
    await view.rerender(<MediaAttachmentTray composer={makeComposer([items[1]!,items[0]!,items[2]!],reorder)} />);
    expect(view.getByTestId('move-later-second').props.accessibilityValue).toEqual({text:'Attachment 1 of 3'});
  });

  it('keeps the order fixed when reordering is disabled or there is only one item', async () => {
    const composer = makeComposer([makeItem('a'),makeItem('b')]);
    const view = await render(<MediaAttachmentTray composer={composer} showReorder={false} />);
    expect(view.queryByLabelText(/Move (earlier|later)/)).toBeNull();
    await view.rerender(<MediaAttachmentTray composer={makeComposer([makeItem('a')])} />);
    expect(view.queryByLabelText(/Move (earlier|later)/)).toBeNull();
  });
});

// NOTE: intentional stub — drive the native gesture callbacks in sequence,
// including a pan that finalizes without ever moving or activating.
type DragHandlers = {
  start: () => void;
  update: (e: { translationX: number }) => void;
  end: () => void;
  finalize: () => void;
};
const mockGestures: DragHandlers[] = [];
jest.mock('react-native-gesture-handler', () => ({
  ...jest.requireActual('react-native-gesture-handler'),
  GestureDetector: ({ children }: { children: React.ReactNode }) => children,
  Gesture: {
    LongPress: () => ({
      minDuration() { return this; },
      onStart(start: DragHandlers['start']) { return { start }; },
    }),
    Pan: () => {
      const callbacks: Partial<DragHandlers> = {};
      return {
        onUpdate(fn: DragHandlers['update']) { callbacks.update = fn; return this; },
        onEnd(fn: DragHandlers['end']) { callbacks.end = fn; return this; },
        onFinalize(fn: DragHandlers['finalize']) { callbacks.finalize = fn; return callbacks; },
      };
    },
    Simultaneous: (press: Pick<DragHandlers, 'start'>, pan: Omit<DragHandlers, 'start'>) => {
      mockGestures.push({ ...press, ...pan });
    },
  },
}));

it.each([false, true])('restores scrolling and move buttons after a long press (pan ended = %s)', async ended => {
  const reorder = jest.fn();
  mockGestures.length = 0;
  const view = await render(<MediaAttachmentTray composer={makeComposer([makeItem('a'), makeItem('b')], reorder)} />);
  const gesture = mockGestures.at(-2)!;
  await act(async () => { gesture.start(); });
  expect(view.getByTestId('move-later-a')).toBeDisabled();
  expect(view.getByTestId('media-attachment-tray').props.scrollEnabled).toBe(false);
  await act(async () => {
    if (ended) {
      gesture.update({ translationX: 180 });
      gesture.end();
    }
    gesture.finalize();
  });
  expect(view.getByTestId('move-later-a')).toBeEnabled();
  expect(view.getByTestId('media-attachment-tray').props.scrollEnabled).toBe(true);
  expect(reorder.mock.calls).toEqual(ended ? [[0, 1]] : []);
});
