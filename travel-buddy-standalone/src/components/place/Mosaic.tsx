/** Pictures of travelers, laid like a wall: one large, two beside it, then a wide and a narrow one, and so on. */
import React, { useState } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import { COLUMN, EDGE } from './PhotoPage.tsx';

interface Box { left: number; top: number; width: number; height: number; large: boolean }

const GAP = 6;

/** Where each of `count` pictures lies in a wall of this width, and how tall the wall is. */
export function wallOf(count: number, width: number): { boxes: Box[]; height: number } {
  const boxes: Box[] = [];
  const wide = Math.round((width - GAP) * 0.64), slim = width - GAP - wide, tall = Math.round(wide * 1.12), half = (tall - GAP) / 2;
  let top = 0, turn = 0;
  while (boxes.length < count) {
    const left = count - boxes.length;
    if (left === 1) {
      const height = Math.round(width * 0.62);
      boxes.push({ left: 0, top, width, height, large: true });
      top += height + GAP;
    } else if (left === 2 || turn % 2 === 1) {
      const height = Math.round(width * 0.52), first = turn % 4 === 1 ? slim + 24 : wide - 24;
      boxes.push({ left: 0, top, width: first, height, large: false }, { left: first + GAP, top, width: width - GAP - first, height, large: false });
      top += height + GAP;
    } else {
      const flip = turn % 4 === 2;
      boxes.push({ left: flip ? slim + GAP : 0, top, width: wide, height: tall, large: true },
        { left: flip ? 0 : wide + GAP, top, width: slim, height: half, large: false },
        { left: flip ? 0 : wide + GAP, top: top + half + GAP, width: slim, height: half, large: false });
      top += tall + GAP;
    }
    turn += 1;
  }
  return { boxes, height: Math.max(0, top - GAP) };
}

/** `open`: the pictures are pressed and cut their own corners (`mosaicTile`), because a frame that cuts would also cut off the ring of the keyboard. */
export function Mosaic<T>({ items, keyOf, open, children }: { items: readonly T[]; keyOf: (item: T) => string; open?: boolean; children: (item: T, box: Box) => React.ReactNode }) {
  const { width: windowWidth } = useWindowDimensions();
  const [width, setWidth] = useState(Math.min(windowWidth, COLUMN) - 2 * EDGE);
  if (items.length === 0) return null;
  const { boxes, height } = wallOf(items.length, width);
  return (
    <View style={{ height }} onLayout={event => { const next = event.nativeEvent.layout.width; if (next > 0) setWidth(next); }}>
      {items.map((item, i) => {
        const { large, ...place } = boxes[i];
        return <View key={keyOf(item)} style={[s.place, !open && mosaicTile, place]}>{children(item, { ...place, large })}</View>;
      })}
    </View>
  );
}

export const mosaicTile = { borderRadius: 20, overflow: 'hidden' } as const;
const s = StyleSheet.create({ place: { position: 'absolute' } });
