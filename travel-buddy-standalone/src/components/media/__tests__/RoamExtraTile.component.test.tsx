/** RoamExtraTile — an event and a hidden gem among the posts: what they say, where they lead and what is reported. */
import React from 'react';
import { StyleSheet } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';

// NOTE: intentional stub — the recorder sends to the server; only what it is handed is under test.
const mockRecord = jest.fn();
jest.mock('../../../services/mediaInteractions.ts', () => ({ mediaSignalRecorder: (...args: unknown[]) => mockRecord(...args) }));
// NOTE: intentional stubs — pictures have their own suites.
jest.mock('../../events/EventPhoto.tsx', () => ({ EventPhoto: () => null }));
jest.mock('../../ui/CityPhoto.tsx', () => ({ CityPhoto: ({ children }: any) => children ?? null }));
jest.mock('../../ui/DisplayMediaImage.tsx', () => ({ DisplayMediaImage: () => null }));

import { RoamExtraTile, extraTileHeight, ticketWords } from '../RoamExtraTile.tsx';
import { orderExtras, type RoamExtra } from '../roamWeave.ts';
import type { EventListItem } from '../../../services/events.ts';
import type { GemsFeedItem } from '../../../hooks/useGemsFeed.ts';
import { brand } from '../../../theme/brand.ts';

const NOW = Date.parse('2026-12-30T09:20:00Z'), at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const eventExtra = (over: object = {}) => orderExtras([{
  id: 'e1', title: 'Night market walk', city: 'Tokyo', locationName: 'Shibuya', timezone: 'Asia/Tokyo', startsAt: at(-20), endsAt: at(70),
  category: 'food', coverUrl: 'https://example.com/a.jpg', state: 'open', isHost: false, myRsvp: null, goingCount: 4, ...over,
} as unknown as EventListItem], [], NOW)[0]!;
const gemExtra = (over: object = {}): RoamExtra => ({ kind: 'gem', key: 'gem:m1', gem: {
  id: 'm1', gemId: 'g 1', caption: null, tags: [], creator: { id: 'c' }, media: [{ id: 'p', type: 'image', url: 'https://example.com/b.jpg', thumbnailUrl: null, provenanceLabel: null }],
  location: { name: 'The quiet roof', city: 'Tokyo', canonicalPlaceId: 'place-1', placeType: 'view' }, ...over,
} as unknown as GemsFeedItem });
const tile = (extra: RoamExtra, now = NOW) => <RoamExtraTile extra={extra} width={175} height={extraTileHeight(extra, 175, 1)} fontScale={1} now={now} near />;
const ground = (name: string | RegExp) => StyleSheet.flatten(screen.getByRole('button', { name }).props.style).backgroundColor;

const push = jest.fn();
beforeEach(() => { push.mockClear(); mockRecord.mockClear(); router.push = push as typeof router.push; });

it('a ticket is orange while the event is on, says how long, and opens the event', async () => {
  await render(tile(eventExtra()));
  expect(ground('Event: Night market walk, Shibuya')).toBe(brand.orange);
  expect(screen.getByText('On now')).toBeTruthy();
  expect(screen.getByText('1 h 10 min left')).toBeTruthy();
  expect(screen.getByText('Shibuya')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Event: Night market walk, Shibuya' }));
  expect(push).toHaveBeenCalledWith('/event/e1');
  expect(mockRecord).not.toHaveBeenCalled(); // the server reports what it serves, as for the Events tab
});

it('it is ink before the start, and says so when it ended while it was on the screen', async () => {
  const ui = await render(tile(eventExtra({ startsAt: at(25), endsAt: null, state: 'full' })));
  expect(ground(/^Event/)).toBe(brand.ink);
  expect(screen.getByText('In 25 min')).toBeTruthy();
  expect(screen.getByText('Full · Shibuya')).toBeTruthy();
  await ui.rerender(tile(eventExtra(), NOW + 71 * 60_000));
  expect(ground(/^Event/)).toBe(brand.soft);
  expect(screen.getByText('Ended')).toBeTruthy();
});

it('names the day of an event that is not today', () => {
  const extra = eventExtra({ startsAt: at(24 * 60), endsAt: null });
  if (extra.kind !== 'event') throw new Error('not an event');
  expect(ticketWords(extra.activity, NOW)).toEqual({ state: 'Thu, Dec 31', big: expect.stringMatching(/^6:20/) });
});

it('keeps the note of a cover that is not of the event', async () => {
  await render(tile(eventExtra({ coverDisclaimerRequired: true, coverDisclaimerText: 'Illustrative image' })));
  expect(screen.getByText(/illustrative/i)).toBeTruthy();
});

it('a gem opens its page and is reported as opened from the grid, once', async () => {
  await render(tile(gemExtra()));
  expect(screen.getByText('The quiet roof')).toBeTruthy();
  expect(screen.getByText('Tokyo')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Hidden gem: The quiet roof' }));
  expect(push).toHaveBeenCalledWith('/gems/g%201');
  expect(mockRecord).toHaveBeenCalledTimes(1);
  expect(mockRecord).toHaveBeenCalledWith('gem_open', expect.objectContaining({ surface: 'grid_gems' }));
});

it('says when the picture of a gem is only an illustration', async () => {
  await render(tile(gemExtra({ media: [{ id: 'p', type: 'image', url: 'https://example.com/b.jpg', thumbnailUrl: null, provenanceLabel: 'illustrative' }] })));
  expect(screen.getByText('Illustrative image')).toBeTruthy();
});

it('says the same when it has no picture of its own and shows the city instead', async () => {
  await render(tile(gemExtra({ media: [] })));
  expect(screen.getByText('Illustrative image')).toBeTruthy();
  expect(screen.queryByText('Tokyo')).toBeNull();
});

it('grows with the text size, so that no word is cut at the largest', () => {
  for (const extra of [eventExtra(), gemExtra()]) {
    expect(extraTileHeight(extra, 148, 2)).toBeGreaterThan(extraTileHeight(extra, 148, 1));
  }
});
