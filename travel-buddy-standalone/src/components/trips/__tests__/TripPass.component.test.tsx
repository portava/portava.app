/** A trip as a boarding pass: what it prints, what it says aloud, and that a trip with half its facts still opens. */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { TripPass, sceneFor } from '../TripPass.tsx';
import { formatTripDateRange } from '../../../lib/tripDateFormat.ts';
import { cityPhotoUri, scenePhotoUri } from '../../../lib/visuals/cityPhotos.ts';

// NOTE: intentional stub — the real one asks the app's own server for a signed address.
jest.mock('../../CachedImage', () => ({
  CachedImage: ({ source, onError }: any) => {
    const { Pressable, Text } = require('react-native');
    return <Pressable testID="cover" onPress={onError}><Text>{source.uri}</Text></Pressable>;
  },
}));

const pass = (more: Partial<React.ComponentProps<typeof TripPass>> = {}) => (
  <TripPass id="t" title="Temples and noodles" destinationCity="Tokyo" destinationCountry="Japan" startDate="2099-04-02" endDate="2099-04-09"
    status="upcoming" memberCount={3} onPress={jest.fn()} {...more} />
);

it('prints the code of the city and both days, and says the whole of it aloud', async () => {
  const onPress = jest.fn();
  await render(pass({ onPress }));
  for (const words of ['TYO', 'Tokyo, Japan', 'Apr 2', 'to Apr 9', '3 members', 'Upcoming']) expect(screen.getByText(words, { includeHiddenElements: true })).toBeTruthy();
  const button = screen.getByRole('button', { name: 'Temples and noodles, Tokyo, Japan', value: { text: `Upcoming, ${formatTripDateRange('2099-04-02', '2099-04-09')}, 3 members` } });
  await fireEvent.press(button);
  expect(onPress).toHaveBeenCalledTimes(1);
});

it('a trip whose last day has passed is completed, whatever the stored status says', async () => {
  await render(pass({ status: 'active', startDate: '2025-06-01', endDate: '2025-06-10' }));
  expect(screen.getByText('Completed')).toBeTruthy();
  expect(screen.queryByText('Active')).toBeNull();
});

it('a trip with nothing but a name still has a pass', async () => {
  await render(<TripPass id="t" title="Someday" onPress={jest.fn()} />);
  expect(screen.getByText('Dates TBD')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Someday' })).toBeTruthy();
});

it('shows the cover of the trip, and the place again when that cover is gone', async () => {
  const view = await render(pass({ coverUrl: 'https://media.test/a.jpg' }));
  expect(screen.getByText('https://media.test/a.jpg')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('cover'));
  expect(screen.queryByTestId('cover')).toBeNull();
  await view.rerender(pass({ coverUrl: 'https://media.test/b.jpg' }));
  expect(screen.getByText('https://media.test/b.jpg')).toBeTruthy();
});

it('the same trip keeps its scene', () => {
  expect(sceneFor('abc')).toBe(sceneFor('abc'));
  expect(sceneFor(undefined)).toBeTruthy();
});

it('fetches one photograph: the cover, the city, or the way there when the page already shows the city', async () => {
  const photos = () => {
    const found: string[] = [];
    const walk = (node: any) => {
      const from = [node?.props?.source].flat()[0];
      if (from?.uri) found.push(from.uri);
      for (const child of node?.children ?? []) walk(child);
    };
    walk(screen.toJSON());
    return found;
  };
  const view = await render(pass());
  expect(photos()).toEqual([cityPhotoUri('Tokyo', 900, 620)]);
  await view.rerender(pass({ cityShown: true }));
  expect(photos()).toEqual([scenePhotoUri('wing', 900, 620)]);
  await view.rerender(pass({ coverUrl: 'https://media.test/a.jpg' }));
  expect(photos()).toEqual([]); // the cover itself is the stub above
});
