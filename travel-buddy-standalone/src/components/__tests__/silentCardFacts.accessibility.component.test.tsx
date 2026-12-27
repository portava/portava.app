/**
 * A card with a label of its own hides the texts drawn inside it. So each text it
 * draws has to be in the label, the value or the hint of the card, or a price, a
 * date, "Closed" or "Verified" is only there for those who see it.
 */
import React from 'react';
import { render, screen, within } from '@testing-library/react-native';
import { ProfileCard } from '../cards/ProfileCard.tsx';
import { PlaceCard } from '../cards/PlaceCard.tsx';
import { TripCard } from '../cards/TripCard.tsx';
import { MediaCard } from '../cards/MediaCard.tsx';
import { PassportStampsRail } from '../PassportStampsRail.tsx';
import { ActiveCallPill } from '../calls/ActiveCallPill.tsx';
import { VisibilityPicker } from '../intel/VisibilityPicker.tsx';
import { MapHeader } from '../map/MapHeader.tsx';
import { LivePulseCard } from '../map/LivePulseCard.tsx';
import { PassportQuickLinks } from '../passport/PassportQuickLinks.tsx';
import { ChangingNowCard } from '../../features/media/components/ChangingNowCard.tsx';
import { CityVisualPulse } from '../../features/media/components/CityVisualPulse.tsx';
import { ExperienceMosaic } from '../../features/media/components/ExperienceMosaic.tsx';
import { PerspectiveTile } from '../../features/media/components/PerspectiveTile.tsx';

// NOTE: intentional stub — no account session or image network in this test.
jest.mock('../../lib/supabase.ts', () => ({ supabase: null, isSupabaseConfigured: false }));
// NOTE: intentional stub — render the fallback without issuing a media request.
jest.mock('../../services/mediaUrl.ts', () => ({ ...jest.requireActual('../../services/mediaUrl.ts'), useHydratedMedia: () => ({ resolved: {} }) }));
// NOTE: intentional stub — force a deterministic fallback thumbnail.
jest.mock('../../hooks/useEntityHeaderImage.ts', () => ({ useEntityHeaderImage: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

type Node = ReturnType<typeof screen.getByRole>;
const words = (children: unknown): string => Array.isArray(children) ? children.map(words).join('')
  : typeof children === 'string' || typeof children === 'number' ? String(children)
  : React.isValidElement<{ children?: unknown }>(children) ? words(children.props.children) : '';

/** Each part of each text the control draws is spoken with it. Returns how many texts there were. */
function expectAllSpoken(control: Node): number {
  const said = [control.props.accessibilityLabel, control.props.accessibilityValue?.text, control.props.accessibilityHint].filter(Boolean).join(', ').toLowerCase();
  const drawn = within(control).getAllByText(/[a-z0-9]/i, { includeHiddenElements: true }).map((text) => words(text.props.children));
  for (const text of drawn) for (const part of text.split(/·|\n/)) expect(said).toContain(part.trim().toLowerCase());
  return drawn.length;
}

it('a person: verified, and the trust score', async () => {
  await render(<ProfileCard id="rae" displayName="Rae Moss" handle="rae" trustScore={82} isVerified onPress={jest.fn()} />);
  expect(screen.getByRole('button', { name: 'Rae Moss @rae', value: { text: 'Verified, Trust score: 82' } })).toBeTruthy();
});

it('a place: rating, worth it, open or closed, distance', async () => {
  await render(<PlaceCard id="p" name="Teahouse" category="cafe" area="Alfama" isOpen={false} distance="400 m" avgRating={4.6} reviewCount={12} worthItCount={3} onPress={jest.fn()} />);
  expect(expectAllSpoken(screen.getByRole('button', { name: 'Teahouse, cafe, Alfama' }))).toBeGreaterThanOrEqual(7);
  expect(screen.getByRole('button', { value: { text: 'Closed, Rated 4.6 (12), 3 worth it, 400 m' } })).toBeTruthy();
});

it('a trip: status, dates and members', async () => {
  await render(<TripCard id="t" title="Autumn" destinationCity="Tokyo" startDate="2020-10-02" endDate="2020-10-20" status="cancelled" memberCount={4} onPress={jest.fn()} />);
  const trip = screen.getByRole('button', { name: 'Autumn, Tokyo' });
  expect(within(trip).getByText('CANCELLED')).toBeTruthy();
  expect(expectAllSpoken(trip)).toBeGreaterThanOrEqual(5);
});

it('a picture or video: which of the two, how long, whose', async () => {
  await render(<MediaCard id="m" title="Harbour" mediaType="video" durationSeconds={65} creatorHandle="rae" onPress={jest.fn()} />);
  expect(screen.getByRole('button', { name: 'Harbour', value: { text: 'Video, 1:05, @rae' } })).toBeTruthy();
});

it('a perspective: its age, and that it is a video', async () => {
  const media = { id: 'm', mediaType: 'video', thumbnailUrl: null, observationClass: 'observed', freshness: 'recent', freshnessLabel: 'Updated 4m ago' } as never;
  await render(<PerspectiveTile media={media} perspectiveLabel="Street" onOpen={jest.fn()} />);
  expect(screen.getByRole('button', { name: 'Street perspective', value: { text: 'Video, Updated 4m ago' } })).toBeTruthy();
});

it('an experience: its state, how much of it there is and how fresh it is', async () => {
  const experience = { id: 'x', title: 'Night market', placeIds: [], currentState: 'typical', perspectiveCount: 1, contributorCount: 2, freshness: 'historical', heroMedia: [] } as never;
  await render(<ExperienceMosaic experiences={[experience]} onOpen={jest.fn()} />);
  expect(expectAllSpoken(screen.getByRole('button', { name: 'Night market' }))).toBeGreaterThanOrEqual(4);
});

it('a zone without a live state says how many perspectives it has', async () => {
  await render(<CityVisualPulse zones={[{ id: 'z', name: 'Baixa', state: null, perspectiveCount: 7 }]} onSelectZone={jest.fn()} />);
  expect(screen.getByRole('button', { name: 'Baixa', value: { text: '7 perspectives' } })).toBeTruthy();
});

it('what is changing now: the line under the title', async () => {
  const item = { id: 'c', title: 'Ribeira', subtitle: 'Filling up early', state: null, freshness: 'recent' } as never;
  await render(<ChangingNowCard item={item} onPress={jest.fn()} />);
  expect(screen.getByRole('button', { name: 'Ribeira', value: { text: 'Filling up early' } })).toBeTruthy();
});

it('the header of the map says the district under the city, and that layers were changed', async () => {
  await render(<MapHeader city="Lisbon" area="Alfama" customisedLayerCount={2} />);
  expect(screen.getByRole('button', { name: 'Current area: Lisbon. Change city or area', value: { text: 'Alfama' } })).toBeTruthy();
  expect(screen.getByRole('button', { value: { text: 'Changed' } })).toBeTruthy();
});

it('a call that is being put back together says so', async () => {
  const pill = (reconnecting: boolean) => <ActiveCallPill label="Call with Alex" elapsedSec={65} micMuted={false} reconnecting={reconnecting} onPress={jest.fn()} onToggleMute={jest.fn()} onHangUp={jest.fn()} />;
  const view = await render(pill(true));
  expect(screen.getByRole('button', { name: 'Return to call. Call with Alex', value: { text: 'Reconnecting…' } })).toBeTruthy();
  await view.rerender(pill(false));
  // The running time is not a value: it would be read out anew every second.
  expect(screen.getByRole('button', { name: 'Return to call. Call with Alex' }).props.accessibilityValue?.text).toBeUndefined();
});

it('who may see something: each choice says what it means', async () => {
  await render(<VisibilityPicker value="private" onChange={jest.fn()} />);
  for (const choice of screen.getAllByRole('radio')) expect(expectAllSpoken(choice)).toBeGreaterThanOrEqual(2);
});

it('a passport section says the line under its name', async () => {
  await render(<PassportQuickLinks onShare={jest.fn()} />);
  for (const row of screen.getAllByRole('button')) expect(expectAllSpoken(row)).toBe(2);
});

it('a stamp says when it was earned', async () => {
  await render(<PassportStampsRail isVerified verifiedSince="2024-03-05T00:00:00Z" stamps={[{ id: 's', kind: 'city', label: 'Porto', earnedAt: '2025-06-05T00:00:00Z' } as never]} />);
  expect(screen.getByLabelText('Porto stamp').props.accessibilityValue).toEqual({ text: 'JUN 2025' });
  expect(screen.getByLabelText('Verified Traveler stamp').props.accessibilityValue).toEqual({ text: 'MAR 2024' });
});

it('the live card of the map says how many are there, where and why it is shown', async () => {
  const item = {
    id: 'l', item_type: 'event', item_id: 'e', status_label: 'Happening now', title: 'Rooftop set', subtitle: 'Baixa', city: 'Lisbon', starts_at: null, ends_at: null, people_count: 9,
    user_relationship: 'joined', primary_action: null, secondary_action: null, reason_labels: ['Friends going'], expires_at: null, is_joinable: true,
  } as never;
  await render(<LivePulseCard items={[item]} onDeepLink={jest.fn()} />);
  expect(screen.getByRole('button', { name: 'Happening now: Rooftop set. Show on map', value: { text: '9 here, Baixa, Friends going' } })).toBeTruthy();
});
