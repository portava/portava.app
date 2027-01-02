/**
 * The second line of a card, the number on a button, the "…ing" of a request that is out: a control with a label of
 * its own hides what is drawn in it, so each of them has to be in its value or its state. What is not drawn, a name
 * that may not be shown above all, is not spoken either. The guard silentFacts.test.ts looks for more of them.
 */
import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { TravelerClusterMarkers } from '../discovery/TravelerMapLayer.tsx';
import { DiscoveryEventPostCard } from '../discovery/DiscoveryEventPostCard.tsx';
import { EventDiscoveryCard } from '../EventDiscoveryCard.tsx';
import { MemberPresenceMarker } from '../map/CheckpointPin.tsx';
import { PassportHero } from '../PassportHero.tsx';
import { PassportTravelInfoSection } from '../passport/PassportTravelInfoSection.tsx';
import { StampDetailArtwork } from '../StampDetailArtwork.tsx';
import { CompassTelegraphTray } from '../CompassTelegraphTray.tsx';
import { LinkPreviewCard } from '../../features/telegraph/linkPreview/LinkPreviewCard.tsx';
import { SharedMessageMedia } from '../../features/telegraph/sharing/SharedMessageMedia.tsx';
import { CrewSharesInView } from '../../features/trips/crew/CrewSharesInView.tsx';
import { spokenCount } from '../../lib/unreadCount.ts';

// NOTE: intentional stub — no account session or image network in this test.
jest.mock('../../lib/supabase.ts', () => ({ supabase: null, isSupabaseConfigured: false }));
// NOTE: intentional stub — render the fallback without issuing a media request.
jest.mock('../../services/mediaUrl.ts', () => ({ ...jest.requireActual('../../services/mediaUrl.ts'), useHydratedMedia: () => ({ resolved: {} }) }));
// NOTE: intentionally exhaustive — the native map; a marker only places its child.
jest.mock('@maplibre/maplibre-react-native', () => ({ Marker: ({ children }: { children: React.ReactNode }) => children }));
jest.mock('../../services/entryRequirements.ts', () => ({
  ...jest.requireActual('../../services/entryRequirements.ts'),
  fetchTripEntryRequirements: async () => ({ disclaimer: 'Check with the embassy.', travelers: [{ self: true, status: 'visa_required' }] }),
}));
jest.mock('../../services/countryEssentials.ts', () => ({
  ...jest.requireActual('../../services/countryEssentials.ts'),
  getTripEssentials: async () => [{ country: 'JP', essentials: { code: 'JP', plugTypes: ['A', 'B'], voltage: 100, frequency: 50, driveSide: 'left', emergency: { police: '110' }, disclaimer: 'Numbers may change.' } }],
}));
jest.mock('../../services/compass.ts', () => ({
  ...jest.requireActual('../../services/compass.ts'),
  fetchCompassTelegraphCards: async () => ({ ok: true, available: true, cards: [{ id: 'c', type: 'event', title: 'Lantern walk', city: 'Lisbon', description: 'Along the river', category: null, imageUrl: null }] }),
}));
// NOTE: intentionally exhaustive — a request that is never answered.
jest.mock('../../features/trips/crew/ownShares.ts', () => ({
  ...jest.requireActual('../../features/trips/crew/ownShares.ts'), stopShareOn: () => new Promise(() => {}),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

type Control = ReturnType<typeof screen.getByRole>;
const words = (children: unknown): string => Array.isArray(children) ? children.map(words).join('')
  : typeof children === 'string' || typeof children === 'number' ? String(children)
  : React.isValidElement<{ children?: unknown }>(children) ? words(children.props.children) : '';
const said = (control: Control): string => [control.props.accessibilityLabel, control.props.accessibilityValue?.text, control.props.accessibilityHint].filter(Boolean).join(', ').toLowerCase();

/** Each text the control draws is spoken with it. */
function expectAllSpoken(control: Control): void {
  const drawn = within(control).getAllByText(/[a-z0-9]/i, { includeHiddenElements: true }).map((text) => words(text.props.children));
  for (const text of drawn) for (const part of text.split(/·|\n/)) expect(said(control)).toContain(part.trim().toLowerCase());
}

it('a count: nothing for none, and a count that could not be read is not a dash', () => {
  expect(spokenCount(12)).toBe('12');
  expect(spokenCount(0)).toBeUndefined();
  expect(spokenCount(undefined)).toBeUndefined();
  expect(spokenCount(null)).toBe('Count unavailable');
});

it('a traveler on the map: how fresh the position is, not by the colour of the dot alone', async () => {
  const traveler = (id: string, freshness: string, lat: number) => ({ id, handle: id, displayName: id, avatarUrl: null, verified: false, openToMeet: false, city: null, country: null, freshness, precision: 'area', lat, lng: 0 }) as never;
  await render(<TravelerClusterMarkers travelers={[traveler('Rae', 'live', 0), traveler('Kim', 'recent', 40)]} zoom={12} onPressTraveler={jest.fn()} onPressCluster={jest.fn()} />);
  expect(screen.getByRole('button', { name: 'Rae', value: { text: 'Active now' } })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Kim', value: { text: 'Recently active' } })).toBeTruthy();
});

it('a post from an event: its city, its age and its stamps', async () => {
  const post = { id: 'p', content: 'Paper lanterns', mediaUrls: [], linkedEventTitle: 'Night walk', venueLabel: null, venueName: null, locationCity: 'Lisbon', createdAt: new Date(Date.now() - 3 * 3_600_000).toISOString(), likeCount: 1 } as never;
  await render(<DiscoveryEventPostCard post={post} />);
  expect(screen.getByRole('button', { name: 'Post from Night walk: Paper lanterns', value: { text: 'Lisbon, 3h ago, 1 stamp' } })).toBeTruthy();
});

it('an event: its host by the name that is drawn, whether the line opens the host or the event', async () => {
  const event = { id: 'e', title: 'Walk', hostId: 'h', hostName: null, hostHandle: 'rae', hostAvatarUrl: 'https://a.example/r.jpg', state: 'open', startsAt: '2099-05-01T18:00:00Z', endsAt: null, timezone: 'Europe/Lisbon' } as never;
  const view = await render(<EventDiscoveryCard event={event} onPress={jest.fn()} onHostPress={jest.fn()} />);
  expect(screen.getByRole('button', { name: "View @rae's profile" })).toBeTruthy();
  await view.rerender(<EventDiscoveryCard event={event} onPress={jest.fn()} />);
  expect(screen.getByRole('button', { name: 'Open Walk', value: { text: '@rae' } })).toBeTruthy();
});

it('a link preview: the site and the description', async () => {
  await render(<LinkPreviewCard mine={false} preview={{ url: 'https://a.example/x', host: 'a.example', siteName: 'Example Times', title: 'Ferries', description: 'New timetable' } as never} />);
  expectAllSpoken(screen.getByRole('link', { name: 'Ferries, a.example' }));
});

it('a shared post: how many pictures it has', async () => {
  const media = [1, 2, 3].map((n) => ({ uri: `post-media/owner/${n}.jpg`, thumbnailUri: null, type: 'image' }));
  await render(<SharedMessageMedia projection={{ objectType: 'POST', objectId: 'p', title: 't', imageUrl: 'post-media/owner/1.jpg', deepLink: '/post/p', media } as never} />);
  expect(screen.getByRole('button', { name: 'Open shared post', value: { text: '3 items' } })).toBeTruthy();
});

it('a suggestion of Compass in a chat: its kind, its city and what it is', async () => {
  await render(<CompassTelegraphTray visible threadId="t" onDismiss={jest.fn()} onShareCard={jest.fn()} />);
  await act(async () => {});
  expect(screen.getByRole('button', { name: 'Preview Lantern walk', value: { text: 'Event, Lisbon, Along the river' } })).toBeTruthy();
});

it('before you go: visa, the side of the road, plugs, the emergency number and both notices', async () => {
  await render(<PassportTravelInfoSection trips={[{ id: 't', title: 'Autumn', destinationCity: 'Tokyo', status: 'planning', startDate: null } as never]} />);
  await act(async () => {});
  const card = screen.getByRole('button', { name: 'Autumn, view trip details' });
  for (const fact of ['Tokyo', 'visa required', 'Check with the embassy.', 'Drives on the left', 'Plug type A, B', '110', 'Numbers may change.']) expect(said(card)).toContain(fact.toLowerCase());
});

it('a stamp: how rare it is, and that it is still locked', async () => {
  const stamp = (locked: boolean) => ({ id: 's', kind: 'city', label: 'Lisbon', sublabel: 'Portugal', locked }) as never;
  const view = await render(<StampDetailArtwork stamp={stamp(false)} />);
  expectAllSpoken(screen.getByRole('image'));
  await view.rerender(<StampDetailArtwork stamp={stamp(true)} />);
  expectAllSpoken(screen.getByRole('image'));
});

it('a member of the group on the map: a ring is approximate, and a name that may not be shown is not said', async () => {
  const member = (privacyClass: string, freshness: string) => ({ memberId: 'm', displayName: 'Rae Moss', avatarUrl: null, identityVisible: true, degraded: false, resolved: { privacyClass, freshness } }) as never;
  const view = await render(<MemberPresenceMarker member={member('approximate', 'stale')} onPress={jest.fn()} />);
  expect(screen.getByRole('button', { name: 'Rae Moss', value: { text: 'Approximate location, Not updated recently' } })).toBeTruthy();
  await view.rerender(<MemberPresenceMarker member={member('hidden', 'live')} onPress={jest.fn()} />);
  expect(screen.getByRole('button', { name: 'Group member', value: { text: 'Approximate location' } })).toBeTruthy();
});

it('the marker of somebody without a shown name draws the letter of the handle, not "@" (291)', async () => {
  await render(<MemberPresenceMarker member={{ memberId: 'm', displayName: '@lab_ana', avatarUrl: null, identityVisible: true, degraded: false, resolved: { privacyClass: 'approximate', freshness: 'live' } } as never} onPress={jest.fn()} />);
  expect(screen.getByRole('button', { name: '@lab_ana' })).toBeTruthy();
  expect(screen.getByText('L')).toBeTruthy();
  expect(screen.queryByText('@')).toBeNull();
});

it('stopping a location share says that it is under way', async () => {
  await render(<CrewSharesInView shares={[{ tripId: 't', tripTitle: 'Autumn', expiresAt: new Date(Date.now() + 3_600_000).toISOString(), secondsRemaining: 3600 }]} />);
  const stop = screen.getByRole('button', { name: /^Stop sharing / });
  await act(async () => { void fireEvent.press(stop); });
  expect(screen.getByText('Stopping…')).toBeTruthy();
  expect(screen.getByRole('button', { name: /^Stop sharing /, busy: true, disabled: true })).toBeTruthy();
});

it('the page of a person: whose highlights the ring opens, and that a follow is under way', async () => {
  const profile = { id: 'u', displayName: 'Rae Moss', name: 'Rae Moss', handle: 'rae', username: 'rae', interests: [], stats: {} } as never;
  const hero = (followLoading: boolean) => <PassportHero profile={profile} isOwner={false} isFollowing={false} followLoading={followLoading} onFollowPress={jest.fn()} hasHighlights onHighlightRingPress={jest.fn()} />;
  const view = await render(hero(false));
  expect(screen.getByRole('button', { name: 'Open highlights for Rae Moss' })).toBeTruthy();
  expect(screen.queryByRole('button', { busy: true })).toBeNull();
  await view.rerender(hero(true));
  expect(screen.getByRole('button', { name: 'Follow traveler', busy: true, disabled: true })).toBeTruthy();
});

it('the person whose page it is: asks for a verification only while no identity check is finished', async () => {
  const hero = (verificationLevel: string) => <PassportHero profile={{ id: 'u', name: 'Rae Moss', handle: 'rae', username: 'rae', interests: [], stats: {}, verificationStatus: 'unverified', verificationLevel } as never} isOwner />;
  const view = await render(hero('none'));
  expect(screen.getByText('Verify your Passport')).toBeTruthy();
  for (const level of ['id_verified', 'id_selfie_verified']) {
    await view.rerender(hero(level));
    expect(screen.queryByText('Verify your Passport')).toBeNull();
  }
});
