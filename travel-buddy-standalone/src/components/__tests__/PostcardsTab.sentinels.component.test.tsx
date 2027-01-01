/**
 * PostcardsTab — sentinel shapes
 *
 * Confirms that PostcardsTab renders a graceful state (not a crash or blank
 * screen) for every sentinel the API can now return:
 *
 *   { private: true, postcards: [] }      → private passport message
 *   { blocked: true, postcards: [] }      → content unavailable message
 *   { unavailable: true, postcards: [] }  → account unavailable message
 *   a failed read ('load_failed')         → "didn't load", never the empty state
 *
 * Also confirms the normal (non-sentinel) empty path still renders the
 * empty-state component for owners.
 *
 * Run with: pnpm test:component
 */

import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react-native';
import { PostcardsTab } from '../PostcardsTab.tsx';

// ── Mocks ──────────────────────────────────────────────────────────────────

// NOTE: intentionally exhaustive — expo-router is a native Expo package; pulling
// requireActual drags in native modules that crash the jest-expo runner. All
// router surfaces used by PostcardsTab and its children are stubbed below.
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), dismiss: jest.fn() },
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({}),
  usePathname: () => '/',
  useSegments: () => [],
  useFocusEffect: jest.fn(),
  useNavigation: () => ({
    navigate: jest.fn(), goBack: jest.fn(), setOptions: jest.fn(),
    addListener: (_e: unknown, _cb: unknown) => () => {},
  }),
  Link: ({ children }: { children: React.ReactNode }) => children as any,
  Redirect: (_props: { href: unknown }) => null,
  Stack: { Screen: (_props: unknown) => null },
  Tabs: { Screen: (_props: unknown) => null },
}));

jest.mock('expo-image', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    Image: ({ testID, ...rest }: { testID?: string; [k: string]: unknown }) =>
      React.createElement(View, { testID: testID ?? 'expo-image', ...rest }),
  };
});

// NOTE: intentionally exhaustive — sentinel views never invoke media hydration,
// and letting requireActual run would pull in live fetch/Supabase machinery.
// The stub surface (useHydratedMedia) is the only export PostcardsTab uses.
jest.mock('../../services/mediaUrl', () => ({
  useHydratedMedia: () => ({ resolved: {} }),
}));

// Mock the shared EmptyState so tests can assert on testID without pulling in
// lucide icon rendering or theme token complexity.
jest.mock('../ui/EmptyState', () => {
  const React = require('react');
  const { Text } = require('react-native');
  return {
    EmptyState: ({ title }: { title: string }) =>
      React.createElement(Text, { testID: 'postcard-empty-state' }, title),
  };
});

// NOTE: intentional exhaustive stub — MediaCard and MediaGridSkeleton are not
// rendered in the empty/sentinel paths under test; stubs prevent pulling in
// CachedImage/ShimmerBox native dependencies that crash the jest-expo runner.
jest.mock('../cards/MediaCard', () => ({ MediaCard: () => null }));
// NOTE: intentional exhaustive stub — MediaGridSkeleton is not rendered in the
// empty/sentinel paths under test; stub prevents ShimmerBox from being loaded.
jest.mock('../loading/MediaGridSkeleton', () => ({ MediaGridSkeleton: () => null }));

// ── Helpers ────────────────────────────────────────────────────────────────

const NO_ACTIONS = undefined;

// ── Sentinel: private ──────────────────────────────────────────────────────

describe('PostcardsTab — sentinel: private', () => {
  it('renders the private passport heading without crashing', async () => {
    await render(
      <PostcardsTab
        postcards={[]}
        isOwner={false}
        actions={NO_ACTIONS}
        sentinel="private"
      />,
    );
    expect(screen.getByText('Private passport')).toBeTruthy();
  });

  it('renders the explanatory body text for the private sentinel', async () => {
    await render(
      <PostcardsTab
        postcards={[]}
        isOwner={false}
        actions={NO_ACTIONS}
        sentinel="private"
      />,
    );
    expect(
      screen.getByText(/This passport is private/i),
    ).toBeTruthy();
  });

  it('does NOT render the empty-state component for the private sentinel', async () => {
    await render(
      <PostcardsTab
        postcards={[]}
        isOwner={false}
        actions={NO_ACTIONS}
        sentinel="private"
      />,
    );
    expect(screen.queryByTestId('postcard-empty-state')).toBeNull();
  });
});

// ── Sentinel: blocked ──────────────────────────────────────────────────────

describe('PostcardsTab — sentinel: blocked', () => {
  it('renders the content-unavailable heading without crashing', async () => {
    await render(
      <PostcardsTab
        postcards={[]}
        isOwner={false}
        actions={NO_ACTIONS}
        sentinel="blocked"
      />,
    );
    expect(screen.getByText('Content unavailable')).toBeTruthy();
  });

  it('renders the explanatory body text for the blocked sentinel', async () => {
    await render(
      <PostcardsTab
        postcards={[]}
        isOwner={false}
        actions={NO_ACTIONS}
        sentinel="blocked"
      />,
    );
    expect(
      screen.getByText(/Postcard content is not available/i),
    ).toBeTruthy();
  });

  it('does NOT render the empty-state component for the blocked sentinel', async () => {
    await render(
      <PostcardsTab
        postcards={[]}
        isOwner={false}
        actions={NO_ACTIONS}
        sentinel="blocked"
      />,
    );
    expect(screen.queryByTestId('postcard-empty-state')).toBeNull();
  });
});

// ── Sentinel: unavailable ──────────────────────────────────────────────────

describe('PostcardsTab — sentinel: unavailable', () => {
  it('renders the account-unavailable heading without crashing', async () => {
    await render(
      <PostcardsTab
        postcards={[]}
        isOwner={false}
        actions={NO_ACTIONS}
        sentinel="unavailable"
      />,
    );
    expect(screen.getByText('Account unavailable')).toBeTruthy();
  });

  it('renders the explanatory body text for the unavailable sentinel', async () => {
    await render(
      <PostcardsTab
        postcards={[]}
        isOwner={false}
        actions={NO_ACTIONS}
        sentinel="unavailable"
      />,
    );
    expect(
      screen.getByText(/This account is no longer available/i),
    ).toBeTruthy();
  });

  it('does NOT render the empty-state component for the unavailable sentinel', async () => {
    await render(
      <PostcardsTab
        postcards={[]}
        isOwner={false}
        actions={NO_ACTIONS}
        sentinel="unavailable"
      />,
    );
    expect(screen.queryByTestId('postcard-empty-state')).toBeNull();
  });
});

// ── Normal empty path — no sentinel ───────────────────────────────────────

describe('PostcardsTab — no sentinel, empty list', () => {
  it('renders the empty-state component for an owner with no postcards', async () => {
    await render(
      <PostcardsTab
        postcards={[]}
        isOwner
        actions={NO_ACTIONS}
      />,
    );
    expect(screen.getByTestId('postcard-empty-state')).toBeTruthy();
  });

  it('renders the viewer empty-state (no CTA) when not the owner', async () => {
    await render(
      <PostcardsTab
        postcards={[]}
        isOwner={false}
        actions={NO_ACTIONS}
      />,
    );
    expect(screen.getByText('No postcards yet')).toBeTruthy();
  });
});

// ── Notice: load_failed (the read itself failed) ───────────────────────────

describe('PostcardsTab — notice: load_failed', () => {
  it('says the postcards did not load, not that there are none', async () => {
    await render(
      <PostcardsTab
        postcards={[]}
        isOwner={true}
        actions={NO_ACTIONS}
        sentinel="load_failed"
      />,
    );
    expect(screen.getByText("Postcards didn't load")).toBeTruthy();
    // This page cannot read them again: it says what helps, and offers no button.
    expect(screen.getByText('Try again in a few minutes.')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByTestId('postcard-empty-state')).toBeNull();
  });

  it('can be tried again where the page reads them', async () => {
    const again = jest.fn();
    await render(<PostcardsTab postcards={[]} isOwner={false} sentinel="load_failed" onRetry={again} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(again).toHaveBeenCalledTimes(1);
  });

  it('a closed wall offers no way to try again', async () => {
    await render(<PostcardsTab postcards={[]} isOwner={false} sentinel="private" onRetry={jest.fn()} />);
    expect(screen.getByText('Private passport')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('while they are still being read it does not say that there are none', async () => {
    await render(<PostcardsTab postcards={[]} isOwner={false} loading />);
    expect(screen.queryByText('No postcards yet')).toBeNull();
  });
});

it('says that postcards are being read: grey tiles alone tell nothing to somebody who only hears the page', async () => {
  await render(<PostcardsTab postcards={[]} isOwner={false} actions={NO_ACTIONS} loading />);
  expect(screen.getByRole('progressbar', { name: 'Loading postcards' })).toBeTruthy();
  expect(screen.queryByTestId('postcard-empty-state')).toBeNull();
});
