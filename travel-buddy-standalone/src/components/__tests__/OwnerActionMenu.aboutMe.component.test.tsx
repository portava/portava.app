/**
 * The bio input lives on Identity. About Me edits interests and travel style.
 *
 * ## Mock strategy
 * OwnerActionMenu renders PassportOwnerMenuSheet which uses react-native Modal.
 * The Modal Proxy mock is required to avoid overlapping act() scopes — see
 * .agents/memory/modal-proxy-mock.md.
 */

import React from 'react';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() },
}));

jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  const R = require('react');
  // NOTE: Modal Proxy mock — avoids overlapping act() from Modal animation lifecycle
  const MockModal = ({ children, visible }: { children: React.ReactNode; visible: boolean }) =>
    visible ? R.createElement(actual.View, null, children) : null;
  const MockActivityIndicator = () => null;
  return new Proxy(actual, {
    get(target: typeof actual, prop: string, receiver: unknown) {
      if (prop === 'Modal') return MockModal;
      if (prop === 'ActivityIndicator') return MockActivityIndicator;
      if (prop === 'Share') return { share: jest.fn().mockResolvedValue({}) };
      return Reflect.get(target, prop, receiver);
    },
  });
});

import { render } from '@testing-library/react-native';
import { OwnerActionMenu } from '../OwnerActionMenu.tsx';

const mockPush = router.push as jest.Mock;

const defaultProps = {
  visible: true,
  onClose: jest.fn(),
  username: 'testuser',
  onEditProfile: jest.fn(),
  onSettings: jest.fn(),
  onViewAsPublic: jest.fn(),
};

describe('OwnerActionMenu — Edit Bio button', () => {
  beforeEach(() => {
    mockPush.mockClear();
    defaultProps.onClose.mockClear();
  });

  it('navigates to /profile/edit/identity when Edit Bio is tapped', async () => {
    await render(<OwnerActionMenu {...defaultProps} />);

    fireEvent.press(screen.getByRole('button', { name: 'Edit Bio' }));

    // BUG CC fix: navigation is deferred until after the sheet's close
    // animation finishes (see closeThenNavigate in PassportOwnerMenuSheet),
    // so it no longer fires synchronously with the press.
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/profile/edit/identity'));
  });

  it('does NOT navigate to the old dead route /profile/about', async () => {
    await render(<OwnerActionMenu {...defaultProps} />);

    fireEvent.press(screen.getByRole('button', { name: 'Edit Bio' }));

    await waitFor(() => expect(mockPush).toHaveBeenCalled());
    const calledWith = mockPush.mock.calls.map((c) => c[0]);
    expect(calledWith).not.toContain('/profile/about');
    expect(calledWith).not.toContain('/profile/edit/about');
  });
});
