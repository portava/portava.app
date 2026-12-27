/**
 * What a card or row shows beside its name is spoken with it. An own label hides
 * the texts inside, so a date, an unread dot or the colour of a ring that is not
 * in the label or the value is silent under VoiceOver and TalkBack.
 */
import React from 'react';
import { Text } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { NotificationCard } from '../cards/NotificationCard.tsx';
import { EventCard } from '../cards/EventCard.tsx';
import { HighlightRing } from '../HighlightRing.tsx';
import { MapTab } from '../MapTab';
import { TripsTab } from '../TripsTab.tsx';
import { TripCircle } from '../TripPage.tsx';
import { SettingsRow } from '../settings/SettingsUI.tsx';
import { HiddenGemCard } from '../../features/media/components/HiddenGemCard.tsx';
import { eventWhen } from '../../lib/eventDateTime.ts';

// NOTE: intentional stub — no account session or image network in this test.
jest.mock('../../lib/supabase.ts', () => ({ supabase: null, isSupabaseConfigured: false }));
// NOTE: intentional stub — render the event fallback without issuing a media request.
jest.mock('../../services/mediaUrl.ts', () => ({ ...jest.requireActual('../../services/mediaUrl.ts'), useHydratedMedia: () => ({ resolved: {} }) }));
// NOTE: intentional stub — force a deterministic fallback thumbnail.
jest.mock('../../hooks/useEntityHeaderImage.ts', () => ({ useEntityHeaderImage: () => null }));
// NOTE: intentionally exhaustive — the real hook runs reanimated at module scope.
jest.mock('../../hooks/useBottomInset.ts', () => ({ useBottomInset: () => 0, usePlainBottomInset: () => 0, PlainBottomFiller: () => null }));
let mockViewed = false;
jest.mock('../../hooks/useHighlightRingState.ts', () => ({
  ...jest.requireActual('../../hooks/useHighlightRingState.ts'), useHighlightRingState: () => ({ hasActive: true, allViewed: mockViewed, highlights: [] }),
}));
jest.mock('../../services/map.ts', () => ({
  ...jest.requireActual('../../services/map.ts'), listNearbyUsers: async () => [{ id: 'u', name: 'Rae Moss', handle: 'rae', avatarUrl: null }],
}));
jest.mock('../../services/passportStamps.ts', () => ({ ...jest.requireActual('../../services/passportStamps.ts'), getPassportMap: async () => ({ ok: true, data: { markers: [], countries: [], cities: [] } }) }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: stubs, native date and place pickers belong to the edit form of a trip only.
jest.mock('../DateTimePickerField', () => ({ DatePickerField: () => null }));
jest.mock('../selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: () => null }));

beforeEach(() => { mockViewed = false; });

const notification = (more: object) => ({
  id: 'n', userId: 'u', category: 'trips', eventType: 'invite', priority: 'normal', title: 'Trip invitation', body: 'A new invite',
  actionUrl: null, imageUrl: null, sourceType: null, sourceId: null, actorId: null, metadata: {}, privacyLevel: 'private',
  readAt: null, dismissedAt: null, expiresAt: null, createdAt: new Date(Date.now() - 3 * 3_600_000).toISOString(), ...more,
}) as never;

it('a notification says that it is unread, and when it came', async () => {
  const view = await render(<NotificationCard notification={notification({})} onPress={jest.fn()} />);
  expect(view.getByRole('button', { name: 'Trip invitation', value: { text: 'Unread, 3h ago' } })).toBeTruthy();
  await view.rerender(<NotificationCard notification={notification({ readAt: '2026-01-01T00:00:00Z' })} onPress={jest.fn()} />);
  expect(view.getByRole('button', { name: 'Trip invitation', value: { text: '3h ago' } })).toBeTruthy();
});

it('a ring says whether there is something new in it, and nothing when it has no highlights', async () => {
  const ring = (hasActive: boolean, allViewed: boolean) => (
    <HighlightRing hasActive={hasActive} allViewed={allViewed} size={48} onPress={jest.fn()} accessibilityLabel="Rae"><Text>picture</Text></HighlightRing>
  );
  const view = await render(ring(true, false));
  expect(view.getByRole('button', { name: 'Rae', value: { text: 'New highlights' } })).toBeTruthy();
  await view.rerender(ring(true, true));
  expect(view.getByRole('button', { name: 'Rae', value: { text: 'All viewed' } })).toBeTruthy();
  await view.rerender(ring(false, false));
  expect(view.getByRole('button', { name: 'Rae' }).props.accessibilityValue.text).toBe(''); // no value at all would take the name away on Android
  await view.rerender(<HighlightRing hasActive allViewed={false} mediaType="video/mp4" size={48} onPress={jest.fn()} accessibilityLabel="Rae"><Text>picture</Text></HighlightRing>);
  expect(view.getByRole('button', { name: 'Rae', value: { text: 'New highlights, Video' } })).toBeTruthy(); // the play badge
});

it('a ring in the circle of a trip says whose highlights it opens', async () => {
  await render(<TripCircle cityCount={1} inCity={[{ id: 'u', name: 'Rae Moss', handle: 'rae', avatarUrl: null } as never]} suggested={[]} />);
  expect(screen.getByRole('button', { name: 'Open highlights for Rae Moss' })).toBeTruthy();
});

it('a person in the strip of the passport map: the colour of the ring is spoken', async () => {
  mockViewed = true;
  await render(<MapTab postcards={[]} currentCity="Lisbon" currentUserId="me" />);
  await act(async () => {});
  expect(screen.getByRole('button', { name: 'Open highlights for Rae Moss', value: { text: 'All viewed' } })).toBeTruthy();
});

it('a trip says its dates in the big card and in the timeline', async () => {
  const trip = (id: string, title: string, startDate: string, endDate: string) => ({
    id, title, ownerId: 'o', destinationCity: 'Tokyo', destinationCountry: 'Japan', neighborhoods: [], startDate, endDate, status: 'planning', visibility: 'public', timezone: null, coverUrl: null,
  }) as never;
  await render(<TripsTab isOwner trips={[trip('a', 'Blossom', '2199-03-01', '2199-04-15'), trip('b', 'Autumn', '2020-10-02', '2020-10-20')]} />);
  expect(screen.getByRole('button', { name: 'Upcoming trip: Blossom', value: { text: 'Mar 2199 – Apr 2199' } })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Trip: Autumn', value: { text: 'Oct 2020' } })).toBeTruthy();
});

it('an event says its kind, when it is and how many go', async () => {
  const at = '2027-05-01T18:00:00Z';
  await render(<EventCard id="e" title="Walk" category="outdoors" state="open" startsAt={at} timezone="Europe/Lisbon" goingCount={3} maxAttendees={8} onPress={jest.fn()} />);
  expect(screen.getByRole('button', { name: 'Walk', value: { text: `outdoors, ${eventWhen(at, 'Europe/Lisbon')}, 3/8 going` } })).toBeTruthy();
});

it('a hidden gem says all that its card shows', async () => {
  await render(<HiddenGemCard onOpen={jest.fn()} gem={{
    gemId: 'g', name: 'Back stairs', placeId: null, category: 'viewpoint', neighborhood: 'Alfama', city: 'Lisbon', country: 'Portugal', state: 'overcrowding_risk',
    confidence: { score: 0.6, band: 'likely_current' }, contributionCounts: { still_worth_it: 2 }, verificationLevel: null, lastUpdatedAt: null, imageUrl: null,
  } as never} />);
  const card = screen.getByTestId('hidden-gem-card-g');
  const shown = screen.getAllByText(/./).map((text) => String(text.props.children));
  expect(shown.length).toBeGreaterThanOrEqual(6);
  for (const text of shown) expect(card.props.accessibilityLabel).toContain(text);
});

it('a settings row says the value or the explanation under its title', async () => {
  const open = jest.fn();
  await render(<>
    <SettingsRow title="Preferred language" subtitle="English" onPress={open} />
    <SettingsRow title="Everyone" subtitle="Anybody can see it" accessibilityLabel="Everyone: Anybody can see it" onPress={open} />
    <SettingsRow title="Try again" onPress={open} />
    <SettingsRow title="Export" onPress={open} disabled accessibilityState={{ busy: true }} />
  </>);
  await fireEvent.press(screen.getByRole('button', { name: 'Preferred language', value: { text: 'English' } }));
  expect(open).toHaveBeenCalledTimes(1);
  // Named by its caller with that text already in it: not said twice.
  expect(screen.getByRole('button', { name: 'Everyone: Anybody can see it' }).props.accessibilityValue.text).toBe('');
  expect(screen.getByRole('button', { name: 'Try again' }).props.accessibilityValue.text).toBe('');
  expect(screen.getByRole('button', { name: 'Export', busy: true, disabled: true })).toBeTruthy();
});
