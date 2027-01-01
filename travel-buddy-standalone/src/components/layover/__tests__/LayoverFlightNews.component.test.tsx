/** The short way from the flight times to "Your flight": what it says, and where it goes. */
import React from 'react';
import { Platform } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { LayoverFlightNews } from '../LayoverFlightNews.tsx';
import { goToPart } from '../goToPart.ts';

const mockFocus = jest.fn();
// NOTE: intentional stub: it hands a native handle to the operating system, which a test has not got.
jest.mock('../../../platform/input-assistance/components/a11yFocus.ts', () => ({ moveAccessibilityFocusTo: (...args: unknown[]) => mockFocus(...args) }));

const ledger = (state: string) => ({ status: 'known', state, source: 'ledger', reportedBy: 'traveller', recordedAt: '2026-09-08T10:00:00.000Z', recovery: null });
const none = { status: 'known', state: 'CONNECTION', source: 'default', reportedBy: null, recordedAt: null, recovery: null };

const DEPARTS = '2026-09-08T14:00:00.000Z';
beforeEach(() => mockFocus.mockClear());

test('one button with its own words, that takes one press', async () => {
  const onPress = jest.fn();
  await render(<LayoverFlightNews disruption={none} departureTime={DEPARTS} timezone="Asia/Bangkok" on="ink" onPress={onPress} />);
  expect(screen.getByRole('button', { name: /Has your flight changed\?/ })).toBeTruthy();
  await fireEvent.press(screen.getByTestId('layover-flight-news'));
  expect(onPress).toHaveBeenCalledTimes(1);
});

test.each(['ink', 'line', 'orange'] as const)('a delay that is recorded is named with its time at the airport, on %s', async (on) => {
  await render(<LayoverFlightNews disruption={ledger('DELAYED')} departureTime={DEPARTS} timezone="Asia/Bangkok" on={on} onPress={() => {}} />);
  expect(screen.getByTestId('layover-flight-news-title')).toHaveTextContent(/^Delay recorded at 5:00\sPM$/);
  expect(screen.queryByText(/Has your flight changed/)).toBeNull();
});

test('it scrolls to the name of the chapter, at once, and a screen reader goes on from there', () => {
  const inside = {}, scrollTo = jest.fn();
  const name = { measureLayout: jest.fn((_in: unknown, done: (x: number, y: number) => void) => done(0, 4210)) };
  goToPart({ getInnerViewRef: () => inside, scrollTo } as never, name as never);
  expect(name.measureLayout).toHaveBeenCalledWith(inside, expect.any(Function), expect.any(Function));
  expect(scrollTo).toHaveBeenCalledWith({ y: 4196, animated: false });
  expect(mockFocus).toHaveBeenCalledWith(name);
});

test('a place that cannot be measured still gets the focus', () => {
  const name = { measureLayout: jest.fn((_in: unknown, _done: unknown, failed: () => void) => failed()) };
  goToPart({ getInnerViewRef: () => ({}), scrollTo: jest.fn() } as never, name as never);
  goToPart(null, name as never);
  expect(mockFocus).toHaveBeenCalledTimes(2);
  expect(() => goToPart(null, null)).not.toThrow();
});

test('in a browser the element itself moves into view and takes the focus', () => {
  const os = Platform.OS, name = { scrollIntoView: jest.fn(), focus: jest.fn() };
  Platform.OS = 'web' as typeof Platform.OS;
  try { goToPart(null, name as never); } finally { Platform.OS = os; }
  expect(name.scrollIntoView).toHaveBeenCalledWith({ block: 'start' });
  expect(name.focus).toHaveBeenCalledWith({ preventScroll: true });
  expect(mockFocus).not.toHaveBeenCalled();
});
