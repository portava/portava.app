/**
 * MasonryGrid — tiles that are no posts stand between the posts. They take their own room in the column, and the posts
 * keep their index (a tap opens the right one), their order and their rule of when a video plays.
 */
import React from 'react';
import { View } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

// NOTE: intentional stubs — insets and layover clearance are covered by MasonryGrid.layout.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('../../../context/LayoverSessionContext.tsx', () => ({ useLayoverSessionContext: () => ({ session: null }) }));
// NOTE: tile spy — records the index and the visibility that each post was given.
const mockPosts: Record<string, { index: number; visible: boolean }> = {};
jest.mock('../GridTile.tsx', () => {
  const { View: V } = require('react-native');
  return { GridTile: ({ item, index, isVisible }: any) => { mockPosts[item.id] = { index, visible: !!isVisible }; return <V testID={`post-${item.id}`} />; } };
});

import { MasonryGrid, type GridExtra } from '../MasonryGrid.tsx';
import type { MediaGridItem } from '../../../types/media.ts';

const post = (id: string) => ({ id, mediaType: 'video', thumbnailUrl: null, posterUrl: null, width: 1080, height: 1350, videoUrl: `post-media/${id}.mp4` }) as unknown as MediaGridItem;
const near: Record<string, boolean> = {};
const extra = (key: string, before: number): GridExtra => ({
  key, before, height: width => width * 2, render: (width, height, close) => { near[key] = close; return <View testID={`extra-${key}`} style={{ width, height }} />; },
});
const grid = (items: MediaGridItem[], extras?: GridExtra[]) => (
  <MasonryGrid items={items} extras={extras} loading={false} refreshing={false} onRefresh={() => {}} onLoadMore={() => {}} onTilePress={() => {}} />
);
const layout = () => act(async () => {
  fireEvent(screen.getByTestId('masonry-grid-scroll'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 600 } } });
});
const order = () => screen.getAllByTestId(/^(post|extra)-/).map(tile => tile.props.testID);

it('puts each before the post it belongs to, in the shorter column, and leaves the index of every post alone', async () => {
  await render(grid(['0', '1', '2', '3'].map(post), [extra('a', 1), extra('b', 4)]));
  await layout();
  // Columns of 183: post 0 is 229 tall and `a` beside it 366, so 1 goes under post 0, 2 under `a`, 3 under 1 and `b` under 2.
  expect(order()).toEqual(['post-0', 'post-1', 'post-3', 'extra-a', 'post-2', 'extra-b']);
  expect(Object.fromEntries(Object.entries(mockPosts).map(([id, { index }]) => [id, index]))).toEqual({ 0: 0, 1: 1, 2: 2, 3: 3 });
  // 600 in view: post 2 stands at y = 382 (under `a`) and is in view, post 3 at y = 482 is just over half in view.
  expect(['0', '1', '2', '3'].map(id => mockPosts[id]!.visible)).toEqual([true, true, true, true]);
});

it('loads the picture of one that is far below only when it comes near', async () => {
  await render(grid(Array.from({ length: 40 }, (_, i) => post(String(i))), [extra('top', 1), extra('far', 38)]));
  await layout();
  expect(near).toMatchObject({ top: true, far: false });
  await act(async () => {
    fireEvent.scroll(screen.getByTestId('masonry-grid-scroll'), {
      nativeEvent: { contentOffset: { x: 0, y: 4200 }, contentSize: { width: 390, height: 5200 }, layoutMeasurement: { width: 390, height: 600 } },
    });
  });
  expect(near.far).toBe(true);
});

it('shows them without any post, and is the plain grid without them', async () => {
  const ui = await render(grid([], [extra('a', 0), extra('b', 0)]));
  await layout();
  expect(order()).toEqual(['extra-a', 'extra-b']);
  await ui.rerender(grid(['0', '1'].map(post)));
  expect(order()).toEqual(['post-0', 'post-1']);
});
