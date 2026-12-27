/** An event that is off or full says so in words: drawn, and spoken before the date. The colour of the stripe is not enough. */
import React from 'react';
import { render, screen } from '@testing-library/react-native';
import { EventCard } from '../cards/EventCard.tsx';
import { eventWhen } from '../../lib/eventDateTime.ts';

// NOTE: intentional stub — no account session or image network in this test.
jest.mock('../../lib/supabase.ts', () => ({ supabase: null, isSupabaseConfigured: false }));
// NOTE: intentional stub — force a deterministic fallback thumbnail.
jest.mock('../../hooks/useEntityHeaderImage.ts', () => ({ useEntityHeaderImage: () => null }));

const at = '2027-05-01T18:00:00Z';
const card = (state: string) => <EventCard id="e" title="Walk" state={state} startsAt={at} timezone="Europe/Lisbon" goingCount={3} onPress={jest.fn()} />;

it.each([['cancelled', 'Cancelled'], ['full', 'Full'], ['waitlist', 'Waitlist'], ['started', 'Happening now'], ['completed', 'Completed']])('%s', async (state, word) => {
  await render(card(state));
  expect(screen.getByRole('button', { name: 'Walk', value: { text: `${word}, ${eventWhen(at, 'Europe/Lisbon')}, 3 going` } })).toBeTruthy();
  expect(screen.getByText(word)).toBeTruthy();
});

it('an open event says nothing of it', async () => {
  await render(card('open'));
  expect(screen.getByRole('button', { name: 'Walk', value: { text: `${eventWhen(at, 'Europe/Lisbon')}, 3 going` } })).toBeTruthy();
});
