/** The day of the city under the moving top: what is on now and next comes first, and nothing stands there twice in the same form. */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { ExploreTodaySection } from '../../ExploreTodaySection.tsx';
import { MINUTE } from '../cityBeat.ts';
import type { CityEvent } from '../../../types/models.ts';

jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn() } }));

const NOW = Date.parse('2026-12-30T09:00:00Z');
const event = (title: string, minutes: number) => ({ id: title, title, startAt: new Date(NOW + minutes * MINUTE).toISOString(), city: 'Tokyo', timezone: 'Asia/Tokyo', attendeeCount: 3 }) as CityEvent;
beforeEach(() => jest.useFakeTimers({ now: NOW, advanceTimers: true }));
afterEach(() => jest.useRealTimers());
const shown = (names: RegExp) => screen.getAllByText(names).map(one => one.props.children);

it('leaves out of "Happening Now" what moves at the top, and keeps the rest', async () => {
  const events = [event('Run', -10), event('Walk', 20)];
  const view = await render(<ExploreTodaySection events={events} city="Tokyo" now={NOW} above={new Set(['Run'])} />);
  expect(screen.getByText('Happening Now')).toBeTruthy();
  await view.rerender(<ExploreTodaySection events={events} city="Tokyo" now={NOW} above={new Set(['Run', 'Walk'])} />);
  expect(screen.queryByText('Happening Now')).toBeNull();
  expect(screen.getByText('Full Day in Tokyo')).toBeTruthy();
});

it('says what is on and what starts soon, and says it anew with the minute', async () => {
  const events = [event('Run', -10), event('Walk', 20), event('Late', 200)];
  const view = await render(<ExploreTodaySection events={events} city="Tokyo" now={NOW} />);
  expect(screen.getByText('On now')).toBeTruthy();
  expect(screen.getByText('In 20 min')).toBeTruthy();
  await view.rerender(<ExploreTodaySection events={events} city="Tokyo" now={NOW + MINUTE} />);
  expect(screen.getByText('In 19 min')).toBeTruthy();
});

it('puts what is over behind "Show more", unless the top knows that it is still on', async () => {
  const events = [event('Opened early', -180), event('Breakfast', -170), event('Walk', 200)];
  await render(<ExploreTodaySection events={events} city="Tokyo" now={NOW} above={new Set(['Opened early'])} />);
  // Breakfast stands once in "Today Around You" of its own part of the day at most, never as "On now".
  expect(screen.getAllByText('On now')).toHaveLength(1);
  expect(screen.queryByText('Earlier today')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Show 1 more' }));
  expect(screen.getByText('Earlier today')).toBeTruthy();
  expect(shown(/^(Breakfast)$/).length).toBeGreaterThan(0);
  expect(screen.queryByRole('button', { name: /^Show/ })).toBeNull();
});

it('opens a long day with its next hours and shows the rest on request', async () => {
  const events = Array.from({ length: 9 }, (_, i) => event(`E${i}`, 60 * 7 + i));
  await render(<ExploreTodaySection events={events} city="Tokyo" now={NOW} />);
  expect(screen.queryByText('E8')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Show 4 more' }));
  expect(screen.getByText('E8')).toBeTruthy();
});

it('believes the end an event names, whether that is later or sooner than an hour after its start', async () => {
  const endingAt = (one: CityEvent, minutes: number) => ({ ...one, endAt: new Date(NOW + minutes * MINUTE).toISOString() });
  const events = [endingAt(event('Market', -180), 60), endingAt(event('Yoga', -40), -5), event('Walk', 200)];
  await render(<ExploreTodaySection events={events} city="Tokyo" now={NOW} />);
  expect(screen.getByText('Happening Now')).toBeTruthy();
  expect(screen.getAllByText('On now')).toHaveLength(1);
  // Yoga has ended: it waits behind "Show more", with what else is over today.
  expect(screen.queryByText('Earlier today')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Show 1 more' }));
  expect(screen.getByText('Earlier today')).toBeTruthy();
});
