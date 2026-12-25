/**
 * What an owner types into the budget: the amount the app shows can be typed the way the app writes it, on every phone,
 * and an amount that cannot be read is told. It used to be left out, and with it the food budget was gone and the total
 * was lowered to the sum of the rest.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ar } from '../../i18n/catalogs/ar/index.ts';
import { vi } from '../../i18n/catalogs/vi/index.ts';
import { setActiveLocale, tr } from '../../i18n/core.ts';
import { formatMoney } from '../../i18n/format.ts';
import { TripBudgetSection } from '../trip/TripBudgetSection.tsx';

jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  const Modal = ({ children, visible }: React.PropsWithChildren<{ visible: boolean }>) => (visible ? require('react').createElement(actual.View, null, children) : null);
  return new Proxy(actual, { get: (target, name, self) => (name === 'Modal' ? Modal : name === 'ActivityIndicator' ? () => null : Reflect.get(target, name, self)) });
});
const mockSaved = jest.fn();
let mockBudget: object;
jest.mock('../../services/tripIntel', () => ({
  ...jest.requireActual('../../services/tripIntel'),
  fetchCostEstimate: async () => ({ available: true, currency: 'USD', days: 3, tier: 'mid', confidence: 'high', assumptions: [], perDay: { low: 10, mid: 20, high: 30 }, total: { low: 30, mid: 60, high: 90 } }),
  readManualBudget: async () => ({ state: 'ok', budget: mockBudget }),
  updateManualBudget: async (_trip: string, change: object) => { mockSaved(change); mockBudget = { ...mockBudget, ...change }; return mockBudget; },
}));

const open = async (budget: object) => {
  mockBudget = { tripId: 't', currency: 'USD', totalBudget: null, spent: null, breakdown: null, updatedAt: null, ...budget };
  await render(<TripBudgetSection tripId="t" isOwnerOrCohost isOwner />);
};
const leave = () => act(async () => { screen.getByLabelText(tr('tripPayments.tripBudgetAmount')).props.onBlur(); });
const noCents = { maximumFractionDigits: 0 };
beforeEach(() => mockSaved.mockClear());
afterEach(async () => { await cleanup(); setActiveLocale('en', null); });

it.each([['en', null, 'en-US', 'USD'], ['en', null, 'vi-VN', 'USD'], ['en', null, 'de-DE', 'USD'], ['vi', vi, 'en-US', 'USD'], ['vi', vi, 'vi-VN', 'VND'], ['ar', ar, 'fr-FR', 'USD']] as const)('with the app in %s, the total is typed as the app writes it', async (locale, catalog, phone, currency) => {
  setActiveLocale(locale, catalog, phone);
  await open({ currency, totalBudget: 1500 });
  await fireEvent.press(await screen.findByText(formatMoney(1500, currency, noCents)));
  await fireEvent.changeText(screen.getByDisplayValue('1500'), formatMoney(2500, currency, noCents).replace(/[^\d.,\s]/g, ''));
  await leave();
  await waitFor(() => expect(mockSaved.mock.calls).toEqual([[{ totalBudget: 2500 }]]));
});

it('a total that is no amount changes nothing, says so, and is still in the field when that is opened again', async () => {
  await open({ totalBudget: 800 });
  await fireEvent.press(await screen.findByText('$800'));
  await fireEvent.changeText(screen.getByDisplayValue('800'), '1200 USD');
  await leave();
  expect(screen.getByRole('alert')).toHaveTextContent('Your budget change was not confirmed. Check the amount and try again.');
  expect(mockSaved).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('$800'));
  await fireEvent.changeText(screen.getByDisplayValue('1200 USD'), '1200');
  await leave();
  expect(mockSaved.mock.calls).toEqual([[{ totalBudget: 1200 }]]);
  expect(screen.queryByRole('alert')).toBeNull();
});

it.each(['600 USD', '600..', '-600'])('a breakdown with %s for food is not saved without the food', async (typed) => {
  await open({ totalBudget: 800, breakdown: { food: 500, transport: 300 } });
  await fireEvent.press(await screen.findByLabelText('Edit budget breakdown'));
  await fireEvent.changeText(screen.getByDisplayValue('500'), typed);
  await fireEvent.press(screen.getByLabelText('Save breakdown'));
  expect(screen.getByRole('alert')).toHaveTextContent('Your budget change was not confirmed. Check the amount and try again.');
  expect(mockSaved).not.toHaveBeenCalled();
  await fireEvent.changeText(screen.getByDisplayValue(typed), '600');
  await fireEvent.press(screen.getByLabelText('Save breakdown'));
  await waitFor(() => expect(mockSaved.mock.calls).toEqual([[{ breakdown: { food: 600, transport: 300 }, totalBudget: 900 }]]));
});

it('a total that is only looked at keeps the decimals that the field does not show', async () => {
  await open({ totalBudget: 100.555 });
  await fireEvent.press(await screen.findByText('$101'));
  screen.getByDisplayValue('100.56');
  await leave();
  expect(mockSaved).not.toHaveBeenCalled();
});
