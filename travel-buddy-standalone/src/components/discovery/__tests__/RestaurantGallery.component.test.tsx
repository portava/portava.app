import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { RestaurantGallery, mealDetails, venueHours } from '../RestaurantGallery.tsx';
import { restaurantInfo } from '../restaurantInfo.ts';
import type { DiscoveryPlace } from '../../../services/discovery.ts';

it('uses venue time across midnight without assuming Monday comes first', () => {
  expect(venueHours({hours:['Monday: closed','Tuesday: 8–10'],offset:420,photos:[]},Date.parse('2026-12-21T20:00Z'))).toBe('Tuesday: 8–10');
  expect(mealDetails('Noodles · Lunch',['Lunch','Dinner'])).toBe('Noodles · Lunch · Dinner');
});
it('does not transfer menu details to another location', () => {
  const p = {id:'node/4430077491',category:'food',name:'Mi Quang 1A',lat:16.0723814,lng:108.2191279} as DiscoveryPlace;
  expect(restaurantInfo(p)?.details).toContain('Noodles');
  expect(restaurantInfo(p)?.menu?.items[0]).toContain('shrimp');
  expect(restaurantInfo({...p,name:'Other restaurant'})).toBeNull();
  expect(restaurantInfo({...p,lat:15})).toBeNull();
});
it('advances the photo counter and keeps author credit on each slide', async () => {
  const photos = ['A','B','C'].map(name=>({url:'https://example.org/'+name+'.jpg', authors:[{name}]}));
  await render(<RestaurantGallery name="Cafe" height={180} photos={photos}/>);
  await fireEvent(screen.getByText('1 / 3').parent!, 'layout', {nativeEvent:{layout:{width:360}}});
  await fireEvent.scroll(screen.getByTestId('restaurant-gallery'),{nativeEvent:{contentOffset:{x:360,y:0}}});
  expect(screen.getByText('2 / 3')).toBeTruthy();
  expect(screen.getByText('Google Maps · B')).toBeTruthy();
});
