/** The home page shows the events of a picked city: their hour and their part of the day are those of the city's clock. */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react-native';
// NOTE: intentional stub — not under test here.
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
// NOTE: intentional stub — not under test here.
jest.mock('../compass/HideCardMenu.tsx', () => ({ HideCardMenu: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../HighlightRing.tsx', () => ({ HighlightRing: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../HighlightViewer.tsx', () => ({ HighlightViewer: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../hooks/useHighlightRingState.ts', () => ({ useHighlightRingState: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../features/eventMenu/useVisibleEvent.ts', () => ({ useVisibleEvent: () => null }));
jest.mock('../../features/eventMenu/EventMenuScrollView.tsx', () => { const { View } = jest.requireActual('react-native'); return { EventMenuScrollView: ({ children }: any) => <View>{children}</View> }; });
import { ExploreTodaySection } from '../ExploreTodaySection.tsx';
import { mapApiEvent } from '../../hooks/cityPulseUtils.ts';

const TOKYO = 'Asia/Tokyo', NOTE = Intl.DateTimeFormat().resolvedOptions().timeZone === TOKYO ? '' : ' (Tokyo time)'; // a phone on that clock needs no note
const plain = { normalizer: (s: string) => s.replace(/\u202f/g, ' ') };
const event = (id: string, startsAt: string, timezone: string | null = TOKYO) => mapApiEvent({ id, title: id, startsAt, timezone, goingCount: 3 }, 'Tokyo', 'tokyo');
beforeEach(() => jest.useFakeTimers({ now: Date.parse('2026-12-26T10:30:00Z'), advanceTimers: true })); // 19:30 in Tokyo
afterEach(() => jest.useRealTimers());

it('opens on the part of the day it is there, with the hours there', async () => {
  await render(<ExploreTodaySection city="Tokyo" events={[event('Jazz', '2026-12-26T11:00:00Z'), event('Breakfast', '2026-12-26T23:00:00Z')]} />);
  expect([screen.getByText(`8:00 PM${NOTE} · 3 going`, plain), ...screen.getAllByText(`8:00 PM${NOTE}`, plain)].length).toBe(NOTE ? 2 : 3); // happening now, the card of the evening, and without a note the list
  expect(screen.getAllByText('Jazz')).toHaveLength(3);
  expect(screen.getAllByText('Breakfast')).toHaveLength(1); // only in the list of the whole day
  await fireEvent.press(screen.getByText('Morning'));
  expect(screen.getAllByText('Breakfast')).toHaveLength(2);
});
it('says the day of an event that is not today there', async () => {
  await render(<ExploreTodaySection city="Tokyo" events={[event('Jazz', '2026-12-26T11:00:00Z'), event('Breakfast', '2026-12-26T23:00:00Z')]} />);
  expect(screen.getByText('Sun, Dec 27 · 3 going')).toBeTruthy();
  expect(screen.getAllByText('8:00 PM', plain).length).toBe(NOTE ? 1 : 2); // the narrow column stays narrow
});
it('reads like before for an event on the clock of this phone', async () => {
  const hour = new Date('2026-12-26T11:00:00Z').toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  await render(<ExploreTodaySection city="Here" events={[event('Show', '2026-12-26T11:00:00Z', Intl.DateTimeFormat().resolvedOptions().timeZone)]} />);
  expect(screen.getByText(`${hour} · 3 going`)).toBeTruthy();
  expect(screen.getAllByText(hour)).toHaveLength(2);
  expect(screen.getAllByText('3 going')).toHaveLength(2);
  expect(screen.queryByText(/ time\)/)).toBeNull();
});
