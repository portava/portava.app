/**
 * Settings → Account — "Download your data".
 *
 *   A1  the row is there for a signed-in person, and pressing it downloads;
 *   A2  a failed download says why, in words a person can act on;
 *   A3  a second press while one is running does not start another;
 *   A4  before the button, uncut, the screen says that the file holds safety
 *       reports: somebody they reported may be able to open their phone.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { Alert } from 'react-native';
import { render, screen, fireEvent, act } from '@testing-library/react-native';

// NOTE: intentionally exhaustive — the screen only calls router.replace on log out.
jest.mock('expo-router', () => ({ router: { replace: jest.fn(), push: jest.fn(), back: jest.fn() } }));

let mockViewer = 'mira';
const mockSignOut = jest.fn();
const mockDelete = jest.fn();
const mockDeactivate = jest.fn();
jest.mock('../../../../src/services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../../../src/services/messagingOwnerRequest.ts'),
  captureMessagingOwnerRequest: () => {
    const ownerId = mockViewer;
    return { ownerId, sessionId: ownerId, isCurrent: () => mockViewer === ownerId, invalidate: jest.fn() };
  },
}));
// NOTE: intentionally exhaustive — the screen reads the session email once.
jest.mock('../../../../src/lib/supabase', () => ({
  supabase: { auth: { getSession: () => Promise.resolve({ data: { session: { user: { id: mockViewer, email: mockViewer + '@example.com' } } } }) } },
}));

// NOTE: intentionally exhaustive — a signed-in, configured session.
jest.mock('../../../../src/context/SessionContext', () => ({
  useSession: () => ({ signOut: mockSignOut, userId: mockViewer, isAuthed: true, configured: true }),
}));

// NOTE: intentionally exhaustive — the account flows the screen imports; only the status read runs on mount.
jest.mock('../../../../src/services/profile', () => ({
  getAccountStatus: () => Promise.resolve({ ok: true, data: { accountStatus: 'active' } }),
  deactivateAccount: (...args: unknown[]) => mockDeactivate(...args),
  reactivateAccount: jest.fn(),
  requestAccountDeletion: (...args: unknown[]) => mockDelete(...args),
}));

const mockDownload = jest.fn();
// NOTE: intentionally exhaustive — the download itself is covered by
// src/services/__tests__/dataExport.component.test.ts; the real message map is kept.
jest.mock('../../../../src/services/dataExport', () => ({
  downloadMyData: (...a: unknown[]) => mockDownload(...a),
  dataExportErrorMessage: jest.requireActual('../../../../src/services/dataExport').dataExportErrorMessage,
}));

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// NOTE: intentionally exhaustive — useBottomInset imports native inset hooks
// that are unavailable in jest-expo JSDOM; only PlainBottomFiller is used by SettingsUI.
jest.mock('../../../../src/hooks/useBottomInset', () => ({
  PlainBottomFiller: () => null,
  useBottomInset: () => 0,
  useLayoverAwareBottomInset: () => 0,
}));

import AccountScreen from '../account';
import { router } from 'expo-router';
import { setDiscoveryViewerFromSession } from '../../../../src/services/discoveryViewerScope.ts';

let alertSpy: jest.SpyInstance;
beforeEach(() => {
  mockViewer = 'mira';
  mockDeactivate.mockReset().mockResolvedValue({ ok: true, data: { deactivated: true } });
  mockDelete.mockReset().mockResolvedValue({ ok: true, data: { deletionScheduled: true } });
  mockSignOut.mockClear();
  mockDownload.mockReset();
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => { alertSpy.mockRestore(); });

describe('Account — Download your data', () => {
  it('A1 the row is there and pressing it downloads, with no alert on success', async () => {
    mockDownload.mockResolvedValue({ ok: true, sections: 39, complete: true });
    await render(<AccountScreen />);
    const row = await screen.findByTestId('account-download-data');
    expect(screen.getByText('Download your data')).toBeTruthy();
    await act(async () => { fireEvent.press(row); });
    expect(mockDownload).toHaveBeenCalledTimes(1);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('A2 a failed download says why', async () => {
    mockDownload.mockResolvedValue({ ok: false, error: 'rate_limited' });
    await render(<AccountScreen />);
    await act(async () => { fireEvent.press(await screen.findByTestId('account-download-data')); });
    expect(alertSpy).toHaveBeenCalledWith('Could not download your data', expect.stringMatching(/a few times this hour/));
  });

  it('A3 a second press while one is running does not start another', async () => {
    let finish: (v: unknown) => void = () => {};
    mockDownload.mockReturnValue(new Promise((r) => { finish = r; }));
    await render(<AccountScreen />);
    const row = await screen.findByTestId('account-download-data');
    await act(async () => { fireEvent.press(row); });
    await act(async () => { fireEvent.press(screen.getByTestId('account-download-data')); });
    expect(mockDownload).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Download your data', busy: true, disabled: true })).toBeTruthy(); // the spinner alone is silent
    await act(async () => { finish({ ok: true, sections: 39, complete: true }); });
  });

  it('A4 says before the button that the file holds safety reports, and says it whole', async () => {
    const ui = await render(<AccountScreen />);
    await screen.findByTestId('account-download-data');
    const warning = screen.getByText(/safety reports, alerts and Safe Return sessions/);
    expect(warning).toHaveTextContent(/only you can open it/);
    expect(warning.props.numberOfLines).toBeUndefined();
    const drawn = JSON.stringify(ui.toJSON());
    expect(drawn.indexOf('safety reports, alerts and')).toBeLessThan(drawn.indexOf('Download your data'));
    expect(mockDownload).not.toHaveBeenCalled();
  });
});

function confirmLast() {
  const buttons = alertSpy.mock.calls[alertSpy.mock.calls.length - 1][2];
  return buttons[buttons.length - 1].onPress();
}

it('retires the previous address on account switch', async () => {
  const ui = await render(<AccountScreen />);
  expect(await screen.findByText('mira@example.com')).toBeTruthy();
  mockViewer = 'sam';
  await ui.rerender(<AccountScreen />);
  expect(screen.queryByText('mira@example.com')).toBeNull();
  expect(await screen.findByText('sam@example.com')).toBeTruthy();
});

it('does not honor a prior account’s final delete confirmation', async () => {
  const ui = await render(<AccountScreen />);
  await fireEvent.press(await screen.findByLabelText('Delete account'));
  confirmLast();
  expect(alertSpy).toHaveBeenLastCalledWith('Are you absolutely sure?', expect.any(String), expect.any(Array));
  mockViewer = 'sam';
  await ui.rerender(<AccountScreen />);
  await confirmLast();
  expect(mockDelete).not.toHaveBeenCalled();
});

it('does not sign out the next viewer when an earlier deactivation completes', async () => {
  mockDeactivate.mockImplementationOnce(async () => { mockViewer = 'sam'; return { ok: true, data: { deactivated: true } }; });
  await render(<AccountScreen />);
  await fireEvent.press(await screen.findByText('Deactivate account'));
  await confirmLast();
  expect(mockDeactivate).toHaveBeenCalledTimes(1);
  expect(mockSignOut).not.toHaveBeenCalled();
});

it.each(['new-viewer', null])('routes to sign-in only when logout leaves the viewer %s', async next => {
  jest.mocked(router.replace).mockClear();
  mockSignOut.mockImplementationOnce(async () => { setDiscoveryViewerFromSession(next); });
  setDiscoveryViewerFromSession(mockViewer);
  try {
    await render(<AccountScreen />);
    await fireEvent.press(await screen.findByText('Log out'));
    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledTimes(next ? 0 : 1);
  } finally {
    await act(async () => { setDiscoveryViewerFromSession(null); });
  }
});

const mockMayLogOut = jest.fn(async () => true);
// NOTE: intentionally exhaustive. The question itself is covered by app/settings/__tests__/logOut.crewShares.
jest.mock('../../../../src/features/trips/crew/ownShares.ts', () => ({ mayLogOut: () => mockMayLogOut() }));
it('"Log out" asks about a running location share first, and logs out only on a yes', async () => {
  mockMayLogOut.mockClear();
  await render(<AccountScreen />);
  mockMayLogOut.mockResolvedValueOnce(false);
  await act(async () => { fireEvent.press(await screen.findByText('Log out')); });
  expect(mockMayLogOut).toHaveBeenCalledTimes(1);
  expect(mockSignOut).not.toHaveBeenCalled();
  await act(async () => { fireEvent.press(screen.getByText('Log out')); });
  expect(mockSignOut).toHaveBeenCalledTimes(1);
});
