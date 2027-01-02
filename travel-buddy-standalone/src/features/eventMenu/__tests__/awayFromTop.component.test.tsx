import React from 'react';
import { Text } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { EventMenuFlatList, EventMenuScrollView } from '../EventMenuScrollView.tsx';

/** The page floats a banner and links over these lists; it clears them while the list is away from its top. */
const at = (y: number) => ({ nativeEvent: { contentOffset: { x: 0, y }, contentSize: { width: 300, height: 5000 }, layoutMeasurement: { width: 300, height: 600 } } });
const lists = {
  'a plain list': (tell?: (away: boolean) => void) => <EventMenuScrollView testID="list" onAwayFromTop={tell}><Text>row</Text></EventMenuScrollView>,
  'a long list': (tell?: (away: boolean) => void) => <EventMenuFlatList testID="list" onAwayFromTop={tell} data={['row']} keyExtractor={(row) => row} renderItem={({ item }) => <Text>{item}</Text>} />,
};

describe.each(Object.entries(lists))('%s', (_name, list) => {
  it('says when it leaves its top and when it is back', async () => {
    const tell = jest.fn();
    await render(list(tell));
    await fireEvent.scroll(screen.getByTestId('list'), at(120));
    expect(tell).toHaveBeenLastCalledWith(true);
    await fireEvent.scroll(screen.getByTestId('list'), at(0));
    expect(tell).toHaveBeenLastCalledWith(false);
    await fireEvent.scroll(screen.getByTestId('list'), at(-60)); // pulled down to refresh
    expect(tell).toHaveBeenLastCalledWith(false);
  });

  it('takes its answer with it when it goes, because the next list starts at its top', async () => {
    const tell = jest.fn();
    const view = await render(list(tell));
    await fireEvent.scroll(screen.getByTestId('list'), at(120));
    await view.rerender(<Text>loading</Text>);
    expect(tell).toHaveBeenLastCalledWith(false);
  });

  it('leaves the scroll events of the caller alone when nobody listens', async () => {
    await render(list());
    expect(screen.getByTestId('list').props.scrollEventThrottle).not.toBe(64);
  });
});
