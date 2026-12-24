import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { CityGuide, guidePlaces } from '../CityGuide.tsx';

it('offers a public place immediately while offline and supports opening details', async () => {
  const rows = guidePlaces('Thành phố Đà Nẵng','food',16.07,108.22,10);
  expect(rows[0].openingHours).toBeTruthy();
  const select = jest.fn();
  await render(<CityGuide places={rows} top={0} onSelect={select}/>);
  await fireEvent.press(screen.getByText('Mi Quang 1A'));
  expect(select).toHaveBeenCalledWith(expect.objectContaining({name:'Mi Quang 1A',isOpenNow:null}));
});
it('does not mix locations, claim current events, or replay personalized rows', () => {
  expect(guidePlaces('Paris','places',16,108)).toEqual([]);
  expect(guidePlaces('Paris','events')).toEqual([]);
  expect(guidePlaces('unknown','food')).toEqual([]);
  const items = guidePlaces('Đà Nẵng','for_you',16.07,108.22);
  expect(items.length).toBeGreaterThan(1);
  for(const item of items) expect(item.recommendationId).toBeUndefined();
});
