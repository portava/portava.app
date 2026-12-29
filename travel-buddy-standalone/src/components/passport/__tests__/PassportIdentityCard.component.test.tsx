/**
 * Component tests for PassportIdentityCard — Saved shortcut navigation.
 *
 * Confirms that:
 *  1. Pressing the "Saved" button when isOwner={true} calls onSavedPress once.
 *  2. onSavedPress is NOT called when isOwner={false} (Follow pill is shown
 *     instead; the Saved button is absent from the owner-only branch).
 *
 * Run with: pnpm test:component
 */

import React from 'react';
import { Dimensions, StyleSheet, type View } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { PassportIdentityCard, PassportStatsRow } from '../PassportIdentityCard.tsx';

// ── react-native-svg stub ─────────────────────────────────────────────────────
// SVG elements are not available in the jest-expo JSDOM env; stub them out so
// the Passport brand stamp and verified seal don't crash the test renderer.

jest.mock('react-native-svg', () => {
  const React = require('react');
  const { View, Text } = require('react-native');
  const stub = (name: string) => (props: Record<string, unknown>) =>
    React.createElement(View, { testID: `svg-${name}` }, props.children ?? null);
  return {
    __esModule: true,
    default:    stub('Svg'),
    Svg:        stub('Svg'),
    Circle:     stub('Circle'),
    Path:       stub('Path'),
    Rect:       stub('Rect'),
    Text:       (_props: unknown) => React.createElement(Text, null),
  };
});

// ── Identity / verification helpers ──────────────────────────────────────────

jest.mock('../../../utils/identity', () => ({
  ...jest.requireActual('../../../utils/identity'),
  resolveAvatarUrl:  (_url: unknown) => null,
  fallbackInitials:  (_profile: unknown) => 'TU',
}));

jest.mock('../../../lib/displayIdentity', () => ({
  ...jest.requireActual('../../../lib/displayIdentity'),
  primaryIdentityText:   (_identity: unknown) => 'Test User',
  secondaryIdentityText: (_identity: unknown) => '@testuser',
}));

jest.mock('../../../lib/verification', () => ({
  ...jest.requireActual('../../../lib/verification'),
  isTravelBuddyVerified: (_profile: unknown) => false,
}));

// ── Sub-components ────────────────────────────────────────────────────────────

// NOTE: intentionally an exhaustive stub — requiring the actual component module
// would execute its heavy/native dependency imports under jest.
jest.mock('../../HighlightRing', () => ({
  HighlightRing: ({ children, accessibilityLabel }: { children: React.ReactNode; accessibilityLabel?: string }) => {
    const { View } = require('react-native'); // the name the ring is given; the real one speaks it
    return <View testID="ring" accessibilityLabel={accessibilityLabel}>{children}</View>;
  },
}));

// ── Services ─────────────────────────────────────────────────────────────────

jest.mock('../../../services/passportStamps', () => ({
  ...jest.requireActual('../../../services/passportStamps'),
  getPassportStats: jest.fn().mockResolvedValue({ ok: false }),
}));

// ── Theme ─────────────────────────────────────────────────────────────────────

jest.mock('../../../theme/passportTokens', () => ({
  ...jest.requireActual('../../../theme/passportTokens'),
  PP: {
    paper:       '#FFFFFF',
    inkMuted:    '#8A7E6E',
    borderLight: 'rgba(0,0,0,0.08)',
  },
}));

// ── Minimal profile fixtures ──────────────────────────────────────────────────

const ownProfile = {
  id:        'user-1',
  username:  'testuser',
  avatarUrl: null,
  bio:       null,
} as unknown as Parameters<typeof PassportIdentityCard>[0]['profile'];

const publicProfile = {
  id:       'user-2',
  username: 'otheruser',
  avatarUrl: null,
} as unknown as Parameters<typeof PassportIdentityCard>[0]['profile'];

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('PassportIdentityCard — Saved shortcut', () => {
  // NOTE: The Saved shortcut was removed from the identity card header; it now
  // lives in the ⋯ overflow menu.  These tests confirm the button is absent in
  // the rendered card for both the owner and public views so a future refactor
  // can't accidentally re-add it to the header without review.

  it('saved-btn is absent from the header in the owner view (Saved moved to ⋯ menu)', async () => {
    const onSavedPress = jest.fn();

    render(
      <PassportIdentityCard
        profile={ownProfile}
        isOwner
        onSavedPress={onSavedPress}
      />,
    );

    // The Saved shortcut must not exist in the owner card header — it moved.
    await waitFor(() => expect(screen.queryByTestId('saved-btn')).toBeNull());
    expect(onSavedPress).not.toHaveBeenCalled();
  });

  it('does NOT call onSavedPress when isOwner=false (public view shows Follow pill instead)', async () => {
    const onSavedPress = jest.fn();

    render(
      <PassportIdentityCard
        profile={publicProfile}
        isOwner={false}
        onSavedPress={onSavedPress}
        onFollowPress={jest.fn()}
        isFollowing={false}
      />,
    );

    // The Saved button must not exist in the public view.
    await waitFor(() => expect(screen.queryByTestId('saved-btn')).toBeNull());
    expect(onSavedPress).not.toHaveBeenCalled();
  });
});

it('the ring is named after what a press on it does: your highlights, a first highlight, those of the person', async () => {
  const view = await render(<PassportIdentityCard profile={ownProfile} isOwner hasHighlights onHighlightRingPress={jest.fn()} />);
  expect(screen.getByTestId('ring').props.accessibilityLabel).toBe('Open your highlights');
  await view.rerender(<PassportIdentityCard profile={ownProfile} isOwner hasHighlights={false} onHighlightRingPress={jest.fn()} />);
  expect(screen.getByTestId('ring').props.accessibilityLabel).toBe('Add a highlight');
  await view.rerender(<PassportIdentityCard profile={publicProfile} isOwner={false} hasHighlights onHighlightRingPress={jest.fn()} />);
  expect(screen.getByTestId('ring').props.accessibilityLabel).toBe('Open highlights for Test User');
});

it('names the menu button as a button and exposes it for focus return', async () => {
  const menu = React.createRef<View>();
  const open = jest.fn();
  await render(<PassportIdentityCard profile={ownProfile} isOwner onMenuPress={open} menuButtonRef={menu} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Passport menu' }));
  expect(open).toHaveBeenCalledTimes(1);
  expect(menu.current).toBeTruthy();
});

/** The largest text cut the name on the card after two letters. */
it.each([[1, 1], [2, 2], [3.1, 2]])('at text size %s the name has %s line(s), and grows no further than a title does', async (fontScale, lines) => {
  const screenSize = Dimensions.get('screen'), usual = Dimensions.get('window');
  Dimensions.set({ window: { ...usual, fontScale }, screen: screenSize });
  try {
    await render(<PassportIdentityCard profile={publicProfile} isOwner={false} />);
    const name = screen.getByText('Test User').props;
    expect(name.numberOfLines).toBe(lines);
    expect(name.maxFontSizeMultiplier).toBeLessThanOrEqual(1.8);
  } finally { await act(async () => { Dimensions.set({ window: usual, screen: screenSize }); }); }
});

it.each([[1, undefined], [3.1, 'wrap']])('at text size %s the counters stand in one row or take a second', async (fontScale, wrap) => {
  const screenSize = Dimensions.get('screen'), usual = Dimensions.get('window');
  Dimensions.set({ window: { ...usual, fontScale }, screen: screenSize });
  try {
    await render(<PassportStatsRow profile={publicProfile} isOwner={false} overrideStats={[{ n: 3, label: 'Trips' }, { n: 12, label: 'Followers' }]} />);
    let row: any = screen.getByText('Trips');
    while (row && StyleSheet.flatten(row.props?.style)?.flexDirection !== 'row') row = row.parent;
    expect(StyleSheet.flatten(row.props.style).flexWrap).toBe(wrap);
  } finally { await act(async () => { Dimensions.set({ window: usual, screen: screenSize }); }); }
});
