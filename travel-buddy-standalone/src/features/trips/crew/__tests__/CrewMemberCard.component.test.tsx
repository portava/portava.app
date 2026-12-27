/**
 * CrewMemberCard — the freshness the server sends is what the row says
 * (Trips spec §10.2; census-trips TR166).
 *
 * Before §58 the badge read "Live" from `statusLabel === 'live_sharing_active'`
 * — the grant — so a member sharing over a three-hour-old fix was labelled
 * exactly like one whose fix was a minute old. The row now takes the server's
 * `freshnessClass`: "Live" only when it is LIVE / RECENT, "Sharing · last
 * known" otherwise, with the class and its age on a presence line and in the
 * accessibility label.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { render, screen } from '@testing-library/react-native';
import { CrewMemberCard } from '../CrewMemberCard.tsx';
import type { CrewMemberCard as Card } from '../tripCrewLocation.ts';

// NOTE: exercise the real identity label without account I/O.
jest.mock('../../../../context/BlockedIdsContext.tsx', () => ({
  useBlockedIds: () => ({ blockedIds: new Set(), blockerIds: new Set(), isLoading: false }),
}));
// NOTE: intentional stub — the overflow menu opens the block / report flow
// through the auth client; it renders nothing here so the card's own text is
// all the tree contains. It is the only export this test file touches.
jest.mock('../../../../components/interaction/UserOverflowMenu.tsx', () => ({ UserOverflowMenu: () => null }));
jest.mock('../../../../components/ui/Avatar.tsx', () => {
  const RN = jest.requireActual('react-native');
  return { Avatar: () => <RN.View testID="avatar" /> };
});

const NOW = Date.now();
const ago = (ms: number) => new Date(NOW - ms).toISOString();

function card(over: Partial<Card> = {}): Card {
  return {
    userId: 'u1', name: 'Mai', handle: 'mai', avatarUrl: null,
    statusLabel: 'live_sharing_active', areaLabel: 'Alfama, Lisbon',
    planCheckInStatus: null, safeReturnActive: false,
    liveShareActive: true, liveShareExpiresAt: null, ghostMode: false,
    updatedAt: ago(60_000),
    ...over,
  };
}

it('somebody who is only invited reads why they see nothing, not that this person hides', async () => {
  const hidden = card({ statusLabel: 'location_hidden', areaLabel: null, liveShareActive: false, updatedAt: null });
  const view = await render(<CrewMemberCard member={hidden} afterJoining />);
  expect(screen.getByText('After you join')).toBeTruthy();
  expect(screen.getByLabelText('Mai, After you join')).toBeTruthy();
  expect(screen.queryByText('Location hidden')).toBeNull();
  await view.rerender(<CrewMemberCard member={hidden} />);
  expect(screen.getByText('Location hidden')).toBeTruthy(); // Ghost Mode, seen by a member
  await view.rerender(<CrewMemberCard member={hidden} afterJoining isBlockedByViewer />);
  expect(screen.getByText('Location hidden')).toBeTruthy(); // joining changes nothing about a block
  await view.rerender(<CrewMemberCard member={card({ statusLabel: 'city_only', liveShareActive: false })} afterJoining />);
  expect(screen.getByText('City only')).toBeTruthy(); // an older server still answers with areas
});

it('a member who shows no name is "@handle", seen and spoken; one the server names in no way is not', async () => {
  const nameless = card({ name: null, handle: 'lab_ana', statusLabel: 'not_shared', liveShareActive: false, areaLabel: null });
  const view = await render(<CrewMemberCard member={nameless} />);
  expect(screen.getByText('@lab_ana')).toBeTruthy();
  expect(screen.getByLabelText('@lab_ana, Not sharing')).toBeTruthy();
  await view.rerender(<CrewMemberCard member={{ ...nameless, handle: null }} />);
  expect(screen.getByText('Unknown')).toBeTruthy();
});

describe('CrewMemberCard says what the server said about the position', () => {
  it('a live share over a LIVE position: "Live sharing", the live dot, and the presence line with its age', async () => {
    await render(<CrewMemberCard member={card({ freshnessClass: 'LIVE', observedAt: ago(2 * 60_000) })} />);
    expect(screen.getByText('Live sharing')).toBeTruthy();
    expect(screen.getByTestId('crew-member-live-dot')).toBeTruthy();
    expect(screen.getByTestId('crew-member-presence-line').props.children).toBe('Live · 2m ago');
    expect(screen.getByLabelText('Mai, Live · 2m ago, Live sharing')).toBeTruthy();
  });

  it('the same share over a LAST_KNOWN position is NOT "Live": "Sharing · last known", no live dot, the age said', async () => {
    await render(<CrewMemberCard member={card({ freshnessClass: 'LAST_KNOWN', observedAt: ago(3 * 3600_000) })} />);
    expect(screen.getByText('Sharing · last known')).toBeTruthy();
    expect(screen.queryByText(/^Live/)).toBeNull();
    expect(screen.queryByTestId('crew-member-live-dot')).toBeNull();
    expect(screen.getByTestId('crew-member-presence-line').props.children).toBe('Last known · 3h ago');
    expect(screen.getByLabelText('Mai, Last known · 3h ago, Sharing · last known')).toBeTruthy();
    // §10.4: kept, with its area — a stale row is shown, not hidden.
    expect(screen.getByText('Alfama, Lisbon')).toBeTruthy();
  });

  it('the row speaks the area, the check-in and Safe Return as it draws them, and nothing of a blocked member', async () => {
    const member = card({ planCheckInStatus: 'arrived', safeReturnActive: true } as Partial<Card>);
    const view = await render(<CrewMemberCard member={member} />);
    for (const line of ['Alfama, Lisbon', 'Arrived at plan', 'Safe Return active']) expect(screen.getByText(line)).toBeTruthy();
    expect(screen.getByTestId('crew-member-identity-u1').props.accessibilityValue).toEqual({ text: 'Alfama, Lisbon, Arrived at plan, Safe Return active' });
    await view.rerender(<CrewMemberCard member={member} isBlockedByViewer />);
    expect(screen.queryByText('Alfama, Lisbon')).toBeNull();
    // Empty, not missing: Android keeps the old words for a missing text.
    expect(screen.getByTestId('crew-member-identity-u1').props.accessibilityValue).toEqual({ text: '' });
  });

  it('Safe Return is no longer spoken once it has ended, also when it was all there was to say', async () => {
    const only = (safeReturnActive: boolean) => <CrewMemberCard member={card({ areaLabel: null, safeReturnActive })} />;
    const view = await render(only(true));
    const row = () => screen.getByTestId('crew-member-identity-u1').props;
    const name = row().accessibilityLabel;
    expect(row().accessibilityValue).toEqual({ text: 'Safe Return active' });
    await view.rerender(only(false));
    expect(row().accessibilityLabel).toBe(name);
    expect(row().accessibilityValue).toEqual({ text: '' });
  });

  it('a share with no class from the server is not called live either (fail closed)', async () => {
    await render(<CrewMemberCard member={card()} />);
    expect(screen.getByText('Sharing · last known')).toBeTruthy();
    expect(screen.queryByTestId('crew-member-live-dot')).toBeNull();
    expect(screen.queryByTestId('crew-member-presence-line')).toBeNull();
    expect(screen.getByLabelText('Mai, sharing location, position age unknown, Sharing · last known')).toBeTruthy();
  });

  it('a member who shares nothing has no presence line and no position claim', async () => {
    await render(<CrewMemberCard member={card({ statusLabel: 'not_shared', liveShareActive: false, areaLabel: null, freshnessClass: 'LIVE', observedAt: ago(1000) })} />);
    expect(screen.getByText('Not sharing')).toBeTruthy();
    expect(screen.queryByTestId('crew-member-presence-line')).toBeNull();
    expect(screen.getByLabelText('Mai, Not sharing')).toBeTruthy();
  });

  it('a blocked member is withheld whatever the server sent', async () => {
    await render(<CrewMemberCard member={card({ freshnessClass: 'LIVE', observedAt: ago(1000) })} isBlockedByViewer />);
    expect(screen.getByText('Location hidden')).toBeTruthy();
    expect(screen.queryByTestId('crew-member-presence-line')).toBeNull();
    expect(screen.queryByTestId('crew-member-live-dot')).toBeNull();
  });
});

it.each([['arrived', 'Arrived'], ['safe_return_active', 'Safe Return on']] as const)('"Arrived only", %s: the card says that, and nothing about a position', async (statusLabel, says) => {
  await render(<CrewMemberCard member={card({ statusLabel, areaLabel: null, updatedAt: null, freshnessClass: 'OFFLINE', observedAt: null, liveShareActive: false,
    planCheckInStatus: statusLabel === 'arrived' ? 'arrived' : null, safeReturnActive: statusLabel !== 'arrived' })} />);
  expect(screen.getByText(says)).toBeTruthy();
  expect(screen.getByLabelText(`Mai, ${says}`)).toBeTruthy();
  expect(screen.queryByTestId('crew-member-presence-line')).toBeNull();
  expect(screen.queryByText(/Offline|ago|Last known/)).toBeNull();
});
