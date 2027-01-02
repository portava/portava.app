/**
 * The card strip of the map, moved by the map itself.
 *
 * Seen on a phone: the map opened, moved its strip to the first card before the list knew its width, rested half a card
 * off, took that for a swipe, selected the next card, opened its sheet and flew there. Nobody had touched anything.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Dimensions, FlatList } from 'react-native';

import { MapCarousel, type MapCarouselRef } from '../MapCarousel.tsx';
import { MapStoreProvider } from '../../../stores/mapStore.tsx';
import { gemEntity } from '../../../__fixtures__/mapEntities.ts';

const CARD = Dimensions.get('window').width - 32; // one step of the strip
const cards = ['one', 'two', 'three', 'four'].map((name) => gemEntity({ id: name, name, city: 'Tokyo' }));

async function strip(activeIndex: number) {
  const ref = React.createRef<MapCarouselRef>(), chosen = jest.fn();
  await render(<MapStoreProvider><MapCarousel ref={ref} entities={cards} activeIndex={activeIndex} onIndexChange={chosen} /></MapStoreProvider>);
  const list = screen.getByTestId('map-card-strip');
  const at = (x: number) => ({ nativeEvent: { contentOffset: { x, y: 0 } } });
  return {
    chosen, list,
    mapMovesTo: (index: number) => act(async () => { ref.current!.scrollToIndex(index); }),
    finger: () => fireEvent(list, 'scrollBeginDrag', at(0)),
    restsAt: (steps: number) => fireEvent(list, 'momentumScrollEnd', at(steps * CARD)),
  };
}

it('goes to the snap point of the card, whatever the list knows of its own width', async () => {
  const went = jest.spyOn(FlatList.prototype, 'scrollToIndex');
  const s = await strip(2);
  await s.mapMovesTo(2);
  expect(went.mock.calls.map(([to]) => to)).toEqual([{ index: 2, animated: true }]);
  expect((went.mock.contexts[0] as FlatList).props.getItemLayout!(cards, 2)).toMatchObject({ offset: 2 * CARD });
  expect(s.list.props).toMatchObject({ snapToInterval: CARD, snapToAlignment: 'start' }); // where a swipe rests as well
  went.mockRestore();
});

it('a rest on the way is nobody\'s choice', async () => {
  const s = await strip(3);
  await s.mapMovesTo(3);
  await s.restsAt(0.5);
  await s.restsAt(2);
  await s.restsAt(3);
  expect(s.chosen).not.toHaveBeenCalled();
});

it('a swipe counts, also one that catches the strip while the map moves it', async () => {
  const s = await strip(3);
  await s.finger();
  await s.restsAt(2);
  expect(s.chosen.mock.calls).toEqual([[2]]);

  await s.mapMovesTo(3);
  await s.finger();
  await s.restsAt(1);
  expect(s.chosen.mock.calls).toEqual([[2], [1]]);
});

it('once it has arrived, moving the strip without a finger counts too, as VoiceOver does', async () => {
  const s = await strip(3);
  await s.mapMovesTo(3);
  await s.restsAt(3);
  await s.restsAt(2);
  expect(s.chosen.mock.calls).toEqual([[2]]);
});
