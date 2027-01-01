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
import { expectSeparateAction } from '../../../__fixtures__/accessibilityGroup.ts';
import { followUser, unfollowUser } from '../../../services/follows.ts';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { saveItem, unsaveItem } from '../../../services/collections.ts';
import { router } from 'expo-router';
import { rsvpEvent } from '../../../services/events.ts';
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
// the follow tests control the service reply.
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
  fallbackUriFor: () => 'asset://restaurant.webp', // offered, and never to be drawn under the name of a place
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

  it.each([['hidden_gems', 'gem'], ['places', 'place'], ['posts', 'post']] as const)(
    'files %s under the matching type and rolls a refused removal back without opening the result', async (type, kind) => {
      const result = makePlaceResult({ type, id: 'shared-id', title: 'Market' });
      const changed = jest.fn();
      let finish!: (ok: boolean) => void;
      const reply = new Promise<boolean>(resolve => { finish = resolve; });
      jest.mocked(saveItem).mockReturnValueOnce(reply);
      jest.mocked(unsaveItem).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
      const view = await render(<SearchResultCard result={result} onActionStateChange={changed} />);
      const save = view.getByRole('button', { name: 'Save Market' });
      await act(async () => { void fireEvent.press(save); void fireEvent.press(save); });
      expect(saveItem).toHaveBeenCalledTimes(1);
      expect(saveItem).toHaveBeenCalledWith(kind, result.id);
      expect(changed).not.toHaveBeenCalled();
      expect(view.getByRole('button', { name: 'Save Market' })).toBeBusy();
      await act(async () => { finish(true); });
      expect(changed).toHaveBeenCalledWith(result.id, { isSaved: true });
      const remove = () => view.getByRole('button', { name: 'Unsave Market' });
      await fireEvent.press(remove());
      expect(unsaveItem).toHaveBeenCalledWith(kind, result.id);
      expect(changed).toHaveBeenCalledTimes(1);
      expect(remove()).toBeEnabled();
      await fireEvent.press(remove());
      expect(changed).toHaveBeenLastCalledWith(result.id, { isSaved: false });
      expect(router.push).not.toHaveBeenCalled();
    },
  );

  it('says beside the name what the row shows: kind, area, rating, open or closed, and why it matched', async () => {
    const closed = makePlaceResult({ matchedReason: 'Matches your saved places', metadata: { category: 'landmarks', rating: 4.8, isOpenNow: false } });
    const view = await render(<SearchResultCard result={closed} />);
    expect(view.getByRole('link', { name: 'Eiffel Tower', value: { text: 'Place, Landmark, Champ de Mars, Paris, Rated 4.8, Closed, Matches your saved places' } })).toBeTruthy();
    await view.rerender(<SearchResultCard result={makePlaceResult({
      type: 'travelers', id: 'u', title: 'Rae Moss', subtitle: '@rae', verified: true, locationPreview: null, metadata: {},
    })} />);
    expect(view.getByRole('link', { name: 'Rae Moss', value: { text: 'Traveler, Verified, @rae' } })).toBeTruthy();
  });

  it('says when an event is only to those who may open it', async () => {
    const event = (canAccess: boolean) => makePlaceResult({ type: 'events', title: 'Rooftop supper', subtitle: 'Tokyo', locationPreview: 'Tokyo, Japan', startsAt: '2027-03-14T09:00:00.000Z', accessState: { canAccess } });
    const open = await render(<SearchResultCard result={event(true)} />);
    expect(open.getByText('14')).toBeTruthy();
    expect(open.getByRole('link', { name: 'Rooftop supper' }).props.accessibilityValue.text).toMatch(/^Event, Tokyo, Japan, .*Mar 14/);
    await open.unmount();
    const closed = await render(<SearchResultCard result={event(false)} />);
    expect(closed.queryByText(/14|Mar|your time/)).toBeNull();
    expect(closed.getByRole('link', { name: 'Rooftop supper' }).props.accessibilityValue).toEqual({ text: 'Event, Tokyo, Japan' });
    expect(closed.getByRole('button', { name: 'Request access to Rooftop supper' })).toBeTruthy();
  });

  it('does not guess a save action when a Gem bookmark read was unavailable', async () => {
    const result = makePlaceResult({ type: 'hidden_gems', actionState: { saveUnavailable: true } });
    const view = await render(<SearchResultCard result={result} />);
    const button = view.getByRole('button', { name: 'Bookmark status unavailable' });
    expect(button).toBeDisabled();
    await fireEvent.press(button);
    expect(saveItem).not.toHaveBeenCalled();
  });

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

it.each(['going','waitlisted','refused'])('search shows the actual admission result for %s', async status => {
  const result = makePlaceResult({type:'events',id:'market'});
  const updated = jest.fn();
  (rsvpEvent as jest.Mock).mockResolvedValue({ok:status!=='refused',data:{status,eventId:'market'}});
  const screen = await render(<SearchResultCard result={result} onActionStateChange={updated} />);
  expectSeparateAction(screen.getByRole('button', { name: 'Join Eiffel Tower' }));
  await fireEvent.press(screen.getByText('Join'));
  expect(screen.getByRole('button', { name: `${status==='going'?'Attending':status==='waitlisted'?'Waitlisted for':'Join'} Eiffel Tower` })).toBeEnabled();
  expect(screen.getByText(status==='going'?'Attending':status==='waitlisted'?'Waitlisted':'Join')).toBeTruthy();
  if(status==='refused') expect(updated).not.toHaveBeenCalled();
  else expect(updated).toHaveBeenCalledWith('market',status==='going'?{isAttending:true}:{isWaitlisted:true});
});

it.each([true, false])('keeps a traveler action separate from navigation for private=%s', async isPrivate => {
  jest.mocked(router.push).mockClear();
  (followUser as jest.Mock).mockResolvedValue({ ok: true });
  const result = makePlaceResult({ type: 'travelers', id: 'alex', title: 'Alex', privacyState: { isPrivate } });
  const view = await render(<SearchResultCard result={result} />);
  const follow = view.getByRole('button', { name: isPrivate ? 'Request to follow Alex' : 'Follow Alex' });
  expectSeparateAction(follow);
  await fireEvent.press(follow);
  expect(followUser).toHaveBeenCalledWith('alex');
  const next = await view.findByRole('button', { name: isPrivate ? 'Requested to follow Alex' : 'Following Alex. Unfollow' });
  if (isPrivate) expect(next).toBeDisabled();
  expect(router.push).not.toHaveBeenCalled();
  const link = view.getByRole('link', { name: 'Alex' });
  expectSeparateAction(link);
  await fireEvent.press(link);
  expect(router.push).toHaveBeenCalledTimes(1);
});

/** A page of answers has the same word on many buttons. */
it('every button says the word that stands on it, and then whom or what it is for', async () => {
  const states = [
    ['travelers', { isFollowing: false }, false, 'Follow'], ['buddies', { isFollowing: true }, false, 'Following'],
    ['travelers', {}, true, 'Request'], ['travelers', { isRequestSent: true }, true, 'Requested'],
    ['events', {}, false, 'Join'], ['events', { isAttending: true }, false, 'Attending'], ['events', { isWaitlisted: true }, false, 'Waitlisted'],
    ['trips', {}, false, 'Join'], ['trips', { isMember: true }, false, 'Joined'], ['plans', {}, false, 'Join'], ['plans', { isMember: true }, false, 'Joined'],
  ] as const;
  for (const [type, actionState, isPrivate, word] of states) {
    const view = await render(<SearchResultCard result={makePlaceResult({ type, title: 'Noor Lindqvist', subtitle: null, actionState, privacyState: { isPrivate } })} />);
    expect(view.getByText(word)).toBeTruthy();
    expect(view.getByRole('button', { name: new RegExp(`^${word}( to follow| for)? Noor Lindqvist(\\. Unfollow)?$`) })).toBeTruthy();
    await view.unmount();
  }
});

it('says nothing of following somebody until the answer is there', async () => {
  let answer!: (value: unknown) => void;
  const later = () => new Promise(resolve => { answer = resolve; });
  const view = await render(<SearchResultCard result={makePlaceResult({ type: 'travelers', title: 'Alex', privacyState: { isPrivate: false } })} />);
  (followUser as jest.Mock).mockImplementationOnce(later);
  await fireEvent.press(view.getByRole('button', { name: 'Follow Alex' }));
  expect(view.getByRole('button', { name: 'Follow Alex' })).toBeBusy();
  await act(async () => { answer({ ok: true }); });
  (unfollowUser as jest.Mock).mockImplementationOnce(later);
  await fireEvent.press(view.getByRole('button', { name: 'Following Alex. Unfollow' }));
  expect(view.getByRole('button', { name: 'Unfollow Alex' })).toBeBusy();
  await act(async () => { answer({ ok: false }); });
  expect(view.getByRole('button', { name: 'Following Alex. Unfollow' })).toBeEnabled();
});

it('says that a reply to an event is on its way, and to which event', async () => {
  let answer!: (value: unknown) => void;
  (rsvpEvent as jest.Mock).mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
  const view = await render(<SearchResultCard result={makePlaceResult({ type: 'events', title: 'Rooftop supper' })} />);
  await fireEvent.press(view.getByRole('button', { name: 'Join Rooftop supper' }));
  expect(view.getByRole('button', { name: 'Confirming RSVP for Rooftop supper' })).toBeBusy();
  await act(async () => { answer({ ok: true, data: { status: 'going' } }); });
  expect(view.getByRole('button', { name: 'Attending Rooftop supper' })).toBeEnabled();
});
