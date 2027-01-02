/**
 * People in the search results and in the live suggestions.
 *
 * The server puts the bare handle where the name would be when somebody does not
 * show their name, and "@handle" on the line below. Such a person is "@handle",
 * once, seen and spoken; an older server is covered as well, because the app
 * decides it. Somebody of whom nothing may be said keeps the neutral word.
 */
import React from 'react';
import { render, screen } from '@testing-library/react-native';
import { SearchResultCard, type UnifiedSearchResult } from '../SearchResultCard.tsx';
import { SearchSuggestionsPanel } from '../SearchSuggestionsPanel.tsx';

// NOTE: intentionally exhaustive — the router needs a mounted navigation tree.
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() } }));
// NOTE: intentionally exhaustive — imports supabase and native image modules.
jest.mock('../../interaction/UserAvatarButton.tsx', () => ({ UserAvatarButton: () => null }));
// NOTE: intentionally exhaustive — writes to the server.
jest.mock('../../../services/follows.ts', () => ({ followUser: jest.fn(), unfollowUser: jest.fn() }));
// NOTE: intentionally exhaustive — writes to the server.
jest.mock('../../../services/events.ts', () => ({ rsvpEvent: jest.fn() }));
// NOTE: intentionally exhaustive — writes to the server.
jest.mock('../../../services/collections.ts', () => ({ saveItem: jest.fn(), unsaveItem: jest.fn() }));
let mockRoute: string | null = '/u/lab_ana';
// NOTE: intentionally exhaustive — icons; the route is a fixture.
jest.mock('../searchNav.tsx', () => ({ TypeIcon: () => null, resolveRoute: () => mockRoute }));
// NOTE: intentionally exhaustive — a modal and icons that are not looked at here.
jest.mock('../../visuals/AiRepresentationLabel.tsx', () => ({ AiRepresentationLabel: () => null }));
// NOTE: intentionally exhaustive — bundled pictures are not there under jest.
jest.mock('../../../lib/visuals/fallbackAssets.ts', () => ({ fallbackUriFor: () => null }));
// NOTE: intentionally exhaustive — reaches supabase; no fixture has a picture.
jest.mock('../../../services/mediaUrl.ts', () => ({ PRIVATE_BUCKETS: [], hydrateMediaUrls: async () => ({}), useHydratedMedia: () => ({ resolved: {}, loading: false }) }));
// NOTE: intentionally exhaustive — native insets.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

const STAND_IN = `deleted_${'0a'.repeat(16)}`;
const person = (title: string, subtitle: string | null, type = 'travelers') => ({
  id: 'u-1', type, title, subtitle, avatarUrl: null, imageUrl: null, fallbackInitials: null, locationPreview: null, matchedReason: null,
  actionState: null, privacyState: null, accessState: null, destinationRoute: null, metadata: null, createdAt: null, startsAt: null,
}) as unknown as UnifiedSearchResult;
const texts = () => screen.queryAllByText(/./).map((node) => [node.props.children].flat(9).join(''));
const spoken = (node: { props: Record<string, any> }) => `${node.props.accessibilityLabel}, ${node.props.accessibilityValue?.text}`;

/** What the server sent, and what is read on the two lines. */
const PEOPLE: Array<[what: string, title: string, subtitle: string | null, lines: string[]]> = [
  ['a handle in the place of the name', 'lab_ana', '@lab_ana', ['@lab_ana']],
  ['a name that is shown', 'Ana Real', '@lab_ana', ['Ana Real', '@lab_ana']],
  ['the stand-in of a deleted account', STAND_IN, `@${STAND_IN}`, ['Traveler']],
  ['nothing at all', '', null, ['Traveler']],
];

beforeEach(() => { mockRoute = '/u/lab_ana'; });

describe.each(['travelers', 'buddies'])('a result of %s', (type) => {
  it.each(PEOPLE)('%s', async (_what, title, subtitle, lines) => {
    await render(<SearchResultCard result={person(title, subtitle, type)} />);
    const label = type === 'buddies' ? 'Buddy' : 'Traveler';
    expect(texts().filter((line) => line !== label && line !== 'Follow')).toEqual(lines.filter((line) => line !== label));
    expect(spoken(screen.getByRole('link'))).toBe([lines[0], label, ...lines.slice(1)].join(', '));
  });
  it.each(PEOPLE)('%s, no longer available', async (_what, title, subtitle, lines) => {
    mockRoute = null;
    await render(<SearchResultCard result={person(title, subtitle, type)} />);
    expect(texts()).toEqual([lines[0], 'No longer available']);
  });
});

it('a result that is no person keeps its own two lines', async () => {
  await render(<SearchResultCard result={person('lab_ana', '@lab_ana', 'circles')} />);
  expect(texts()).toEqual(expect.arrayContaining(['lab_ana', '@lab_ana']));
});

describe.each(['travelers', 'buddies'])('a live suggestion of %s', (type) => {
  it.each(PEOPLE)('%s', async (_what, title, subtitle, lines) => {
    await render(<SearchSuggestionsPanel query="" groups={[{ type, label: 'People', items: [person(title, subtitle, type)] } as never]} loading={false} recentSearches={[]}
      onSubmit={jest.fn()} onPickRecent={jest.fn()} onPickResult={jest.fn()} />);
    expect(texts().slice(texts().indexOf('People') + 1)).toEqual(lines);
  });
});
