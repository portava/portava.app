import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { MediaGridItem } from '../../../types/media.ts';
import { GridTile } from '../GridTile.tsx';

// The first scoped request fails. Reopening it uses the same media path and
// a fresh signing result, without calling the network or a device service.
let mockReady = false;
const mockAttempt = jest.fn();
jest.mock('../../../services/mediaUrl.ts', () => ({
  ...jest.requireActual('../../../services/mediaUrl.ts'),
  useHydratedMedia: ([uri]: string[]) => {
    if (!uri) return { resolved: {} };
    mockAttempt(uri);
    return { resolved: { [uri]: mockReady ? 'https://example.invalid/poster.jpg' : null } };
  },
}));
jest.mock('../../../lib/batchSignMedia.ts', () => ({
  ...jest.requireActual('../../../lib/batchSignMedia.ts'),
  _evictBatchSignEntry: jest.fn(),
}));
import { _evictBatchSignEntry } from '../../../lib/batchSignMedia.ts';

const open = jest.fn();
const tile = (id: string, loadMedia = true) => (
  <GridTile item={{
    id, mediaType: 'image', width: 200, height: 240, posterUrl: 'post-media/owner/' + id + '.jpg',
    locationLabel: 'Lisbon', creatorId: 'owner', viewCount: 0, qualifiedViewCount: 0,
  } as MediaGridItem} index={1} cellWidth={160} cellHeight={192} loadMedia={loadMedia} onPress={open} />
);
const parent = () => screen.getByRole('button', { name: 'Photo from Lisbon' });
const action = { nativeEvent: { actionName: 'retryImage' } };

beforeEach(() => { mockReady = false; jest.clearAllMocks(); });

it('offers a failed image retry on the focused tile and removes it on recovery', async () => {
  await render(tile('first'));
  expect(screen.getByText('Retry')).toBeTruthy();
  expect(parent().props.accessibilityActions).toContainEqual({ name: 'retryImage', label: 'Retry image' });
  mockReady = true;
  await fireEvent(parent(), 'accessibilityAction', action);
  expect(_evictBatchSignEntry).toHaveBeenCalledTimes(1);
  expect(mockAttempt).toHaveBeenLastCalledWith('post-media/owner/first.jpg');
  expect(screen.queryByText('Retry')).toBeNull();
  expect(parent().props.accessibilityActions ?? []).toHaveLength(0);
  expect(open).not.toHaveBeenCalled();
  await fireEvent.press(parent());
  expect(open).toHaveBeenCalledTimes(1);
});

it('does not replay an old retry on a recycled or deferred tile', async () => {
  const ui = await render(tile('first'));
  const old = parent().props.onAccessibilityAction;
  expect(typeof old).toBe('function');
  await ui.rerender(tile('second'));
  await act(async () => { old(action); });
  expect(_evictBatchSignEntry).not.toHaveBeenCalled();
  expect(parent().props.accessibilityActions).toHaveLength(1);
  const deferred = parent().props.onAccessibilityAction;
  await ui.rerender(tile('second', false));
  await act(async () => { deferred(action); });
  expect(parent().props.accessibilityActions ?? []).toHaveLength(0);
  expect(_evictBatchSignEntry).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});

it('stops the visible retry tap before it can also open a post', async () => {
  await render(tile('first'));
  mockReady = true;
  const stopPropagation = jest.fn();
  await fireEvent.press(screen.getByText('Retry'), { stopPropagation });
  expect(stopPropagation).toHaveBeenCalledTimes(1);
  expect(open).not.toHaveBeenCalled();
  expect(screen.queryByText('Retry')).toBeNull();
});
