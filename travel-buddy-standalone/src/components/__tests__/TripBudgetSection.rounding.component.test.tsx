/**
 * A budget is shown in whole units, and a half goes up on every device. An iPhone's own formatter
 * rounds a half to the even number (2.5 is $2 there and $3 elsewhere). Tests run on Node's, so the
 * iPhone's rule is set here.
 */
// NOTE: Modal Proxy, hoisted above the imports: the breakdown sheet renders at once.
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  const R = require('react');
  const MockModal = ({ children, visible }: { children: React.ReactNode; visible: boolean }) => (visible ? R.createElement(actual.View, null, children) : null);
  return new Proxy(actual, { get: (target, prop, receiver) => (prop === 'Modal' ? MockModal : Reflect.get(target, prop, receiver)) });
});

import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { TripBudgetSection } from '../trip/TripBudgetSection.tsx';
import { fetchCostEstimate, readManualBudget } from '../../services/tripIntel.ts';

jest.mock('../../services/tripIntel', () => ({
  ...jest.requireActual('../../services/tripIntel'), fetchCostEstimate: jest.fn(), readManualBudget: jest.fn(),
}));

const Node = Intl.NumberFormat;
beforeEach(() => {
  jest.spyOn(Intl, 'NumberFormat').mockImplementation(((locale: string, options: object) => new Node(locale, { ...options, roundingMode: 'halfEven' } as object)) as never);
});
afterEach(() => { jest.restoreAllMocks(); });

it('a half is rounded up in the budget, in its categories and in the estimate', async () => {
  jest.mocked(fetchCostEstimate).mockResolvedValue({
    available: true, days: 3, tier: 'mid', currency: 'USD', perDay: { low: 80.5, mid: 120, high: 200.5 }, total: { low: 242.5, mid: 360, high: 602.5 },
    assumptions: [], confidence: 'high', lastVerifiedAt: null, disclaimer: '',
  } as never);
  jest.mocked(readManualBudget).mockResolvedValue({ state: 'ok', budget: { tripId: 't1', currency: 'USD', totalBudget: 2.5, spent: null, breakdown: { food: 0.5 }, updatedAt: null } } as never);
  const dollars = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(n);
  expect([dollars(2.5), dollars(3.5)]).toEqual(['$2', '$4']); // CONTROL: the iPhone's rule

  const ui = await render(<TripBudgetSection tripId="t1" isOwnerOrCohost isOwner />);
  expect(await ui.findByText('$3')).toBeTruthy();
  expect(ui.getByText('$81 to $201')).toBeTruthy();
  expect(ui.getByText('$243 to $603')).toBeTruthy();
  await fireEvent.press(ui.getByText('Breakdown'));
  expect(ui.getByText('$1')).toBeTruthy();
  await fireEvent.press(ui.getByLabelText('Edit budget breakdown'));
  await fireEvent.changeText(ui.getByLabelText('food budget'), '4.5');
  expect(ui.getByText('$5')).toBeTruthy(); // the total that was entered
  expect(ui.getByText('+$2 over')).toBeTruthy();
});
