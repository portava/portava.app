/**
 * The start page and Discovery both draw the choice of a city for the one flag of the location context, and a
 * visited tab stays awake behind the others. Only the page in front may open it: two sheets on top of each
 * other are one too many, and the hidden page's sheet would set that page's destination.
 */
import * as React from 'react';
import { Text } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { coverablePage } from '../../__fixtures__/coverablePage.tsx';
import { ManualCityPicker } from '../ManualCityPicker.tsx';

const mockLocation = { showCityPicker: false, closeCityPicker: jest.fn(), setManualCity: jest.fn(async () => {}) };
// NOTE: exhaustive by design — the one shared flag is what is tested; the real provider starts device location.
jest.mock('../../context/LocationContext.tsx', () => ({ useLocationContext: () => mockLocation }));
// NOTE: exhaustive by design — the sheet itself reads places as soon as it is visible; here only that counts.
jest.mock('../selectors/GlobalPlacePicker.tsx', () => ({
  GlobalPlacePicker: ({ visible, onSelect }: { visible: boolean; onSelect: (place: unknown) => void }) => {
    const { Text: Sheet } = jest.requireActual('react-native');
    return visible ? <Sheet onPress={() => onSelect({ name: 'Da Nang' })}>open sheet</Sheet> : null;
  },
}));

const sheets = () => screen.queryAllByText('open sheet').length;

it('of two pages with the choice only the one in front opens it, and only that page hears the answer', async () => {
  const start = coverablePage(false), discovery = coverablePage(true), destination = jest.fn();
  const both = () => <>
    <start.Page><Text>Pulse</Text><ManualCityPicker /></start.Page>
    <discovery.Page><Text>Discovery</Text><ManualCityPicker visible={mockLocation.showCityPicker} onSelect={destination} /></discovery.Page>
  </>;
  mockLocation.showCityPicker = false;
  const view = await render(both());
  expect(sheets()).toBe(0);

  mockLocation.showCityPicker = true;
  await view.rerender(both());
  expect(sheets()).toBe(1);
  await fireEvent.press(screen.getByText('open sheet'));
  expect(destination).toHaveBeenCalledWith({ name: 'Da Nang' });
  expect(mockLocation.setManualCity).not.toHaveBeenCalled();

  await act(async () => { discovery.front(false); start.front(true); });
  expect(sheets()).toBe(1);
  await fireEvent.press(screen.getByText('open sheet'));
  expect(mockLocation.setManualCity).toHaveBeenCalledWith({ name: 'Da Nang' });
  expect(destination).toHaveBeenCalledTimes(1);
});
