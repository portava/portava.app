/**
 * The card strip of the map in Arabic: the first card is at the right end, and a phone still counts every position from
 * the left. The strip has to go to the card that is asked for, also in the moment in which its cards have changed.
 */
import React from 'react';
import { inLanguage } from '../../../i18n/testing/inLanguage.ts';

const app = inLanguage('ar', () => ({
  ...(require('../MapCarousel.tsx') as typeof import('../MapCarousel.tsx')),
  ...(require('../../../stores/mapStore.tsx') as typeof import('../../../stores/mapStore.tsx')),
  ...(require('../../../__fixtures__/mapEntities.ts') as typeof import('../../../__fixtures__/mapEntities.ts')),
  phone: require('react-native') as typeof import('react-native'), hooks: require('react') as typeof import('react'), // those of this run
}));

async function strip(count: number, activeIndex: number) {
  const { MapCarousel, MapStoreProvider, gemEntity, phone: { FlatList, Dimensions }, hooks: { useEffect }, render, screen, act, fireEvent } = app();
  const width = Dimensions.get('window').width, step = width - 32;
  const cards = (many: number) => Array.from({ length: many }, (_, i) => gemEntity({ id: `gem-${i}`, name: `Gem ${i}`, city: 'Tokyo' }));
  const ref = React.createRef<import('../MapCarousel.tsx').MapCarouselRef>(), chosen = jest.fn(), scrollTo = jest.fn();
  jest.spyOn(FlatList.prototype, 'getNativeScrollRef').mockReturnValue({ scrollTo } as never);
  const Strip = ({ many, goTo }: { many: number; goTo?: number }) => {
    useEffect(() => { if (goTo !== undefined) ref.current!.scrollToIndex(goTo, false); }, [goTo]);
    return <MapStoreProvider><MapCarousel ref={ref} entities={cards(many)} activeIndex={activeIndex} onIndexChange={chosen} /></MapStoreProvider>;
  };
  const view = await render(<Strip many={count} />);
  return {
    scrollTo, chosen, step,
    goTo: (index: number) => act(async () => { ref.current!.scrollToIndex(index); }),
    becomes: (many: number, goTo: number) => view.rerender(<Strip many={many} goTo={goTo} />),
    /** A finger lets go and the strip rests at x, counted from the left as a phone does. */
    swipeTo: async (x: number, many: number) => {
      const nativeEvent = { contentOffset: { x, y: 0 }, contentSize: { width: many * step + width - step, height: 200 }, layoutMeasurement: { width, height: 200 } };
      await fireEvent(screen.getByTestId('map-card-strip'), 'scrollBeginDrag', { nativeEvent });
      await fireEvent(screen.getByTestId('map-card-strip'), 'momentumScrollEnd', { nativeEvent });
    },
  };
}
afterEach(() => { jest.restoreAllMocks(); });

it('goes to the card counted from the right, and a swipe that rests there chooses the same card', async () => {
  const s = await strip(4, 0);
  await s.goTo(1);
  expect(s.scrollTo.mock.calls).toEqual([[{ x: 2 * s.step, animated: true }]]);
  await s.swipeTo(2 * s.step, 4);
  expect(s.chosen.mock.calls).toEqual([[1]]);
});

it('stays on its card when more cards come: it counts with the cards of now', async () => {
  const s = await strip(4, 1);
  await s.becomes(7, 3);
  expect(s.scrollTo.mock.calls).toEqual([[{ x: 3 * s.step, animated: false }]]);
});
