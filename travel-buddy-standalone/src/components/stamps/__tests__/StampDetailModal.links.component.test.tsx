/**
 * StampDetailModal — §13 "Stamp detail can link to Journey and My World".
 *
 *   1. Every viewer gets a "View Journey" link; it routes to the journeys
 *      surface focused on the stamp's trip. For a VIEWER (not owner) it carries
 *      the stamp owner's @handle so the endpoint resolves the right traveler;
 *      the owner opens their own (no id).
 *   2. My World is the OWNER's personal geographic history (§26, no viewer
 *      variant), so it is offered only to the owner.
 *   3. Following a link closes the sheet first, then navigates.
 */
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

const mockPush = jest.fn();
// NOTE: intentionally exhaustive — expo-router needs native navigation modules; only router.push is asserted.
jest.mock('expo-router', () => ({ router: { push: (...a: unknown[]) => mockPush(...a) } }));

// Heavy children reach media capture / the API — stub to inert nodes; the link
// wiring under test does not depend on them.
// NOTE: intentionally exhaustive — StampAdmireBlock fetches admirers from the API; irrelevant to the link wiring under test.
jest.mock('../StampAdmireBlock.tsx', () => ({ StampAdmireBlock: () => null }));
// NOTE: intentionally exhaustive — StampArtwork renders SVG/canvas artwork; irrelevant to the link wiring under test.
jest.mock('../../StampArtwork.tsx', () => ({ StampArtwork: () => null }));
// NOTE: intentionally exhaustive — StampShareCard is the off-screen capture card; irrelevant to the link wiring under test.
jest.mock('../../StampShareCard.tsx', () => ({ StampShareCard: () => null }));
// NOTE: intentionally exhaustive — useStampShare drives native share/capture; returned inert so the sheet renders.
jest.mock('../../../hooks/useStampShare.ts', () => ({
  useStampShare: () => ({ cardRef: { current: null }, share: jest.fn(), sharing: false, error: null, onArtworkSettled: jest.fn() }),
}));

import { mapStamp, toLegacyStamp } from '../../../services/passportStampMappers.ts';
import { StampDetailModal } from '../StampDetailModal.tsx';
import type { PassportStampNew } from '../../../services/passportStamps.ts';

function stamp(over: Partial<PassportStampNew> = {}): PassportStampNew {
  return {
    id: 'us-1', stampDefinitionId: null, definition: null, stampType: 'city',
    country: 'Vietnam', city: 'Da Nang', neighborhood: null, titleOverride: 'Da Nang',
    placeId: null, planId: null, tripId: 'trip-7', sourceType: 'trip',
    verificationLevel: 'verified', visibility: 'private', displayOnPassport: true,
    isRevoked: false, earnedAt: '2026-09-01T00:00:00Z', createdAt: '2026-09-01T00:00:00Z',
    catalogId: null, activeArtworkUrl: null, thumbnailUrl: null,
    ...over,
  } as PassportStampNew;
}

beforeEach(() => mockPush.mockClear());
afterEach(() => cleanup());

it('opens the checked-in trip from the paged API shape and agrees with the strip about verification', async () => {
  const row = mapStamp({
    id: 's1', sourceType: 'trips', verificationLevel: 'verified', tripId: 'trip-7', visibility: 'private',
    definition: { name: 'First Journey Complete', slug: 'first_trip_completed', stamp_type: 'trip' },
  });
  expect(toLegacyStamp(row).verification).toBe('verified');
  await render(<StampDetailModal stamp={row} isOwner visible onClose={jest.fn()} />);
  expect(screen.getByText('Completed a trip')).toBeTruthy();
  expect(screen.getByTestId('stamp-verification-verified')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('stamp-open-journey'));
  await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/passport/journeys?tripId=trip-7'));
});

it('viewer: View Journey carries the owner handle; My World is not offered', async () => {
  await render(<StampDetailModal stamp={stamp()} isOwner={false} visible onClose={jest.fn()} username="mai" />);

  fireEvent.press(await screen.findByTestId('stamp-open-journey'));
  // Navigation is deferred past the sheet's close animation (BUG CC/CD), so it
  // fires after the press, not synchronously.
  expect(mockPush).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(mockPush).toHaveBeenCalledWith('/passport/journeys?userId=mai&tripId=trip-7'),
  );
  expect(screen.queryByTestId('stamp-open-my-world')).toBeNull();
});

it('a stamp with no trip still links to Journeys (no tripId param)', async () => {
  await render(<StampDetailModal stamp={stamp({ tripId: null })} isOwner visible onClose={jest.fn()} username="me" />);
  fireEvent.press(await screen.findByTestId('stamp-open-journey'));
  await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/passport/journeys'));
});

// Owner render mounts the owner-only visibility Switch; kept LAST because that
// subtree leaves a passive effect that corrupts a following render in the
// jest-expo/React-19 worker (same class as the fake-timer ordering rule).
it('owner: View Journey opens own journeys focused on the trip; My World is offered', async () => {
  const onClose = jest.fn();
  await render(<StampDetailModal stamp={stamp()} isOwner visible onClose={onClose} username="me" />);

  fireEvent.press(await screen.findByTestId('stamp-open-journey'));
  // The sheet closes synchronously; navigation is deferred (BUG CC/CD).
  expect(onClose).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/passport/journeys?tripId=trip-7'));

  expect(screen.getByTestId('stamp-open-my-world')).toBeTruthy();
  fireEvent.press(screen.getByTestId('stamp-open-my-world'));
  await waitFor(() => expect(mockPush).toHaveBeenLastCalledWith('/passport/my-world'));
});

it('offers the Passport display switch only to the owner of a current stamp and keeps Close separate', async () => {
  const close = jest.fn();
  const ui = await render(<StampDetailModal visible stamp={stamp()} isOwner onClose={close} />);
  expect(screen.getByRole('switch', {name:'Show on Passport'}).props.value).toBe(true);
  await fireEvent.press(screen.getByRole('button',{name:'Close stamp details'}));
  expect(close).toHaveBeenCalledTimes(1);
  await ui.rerender(<StampDetailModal visible stamp={stamp()} isOwner={false} onClose={close} />);
  expect(screen.queryByRole('switch')).toBeNull();
  await ui.rerender(<StampDetailModal visible stamp={stamp({isRevoked:true})} isOwner onClose={close} />);
  expect(screen.queryByRole('switch')).toBeNull();
});
