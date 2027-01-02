/**
 * The card strip of the map, asked to go to a card that is no longer there.
 *
 * The map screen remembers which card was up and goes back to it when a page that was opened from the map closes. The
 * list can be shorter by then: the viewer's layover is the last card (census-trips TR425), and it is gone when it ended
 * while its page was open. A list throws at an index past its end, which would take the screen down with it.
 */
import React from 'react';
import { act, render, screen } from '@testing-library/react-native';
import { FlatList } from 'react-native';

import { MapCarousel, type MapCarouselRef } from '../MapCarousel.tsx';
import { MapStoreProvider } from '../../../stores/mapStore.tsx';
import { gemEntity } from '../../../__fixtures__/mapEntities.ts';
import type { MapEntity } from '../../../types/mapTypes.ts';

const cards = ['one', 'two', 'three'].map((name) => gemEntity({ id: name, name, city: 'Tokyo' }));
const strip = (ref: React.Ref<MapCarouselRef>, entities: MapEntity[], activeIndex: number) => (
  <MapStoreProvider><MapCarousel ref={ref} entities={entities} activeIndex={activeIndex} onIndexChange={jest.fn()} /></MapStoreProvider>
);

it('goes to a card that is there, and stays where it is for one that is gone', async () => {
  const went = jest.spyOn(FlatList.prototype, 'scrollToIndex');
  const ref = React.createRef<MapCarouselRef>();
  const { rerender } = await render(strip(ref, cards, 2));
  await act(async () => { ref.current!.scrollToIndex(2, false); });
  expect(went.mock.calls.map(([c]) => c.index)).toEqual([2]);

  await rerender(strip(ref, cards.slice(0, 2), 2));
  await act(async () => { ref.current!.scrollToIndex(2, false); });
  expect(went.mock.calls.map(([c]) => c.index)).toEqual([2]);
  expect(screen.getAllByText('one').length).toBeGreaterThan(0); // the strip still names a card
  went.mockRestore();
});
