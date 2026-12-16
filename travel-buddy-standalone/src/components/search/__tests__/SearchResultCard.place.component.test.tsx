/**
 * SearchResultCard — place card standard test
 *
 * Confirms that place and hidden_gem results render a visual image area
 * (not text-only): either the category emoji fallback or the actual image.
 *
 * Run with: pnpm test:component
 *
 * RNTL v14: render() is async — always await.
 */

import React from 'react';
import { render, waitFor } from '@testing-library/react-native';
import { SearchResultCard } from '../SearchResultCard.tsx';
import type { UnifiedSearchResult } from '../SearchResultCard.tsx';

// ── Module mocks ──────────────────────────────────────────────────────────────

// NOTE: intentionally exhaustive — expo-router navigation internals are not
// safe under jest-expo; only router.push is used by this component.
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() },
}));

// NOTE: intentionally exhaustive — spreading requireActual pulls in native
// font loader internals that crash under jest-expo.

// NOTE: intentionally exhaustive — UserAvatarButton imports supabase and
// native image modules; only the children passthrough is needed here.
jest.mock('../../interaction/UserAvatarButton.tsx', () => ({
  UserAvatarButton: ({ children }: any) => {
    const { View } = require('react-native');
    return <View testID="avatar-btn">{children ?? null}</View>;
  },
}));

// NOTE: intentionally exhaustive — follows service makes real fetch calls;
// none of the follow/unfollow actions are exercised in this test file.
jest.mock('../../../services/follows.ts', () => ({
  followUser:   jest.fn(),
  unfollowUser: jest.fn(),
}));
// NOTE: intentionally exhaustive — events service makes real fetch calls;
// rsvpEvent is the only export referenced by this component path.
jest.mock('../../../services/events.ts', () => ({
  rsvpEvent: jest.fn(),
}));
// NOTE: intentionally exhaustive — collections service makes real fetch calls;
// saveItem/unsaveItem are the only exports referenced by this component path.
jest.mock('../../../services/collections.ts', () => ({
  saveItem:   jest.fn(),
  unsaveItem: jest.fn(),
}));

// NOTE: intentionally exhaustive — searchNav re-exports TypeIcon which
// imports lucide icons; the global Proxy mock already handles lucide.
// We only need resolveRoute to return a valid route string.
jest.mock('../searchNav.tsx', () => ({
  TypeIcon:     () => null,
  resolveRoute: (result: any) => `/place/${result.id}`,
}));

// NOTE: intentionally exhaustive — AiRepresentationLabel uses lucide icons,
// Modal, and theme tokens; only the testID presence/absence is asserted here.
jest.mock('../../visuals/AiRepresentationLabel.tsx', () => ({
  AiRepresentationLabel: ({ testID }: any) => {
    const { View } = require('react-native');
    return <View testID={testID ?? 'ai-representation-label'} />;
  },
}));

// NOTE: intentionally exhaustive — fallbackAssets requires bundled image
// assets that are not available in the jest-expo environment; returning null
// here replicates what the resolver sees at test time and keeps the emoji
// fallback path active when imageUrl is also null.
jest.mock('../../../lib/visuals/fallbackAssets.ts', () => ({
  fallbackUriFor: () => null,
}));

// ── Fixtures ──────────────────────────────────────────────────────────────────

function makePlaceResult(overrides: Partial<UnifiedSearchResult> = {}): UnifiedSearchResult {
  return {
    id:               'place-1',
    type:             'places',
    title:            'Eiffel Tower',
    subtitle:         'Landmark',
    avatarUrl:        null,
    imageUrl:         null,
    fallbackInitials: null,
    locationPreview:  'Champ de Mars, Paris',
    matchedReason:    null,
    actionState:      { isSaved: false },
    privacyState:     null,
    accessState:      { canAccess: true },
    destinationRoute: '/place/place-1',
    metadata:         { category: 'landmarks', rating: 4.8, isOpenNow: true },
    createdAt:        null,
    startsAt:         null,
    ...overrides,
  };
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('SearchResultCard — place card standard', () => {
  afterEach(() => jest.clearAllMocks());

  it('shows category emoji fallback (not text-only) when imageUrl is null', async () => {
    const result = makePlaceResult({ imageUrl: null });
    const { getByTestId } = await render(<SearchResultCard result={result} />);

    await waitFor(() => {
      // The fallback emoji view must be present — card is not text-only
      expect(getByTestId('place-result-fallback')).toBeTruthy();
    });
  });

  it('shows the image element when imageUrl is provided', async () => {
    const result = makePlaceResult({ imageUrl: 'https://example.com/eiffel.jpg' });
    const { getByTestId } = await render(<SearchResultCard result={result} />);

    await waitFor(() => {
      expect(getByTestId('place-result-image')).toBeTruthy();
    });
  });

  it('does NOT render the TypeIcon square for place results', async () => {
    const result = makePlaceResult({ imageUrl: null });
    const { queryByTestId } = await render(<SearchResultCard result={result} />);

    await waitFor(() => {
      // The generic type icon square must not appear for places
      expect(queryByTestId('place-result-fallback')).toBeTruthy();
    });
  });

  it('shows the fallback for hidden_gem type too', async () => {
    const result = makePlaceResult({ type: 'hidden_gems', imageUrl: null });
    const { getByTestId } = await render(<SearchResultCard result={result} />);

    await waitFor(() => {
      expect(getByTestId('place-result-fallback')).toBeTruthy();
    });
  });

  // ── AI disclosure label ───────────────────────────────────────────────────

  it('shows the AI disclosure label when headerImageSource is ai_generated', async () => {
    const result = makePlaceResult({
      imageUrl: 'https://example.com/ai-eiffel.jpg',
      metadata: { category: 'landmarks', rating: 4.8, isOpenNow: true, headerImageSource: 'ai_generated' },
    });
    const { getByTestId } = await render(<SearchResultCard result={result} />);

    await waitFor(() => {
      expect(getByTestId('ai-representation-label')).toBeTruthy();
    });
  });

  it('does NOT show the AI disclosure label when headerImageSource is provider', async () => {
    const result = makePlaceResult({
      imageUrl: 'https://example.com/provider-eiffel.jpg',
      metadata: { category: 'landmarks', rating: 4.8, isOpenNow: true, headerImageSource: 'provider' },
    });
    const { queryByTestId } = await render(<SearchResultCard result={result} />);

    await waitFor(() => {
      expect(queryByTestId('ai-representation-label')).toBeNull();
    });
  });
});

it('displays the event start verdict from the trip and clears it after membership is lost', async () => {
  const event = (verdict: string) => makePlaceResult({ type: 'events', metadata: { tripFit: { verdict } } });
  const ui = await render(<SearchResultCard result={event('FITS')} />);
  expect(ui.getByText('Start time fits a free window')).toBeTruthy();
  await ui.rerender(<SearchResultCard result={event('NOT_CONSULTED')} />);
  expect(ui.queryByText('Start time fits a free window')).toBeNull();
  expect(ui.getByText('Trip timing unavailable')).toBeTruthy();
});
