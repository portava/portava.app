/**
 * The website of a place comes from open data and from partners, as somebody typed it: "www.example.com" without a
 * scheme, two addresses in one field, or something that is no web address at all. The system opens an address only
 * with a scheme, so the first kind was a button that did nothing, and the last was handed over as it stood.
 */
import React from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Linking } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { PlaceInfoSection } from '../PlaceInfoSection.tsx';
import { PlaceCard } from '../PlaceCard.tsx';

const place = (over: Record<string, unknown>) => ({
  id: 'place-1', name: 'Lantern House', category: 'restaurant', status: 'active', address: null, formattedAddress: null,
  city: 'Hue', coordinates: { lat: 16.46, lng: 107.59 }, phone: null, website: null, bookingUrl: null, openingHours: null,
  attribution: [], galleryImages: [], amenities: [], ...over,
}) as never;

let open: jest.SpyInstance;
beforeEach(() => { open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true); });
afterEach(() => open.mockRestore());

it('opens a website that was typed without its scheme', async () => {
  await render(<PlaceInfoSection website="www.lantern.example/menu" />);
  await fireEvent.press(screen.getByLabelText('Open website'));
  expect(open).toHaveBeenCalledWith('https://www.lantern.example/menu');
});

it('leaves a complete address as it is', async () => {
  await render(<PlaceInfoSection website="http://lantern.example/a?b=c;d" />);
  await fireEvent.press(screen.getByLabelText('Open website'));
  expect(open).toHaveBeenCalledWith('http://lantern.example/a?b=c;d');
});

it.each(['javascript:alert(1)', 'intent://lantern.example#Intent;end', 'ask at the desk', 'file:///etc/hosts'])('offers no website for %s', async (website) => {
  await render(<PlaceInfoSection website={website} phone="+84 1" />);
  expect(screen.getByLabelText('Call +84 1')).toBeTruthy();
  expect(screen.queryByLabelText('Open website')).toBeNull();
});

it('the card of a place opens its website and its booking page by the same rule', async () => {
  await render(<PlaceCard place={place({ website: 'lantern.example', bookingUrl: 'www.book.example/42' })} />);
  await fireEvent.press(screen.getByText('lantern.example'));
  await fireEvent.press(screen.getByText('Book Now'));
  expect(open.mock.calls).toEqual([['https://lantern.example'], ['https://www.book.example/42']]);
});

it('the card of a place offers no booking page that is not a web page', async () => {
  await render(<PlaceCard place={place({ website: 'javascript:1', bookingUrl: 'intent://x' })} />);
  // The card is there. The name of the place stands on the photograph of its page.
  expect(screen.getByText('Address unavailable')).toBeTruthy();
  expect(screen.queryByText('Book Now')).toBeNull();
  expect(screen.queryByText('javascript:1')).toBeNull();
});

it.each([
  'app/place/[id].tsx', 'src/components/discovery/PlaceDetailSheet.tsx', 'src/components/place/PlaceCard.tsx',
  'src/components/place/PlaceInfoSection.tsx', 'src/components/place/living/LivingDestinationPage.tsx',
])('%s never hands a stored website to the system unchecked', (file) => {
  const source = readFileSync(join(__dirname, '../../../..', file), 'utf8');
  expect(source.match(/openURL\((?:place|info)\.(?:website|bookingUrl)!?\)/g) ?? []).toEqual([]);
  expect(source).toContain('openablePlaceWebsite(');
});
