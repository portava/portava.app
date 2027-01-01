/** The story opens what it shows, says so when a part of it is missing, and never calls an unread passport empty. */
import React from 'react';
import { StyleSheet } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { buildTravelStory, type TravelStoryInput } from '../travelStory.ts';
import { PassportStory, type PassportStoryProps } from '../PassportStory.tsx';

jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn() } }));
// NOTE: the private style of a stamp is read from the server; the stamp itself is what is drawn here.
jest.mock('../../../hooks/useStampStyle.ts', () => ({ useStampStyle: (stamp: unknown) => ({ stamp }) }));
// NOTE: only the bridge to the screen reader is replaced.
jest.mock('../../../platform/input-assistance/components/a11yFocus.ts', () => ({
  ...jest.requireActual('../../../platform/input-assistance/components/a11yFocus.ts'),
  moveAccessibilityFocusTo: jest.fn(() => true),
}));
const { router } = jest.requireMock('expo-router'), { moveAccessibilityFocusTo } = jest.requireMock('../../../platform/input-assistance/components/a11yFocus.ts');

const NOW = Date.parse('2026-12-30T12:00:00Z');
const stamp = (id: string, city: string, earnedAt: string) => ({ id, kind: 'city' as const, label: city, city, country: 'Japan', earnedAt, verification: 'verified' as const });
const full: TravelStoryInput = {
  stamps: [stamp('s1', 'Tokyo', '2026-12-26T10:00:00Z'), stamp('s2', 'Osaka', '2026-11-02T10:00:00Z'), stamp('s3', 'Seoul', '2026-09-02T10:00:00Z'), stamp('s4', 'Lisbon', '2026-07-02T10:00:00Z'), stamp('s5', 'Istanbul', '2026-03-02T10:00:00Z')] as never,
  postcards: [{ id: 'c1', userId: 'u', mediaUrl: 'https://x.test/c1.jpg', media: [], caption: 'The whole city hums.', locationName: null, locationCity: 'Tokyo', locationCountry: 'Japan', createdAt: '2026-12-27T10:00:00Z', postId: 'post-1' }] as never,
  memories: [{ id: 'm1', title: 'First snow', city: 'Tokyo', country: 'Japan', photoUrl: null, earnedAt: '2026-12-28T10:00:00Z' }],
  trips: [{ id: 't1', title: 'Kyoto in the cold', destinationCity: 'Kyoto', destinationCountry: 'Japan', startDate: '2027-01-19', endDate: '2027-01-25', status: 'upcoming' },
    { id: 't2', title: 'Later', destinationCity: 'Lisbon', destinationCountry: 'Portugal', startDate: '2027-04-19', endDate: '2027-04-25', status: 'upcoming' }],
  currentCity: 'Tokyo', joinedAt: '2025-09-03T10:00:00Z',
};
const none: TravelStoryInput = { stamps: [], postcards: [], memories: [], trips: [], joinedAt: '2025-09-03T10:00:00Z' };
const show = (input: TravelStoryInput, props: Partial<PassportStoryProps> = {}) => render(<PassportStory story={buildTravelStory(input, NOW)} now={NOW} name={null} {...props} />);

beforeEach(() => jest.clearAllMocks());

it('tells what comes next, where the traveler is and where they came from', async () => {
  const onOpenStamp = jest.fn(), onOpenMemory = jest.fn(), onOpenTrips = jest.fn();
  await show(full, { onOpenStamp, onOpenMemory, onOpenTrips });
  expect(screen.getByText('Next stop in 20 days')).toBeTruthy();
  expect(screen.getByText('Here now')).toBeTruthy();
  await fireEvent.press(screen.getByText('1 more planned'));
  expect(onOpenTrips).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByRole('button', { name: 'Tokyo stamp, Verified' }));
  expect(onOpenStamp.mock.calls[0][0].id).toBe('s1');
  await fireEvent.press(screen.getByRole('button', { name: 'Memory: First snow' }));
  expect(onOpenMemory.mock.calls[0][0].id).toBe('m1');
  await fireEvent.press(screen.getAllByRole('button', { name: /^Postcard: The whole city hums\./ })[0]);
  expect(router.push).toHaveBeenCalledWith('/post/post-1');
});

it('opens four chapters, then reads on to the first day', async () => {
  await show(full, { onOpenStamp: jest.fn() });
  expect(screen.queryByText('Istanbul')).toBeNull();
  expect(screen.queryByText('You joined Rumazi')).toBeNull();
  await fireEvent.press(screen.getByTestId('passport-story-more'));
  expect(screen.getByTestId('passport-story-chapter-4')).toBeTruthy();
  expect(screen.getByText('You joined Rumazi')).toBeTruthy();
  expect(screen.getByText('September 3, 2025')).toBeTruthy();
});

it('"+N" shows the other stamps of the chapter in their place, and opens none of them', async () => {
  const onOpenStamp = jest.fn();
  const stamps = Array.from({ length: 9 }, (_, i) => stamp(`t${i}`, `Tokyo ${i}`, `2026-12-${26 - i}T10:00:00Z`)).map((s) => ({ ...s, city: 'Tokyo' }));
  await show({ ...none, stamps: stamps as never }, { onOpenStamp });
  const more = screen.getByRole('button', { name: /^\d+ more stamps?$/ });
  expect(screen.queryByRole('button', { name: /^Tokyo 8 stamp/ })).toBeNull();
  await fireEvent.press(more);
  expect(screen.getByRole('button', { name: /^Tokyo 8 stamp/ })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /more stamps?$/ })).toBeNull();
  expect(onOpenStamp).not.toHaveBeenCalled();
});

it('a chapter with more than three memories says how many more there are, and shows them in their place', async () => {
  const onOpenMemory = jest.fn(), memories = Array.from({ length: 5 }, (_, i) => ({ ...full.memories[0], id: `m${i}`, title: `Memory ${i}`, earnedAt: `2026-12-${28 - i}T10:00:00Z` }));
  await show({ ...none, memories }, { onOpenMemory });
  expect(screen.getAllByRole('button', { name: /^Memory: / })).toHaveLength(3);
  await fireEvent.press(screen.getByRole('button', { name: '2 more memories' }));
  expect(screen.getAllByRole('button', { name: /^Memory: / })).toHaveLength(5);
  expect(screen.queryByRole('button', { name: /more memor/ })).toBeNull();
  expect(onOpenMemory).not.toHaveBeenCalled();
});

it('a screen reader goes on at the first memory, or stamp, that appeared, because the button it was on is gone', async () => {
  jest.useFakeTimers();
  try {
    const memories = Array.from({ length: 5 }, (_, i) => ({ ...full.memories[0], id: `m${i}`, title: `Memory ${i}`, earnedAt: `2026-12-${28 - i}T10:00:00Z` }));
    const stamps = Array.from({ length: 9 }, (_, i) => ({ ...stamp(`t${i}`, `Tokyo ${i}`, `2026-12-${26 - i}T10:00:00Z`), city: 'Tokyo' }));
    await show({ ...none, memories, stamps: stamps as never }, { onOpenStamp: jest.fn(), onOpenMemory: jest.fn() });
    const pressed = async (name: RegExp) => {
      moveAccessibilityFocusTo.mockClear();
      const before = new Set(screen.getAllByRole('button').map(b => b.props.accessibilityLabel));
      await fireEvent.press(screen.getByRole('button', { name }));
      await act(async () => { jest.advanceTimersByTime(400); });
      expect(moveAccessibilityFocusTo).toHaveBeenCalledTimes(1);
      const firstNew = screen.getAllByRole('button').map(b => b.props.accessibilityLabel).find(label => !before.has(label));
      expect(moveAccessibilityFocusTo.mock.calls[0][0].props.accessibilityLabel).toBe(firstNew);
      return firstNew;
    };
    expect(await pressed(/^2 more memories$/)).toBe('Memory: Memory 3');
    expect(await pressed(/^\d+ more stamps?$/)).toMatch(/^Tokyo \d stamp/);
  } finally { jest.useRealTimers(); }
});

it('says that older stamps are in the collection when it was not sent them', async () => {
  await show({ ...full, stamps: full.stamps.slice(0, 1), trips: [] }, { name: 'Ingrid', olderStamps: 8 });
  expect(screen.getByText('8 earlier stamps are in the collection below.')).toBeTruthy();
  expect(screen.getByText('Ingrid joined Rumazi')).toBeTruthy();
  // The month, as on every page about somebody else. The day is for the traveler themselves.
  expect(screen.getByText('September 2025')).toBeTruthy();
  expect(screen.queryByText('September 3, 2025')).toBeNull();
  // A visitor sees the stamp. It has no page they may open.
  expect(screen.queryByRole('button', { name: 'Tokyo stamp, Verified' })).toBeNull();
  expect(screen.getByLabelText('Tokyo stamp, Verified')).toBeTruthy();
});

it('gives a new traveler the first page, and a visitor no buttons on it', async () => {
  const onPlanTrip = jest.fn(), onAddPostcard = jest.fn();
  const ui = await show(none, { onPlanTrip, onAddPostcard });
  await fireEvent.press(screen.getByText('Plan your first trip'));
  await fireEvent.press(screen.getByText('Send a postcard'));
  expect([onPlanTrip.mock.calls.length, onAddPostcard.mock.calls.length]).toEqual([1, 1]);
  await ui.unmount();
  await show(none, { name: 'Jo' });
  expect(screen.getByText('Jo has not shared a stamp, a postcard or a trip with you.')).toBeTruthy();
  expect(screen.queryAllByRole('button')).toHaveLength(0);
});

it('does not call a passport empty that it could not read', async () => {
  const onRetry = jest.fn();
  await show(none, { unreadable: true, onRetry, onPlanTrip: jest.fn() });
  expect(screen.getByTestId('passport-story-unreadable')).toBeTruthy();
  expect(screen.queryByText('Page one is yours')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Try again, load the story' }));
  expect(onRetry).toHaveBeenCalledTimes(1);
});

it('waits without claiming anything', async () => {
  await show(none, { loading: true });
  expect(screen.getByTestId('passport-story-loading').props.accessibilityState).toMatchObject({ busy: true });
  expect(screen.queryByText('Page one is yours')).toBeNull();
});

it('the row of postcards does not cut the shadow of its cards', async () => {
  const card = full.postcards[0]!;
  await show({ ...full, postcards: [card, { ...card, id: 'c2', caption: 'Worth the alarm.' }] as never });
  let row = screen.getByRole('button', { name: 'Postcard: Worth the alarm.' });
  const { shadowRadius, shadowOffset } = StyleSheet.flatten(typeof row.props.style === 'function' ? row.props.style({ pressed: false }) : row.props.style);
  while (!row.props.contentContainerStyle) row = row.parent!;
  const { paddingBottom } = StyleSheet.flatten(row.props.contentContainerStyle);
  expect(paddingBottom).toBeGreaterThanOrEqual(shadowRadius + shadowOffset.height);
});
