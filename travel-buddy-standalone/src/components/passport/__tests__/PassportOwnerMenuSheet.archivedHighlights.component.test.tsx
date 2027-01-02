/**
 * §21 Archive is reachable from the owner's own passport.
 *
 * Highlights/Memories Development Architecture Spec v1 §21: an archived
 * Highlight is retained and removed from normal browsing "unless EXPLICITLY
 * REQUESTED". `/highlights/archived` is the explicit request; a screen nothing
 * navigates to is not a request anybody can make, and Archive would be a
 * one-way door.
 *
 * This asserts the LINK, not the screen — that is
 * `app/highlights/__tests__/archived.screen.component.test.tsx` — and it
 * asserts it against the shipped route string, so a rename that leaves this
 * item pointing nowhere fails here rather than in somebody's hands.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { Alert, Linking } from 'react-native';
import { ACCOUNT_SUPPORT_EMAIL } from '../../../lib/accountAppealContact.ts';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react-native';

const mockPush = jest.fn();

// NOTE: intentionally exhaustive — expo-router's real module needs a navigator
// context this unit does not mount. `closeThenNavigate` uses router.push only.
jest.mock('expo-router', () => ({
  router: { push: (...a: unknown[]) => mockPush(...a), back: jest.fn() },
}));

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

import { PassportOwnerMenuSheet } from '../PassportOwnerMenuSheet.tsx';
import { PORTAVA_ROUTES } from '../../../navigation/portavaRoutes.ts';

describe('§21 archived highlights are explicitly requestable', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockPush.mockReset();
  });

  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  it('is registered as a real, owner-scoped route', () => {
    const entry = PORTAVA_ROUTES.find((r) => r.path === 'highlights/archived');
    expect(entry).toBeDefined();
    expect(entry?.requiresAuth).toBe(true);
    expect(entry?.ownerOnly).toBe(true);
  });

  it.each(['edit-profile', 'preview-public', 'change-photo', 'change-cover', 'reorder-sections', 'reorder-tabs', 'highlights', 'create', 'my-stamps'])('dismisses before opening %s', async key => {
    const onClose = jest.fn();
    const open = jest.fn();
    await render(
      <PassportOwnerMenuSheet visible onClose={onClose} username="me" onEditProfile={open} onViewAsPublic={open}
        onChangeAvatar={open} onChangeCover={open} onArrangeSections={open} onArrangeTabs={open}
        onManageHighlights={open} onCreatePress={open} onViewMyStamps={open} />,
    );
    await fireEvent.press(screen.getByTestId(`owner-menu-${key}`));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
    jest.advanceTimersByTime(320);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('opens the same availability editor as the Passport chip', async () => {
    await render(<PassportOwnerMenuSheet visible onClose={jest.fn()} username="me" onEditProfile={jest.fn()} />);
    await fireEvent.press(screen.getByTestId('owner-menu-availability'));
    jest.advanceTimersByTime(320);
    expect(mockPush).toHaveBeenCalledWith('/passport/availability');
  });

  it('asks before opening the support email composer', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    try {
      await render(<PassportOwnerMenuSheet visible onClose={jest.fn()} username="me" onEditProfile={jest.fn()} />);
      await fireEvent.press(screen.getByTestId('owner-menu-help'));
      jest.advanceTimersByTime(320);
      expect(open).not.toHaveBeenCalled();
      const [, message, actions] = alert.mock.calls[0];
      expect(message).toContain(ACCOUNT_SUPPORT_EMAIL);
      actions?.find(action => action.text === 'Open email')?.onPress?.();
      expect(open).toHaveBeenCalledWith(`mailto:${ACCOUNT_SUPPORT_EMAIL}`);
    } finally {
      alert.mockRestore();
      open.mockRestore();
    }
  });

  it('the owner menu offers it and navigates there', async () => {
    const onClose = jest.fn();
    await render(
      <PassportOwnerMenuSheet visible onClose={onClose} username="me" onEditProfile={() => {}} />,
    );

    const item = await screen.findByTestId('owner-menu-archived-highlights');
    await fireEvent.press(item);

    // The sheet closes first and the navigation is deferred past the close
    // animation (closeThenNavigate); without draining the timer nothing pushes.
    expect(onClose).toHaveBeenCalled();
    await act(async () => { await jest.runOnlyPendingTimersAsync(); });
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/highlights/archived'));
  });
});
