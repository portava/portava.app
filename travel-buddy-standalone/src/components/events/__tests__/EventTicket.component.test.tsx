/** The ticket of an event says everything the card before it said: the state in words, whose clock it is, and what the viewer can do. */
import React from 'react';
import { StyleSheet } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { EventTicket } from '../EventTicket.tsx';
import { eventWhen } from '../../../lib/eventDateTime.ts';

// NOTE: intentional stub — no account session or image network in this test.
jest.mock('../../../lib/supabase.ts', () => ({ supabase: null, isSupabaseConfigured: false }));
// NOTE: intentional stub — the real one asks the app's own server for a signed address.
jest.mock('../../CachedImage', () => ({ CachedImage: () => null }));

const at = '2027-05-01T18:00:00Z';
const ticket = (more: Partial<React.ComponentProps<typeof EventTicket>> = {}) => (
  <EventTicket id="e" title="Walk" state="open" startsAt={at} timezone="Europe/Lisbon" city="Lisbon" goingCount={3} onPress={jest.fn()} {...more} />
);

it.each([['cancelled', 'Cancelled'], ['full', 'Full'], ['waitlist', 'Waitlist'], ['started', 'Happening now'], ['completed', 'Completed']])('an event that is %s says so in words', async (state, word) => {
  await render(ticket({ state }));
  expect(screen.getByRole('button', { name: 'Walk, Lisbon', value: { text: `${word}, ${eventWhen(at, 'Europe/Lisbon')}, 3 going` } })).toBeTruthy();
  expect(screen.getByText(word)).toBeTruthy();
});

it('prints the day in large figures, with the hour on the clock of the place', async () => {
  await render(ticket({ maxAttendees: 12, category: 'food' }));
  expect(screen.getByText('1')).toBeTruthy();
  expect(screen.getByText('May')).toBeTruthy();
  expect(screen.getByText(/^Sat, 7:00.PM/)).toBeTruthy();
  expect(screen.getByText('3/12 going')).toBeTruthy();
  expect(screen.getByText('Food')).toBeTruthy();
});

it('an event without a time has no date to print', async () => {
  await render(ticket({ startsAt: null }));
  expect(screen.getByText('Date TBD')).toBeTruthy();
});

it('answering, saving and opening are three buttons', async () => {
  const press = { onPress: jest.fn(), onRsvp: jest.fn(), onToggleSave: jest.fn() };
  const view = await render(ticket(press));
  await fireEvent.press(screen.getByLabelText('RSVP to event'));
  await fireEvent.press(screen.getByLabelText('Save event'));
  expect([press.onRsvp, press.onToggleSave, press.onPress].map(call => call.mock.calls.length)).toEqual([1, 1, 0]);
  await view.rerender(ticket({ ...press, isSaved: true, myRsvp: 'going' }));
  expect(screen.getByLabelText('Unsave event')).toBeTruthy();
  expect(screen.getByText('Going')).toBeTruthy();
  expect(screen.queryByLabelText('RSVP to event')).toBeNull();
});

it.each([[{ hosting: true, onRsvp: jest.fn() }, 'You host this'], ...[['maybe', 'Maybe'], ['interested', 'Interested'], ['cant_go', "Can't go"]].map(([myRsvp, word]) => [{ myRsvp, onRsvp: jest.fn() }, word] as const)] as const)('nobody is asked twice: %j', async (more, words) => {
  await render(ticket(more));
  expect(screen.getByText(words)).toBeTruthy();
  expect(screen.queryByText('RSVP')).toBeNull();
});

it.each(['full', 'completed', 'cancelled'])('there is no RSVP for an event that is %s', async (state) => {
  await render(ticket({ state, onRsvp: jest.fn() }));
  expect(screen.queryByText('RSVP')).toBeNull();
});

it('a picture that needs one carries its disclaimer', async () => {
  await render(ticket({ coverUrl: 'https://media.test/a.jpg', coverDisclaimerRequired: true, coverDisclaimerText: 'Drawn by a computer.' }));
  await fireEvent.press(screen.getByTestId('image-source-badge'));
  expect(screen.getByText('Drawn by a computer.')).toBeTruthy();
});

it('the paper is the state: orange for one that is on now, ink for one to come', async () => {
  const paper = () => StyleSheet.flatten((screen.toJSON() as any).props.style).backgroundColor;
  const view = await render(ticket());
  const ahead = paper();
  await view.rerender(ticket({ state: 'started' }));
  expect(paper()).not.toBe(ahead);
});
