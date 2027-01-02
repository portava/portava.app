import React from 'react';
import { Linking, StyleSheet } from 'react-native';
import { fireEvent, render, within, waitFor } from '@testing-library/react-native';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: {
    ...jest.requireActual('expo-router').router,
    push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(),
  },
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 24, bottom: 34, left: 0, right: 0 }),
}));
jest.mock('../../../src/context/SessionContext', () => ({ ...jest.requireActual('../../../src/context/SessionContext'), useSession: () => ({ isAuthed: mockAuthed }) }));
import { router } from 'expo-router';
import { VERIFICATION_KEPT, VERIFICATION_NEVER_STORED } from '../../../src/lib/verificationDisclosure';
import PrivacyInformationScreen from '../privacy-policy';
const policyKeys = ['EXPO_PUBLIC_PRIVACY_POLICY_URL', 'EXPO_PUBLIC_IDENTITY_PROVIDER_PRIVACY_URL', 'EXPO_PUBLIC_PRIVACY_CONTACT_URL', 'EXPO_PUBLIC_ACCOUNT_DELETION_URL', 'EXPO_PUBLIC_SUPPORT_URL'] as const;
const previousPolicyEnv = Object.fromEntries(policyKeys.map(key => [key, process.env[key]]));
let mockAuthed = true;
beforeEach(() => {
  jest.clearAllMocks(); mockAuthed = true;
  for (const key of policyKeys) delete process.env[key];
  jest.mocked(router.canGoBack).mockReturnValue(true);
  jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Network is forbidden in this test'));
});

afterEach(() => {
  expect(globalThis.fetch).not.toHaveBeenCalled();
  jest.restoreAllMocks();
  for (const key of policyKeys) {
    if (previousPolicyEnv[key] === undefined) delete process.env[key];
    else process.env[key] = previousPolicyEnv[key];
  }
});

describe('Owner-configured privacy destinations', () => {
  it('opens the exact published destinations only after a deliberate tap', async () => {
    process.env.EXPO_PUBLIC_PRIVACY_POLICY_URL = 'https://policy.privacy-fixture.com/privacy';
    process.env.EXPO_PUBLIC_IDENTITY_PROVIDER_PRIVACY_URL = 'https://provider.privacy-fixture.com/privacy';
    process.env.EXPO_PUBLIC_PRIVACY_CONTACT_URL = 'https://support.privacy-fixture.com/privacy';
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    const screen = await render(<PrivacyInformationScreen />);
    expect(screen.getByText('Privacy policy')).toBeTruthy();
    expect(screen.queryByText('About identity checks')).toBeNull();
    expect(open).not.toHaveBeenCalled();
    for (const [label, url] of [
      ['Read privacy policy', process.env.EXPO_PUBLIC_PRIVACY_POLICY_URL],
      ['Verification service privacy policy', process.env.EXPO_PUBLIC_IDENTITY_PROVIDER_PRIVACY_URL],
      ['Contact about privacy', process.env.EXPO_PUBLIC_PRIVACY_CONTACT_URL],
    ]) {
      await fireEvent.press(screen.getByRole('link', { name: label }));
      expect(open).toHaveBeenLastCalledWith(url);
    }
  });
  it('withholds malformed or credential-bearing links and preserves the unavailable state', async () => {
    process.env.EXPO_PUBLIC_PRIVACY_POLICY_URL = 'http://policy.privacy-fixture.com/privacy';
    process.env.EXPO_PUBLIC_IDENTITY_PROVIDER_PRIVACY_URL = 'javascript:alert(1)';
    process.env.EXPO_PUBLIC_PRIVACY_CONTACT_URL = 'https://user:secret@support.privacy-fixture.com/privacy';
    const screen = await render(<PrivacyInformationScreen />);
    expect(screen.getByText('About identity checks')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Read privacy policy' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Verification service privacy policy' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Contact about privacy' })).toBeNull();
  });
  it('reports external-link failure without claiming the policy was opened', async () => {
    process.env.EXPO_PUBLIC_PRIVACY_POLICY_URL = 'https://policy.privacy-fixture.com/privacy';
    jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('offline'));
    const screen = await render(<PrivacyInformationScreen />);
    await fireEvent.press(screen.getByRole('link', { name: 'Read privacy policy' }));
    await waitFor(() => expect(screen.getByText('Could not open this link. Please try again.')).toBeTruthy());
  });
});

describe('TV-7c — limited privacy information, not a published policy', () => {
  it('explains the scope without publishing drafts or placeholder links', async () => {
    const screen = await render(<PrivacyInformationScreen />);
    expect(screen.getAllByRole('header')[0].props.children).toBe('About identity checks');
    expect(screen.getByText(/A full privacy policy is not available here yet/)).toBeTruthy();
    expect(screen.getByText(/Reading this information does not give consent/)).toBeTruthy();
    expect(screen.queryByText(/approval|legal review|has not been supplied/i)).toBeNull();
    expect(screen.queryByText('Privacy contact')).toBeNull();
    expect(screen.queryByText(/\[(?:COMPANY LEGAL NAME|PRIVACY EMAIL|ADDRESS|DATE|PROVIDER NAME|LINK)\]/)).toBeNull();
    expect(screen.queryByText(/last updated:|legally compliant|we don.t sell|no ads/i)).toBeNull();
    expect(router.push).not.toHaveBeenCalled();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /accept|agree|verify/i })).toBeNull();
    expect(screen.getByText(/does not give consent/)).toBeTruthy();
  });

  it('reuses every existing identity disclosure and explains the provider and profile boundaries', async () => {
    const screen = await render(<PrivacyInformationScreen />);
    for (const item of [...VERIFICATION_NEVER_STORED, ...VERIFICATION_KEPT]) {
      expect(screen.getByText(`• ${item.label}`)).toBeTruthy();
    }
    expect(screen.getByText(/session associated with your account/)).toBeTruthy();
    expect(screen.getByText(/Document capture and any selfie check/)).toBeTruthy();
    expect(screen.getByText(/verified adult/)).toBeTruthy();
    expect(screen.getByText(/birth date you enter separately in your profile/)).toBeTruthy();
    expect(screen.getByText(/provider name, session reference, and creation, update, verification and expiry times/)).toBeTruthy();
    expect(screen.queryByText(/Stripe|Persona|Sumsub/)).toBeNull();
  });

  it('describes cleanup and erasure without claiming deployed or guaranteed deletion', async () => {
    const screen = await render(<PrivacyInformationScreen />);
    expect(screen.getByText(/A provider request can fail/)).toBeTruthy();
    expect(screen.getByText(/failed or expired checks older than 90 days/)).toBeTruthy();
    expect(screen.getByText(/last status update/)).toBeTruthy();
    expect(screen.getByText(/does not target successful checks/)).toBeTruthy();
    expect(screen.getByText(/does not confirm that cleanup has run/)).toBeTruthy();
    expect(screen.getByText(/Moderation history is separate/)).toBeTruthy();
  });

  it('keeps information scrollable, scalable and untruncated with safe-area padding', async () => {
    const screen = await render(<PrivacyInformationScreen />);
    const scroll = screen.getByTestId('privacy-information-content');
    expect(StyleSheet.flatten(scroll.props.contentContainerStyle).paddingBottom).toBeGreaterThan(34);
    for (const text of within(scroll).getAllByText(/./)) {
      expect(text.props.allowFontScaling).not.toBe(false);
      expect(text.props.numberOfLines).toBeUndefined();
    }
    for (const heading of screen.getAllByRole('header')) {
      expect(heading.props.selectable).toBe(true);
    }
    for (const link of screen.getAllByRole('link')) {
      expect(StyleSheet.flatten(link.props.style).minHeight).toBeGreaterThanOrEqual(44);
    }
  });

  it.each([
    ['Privacy settings', '/profile/edit/privacy'],
    ['Identity verification', '/profile/verification'],
  ])('opens %s only after its accessible link is pressed', async (label, destination) => {
    const screen = await render(<PrivacyInformationScreen />);
    expect(router.push).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('link', { name: label }));
    expect(router.push).toHaveBeenCalledWith(destination);
    expect(router.push).toHaveBeenCalledTimes(1);
  });

  it('returns to the previous screen using the accessible Back button', async () => {
    const screen = await render(<PrivacyInformationScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(router.back).toHaveBeenCalledTimes(1);
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('falls back to Edit & Settings for a signed-in user without navigation history', async () => {
    jest.mocked(router.canGoBack).mockReturnValue(false);
    const screen = await render(<PrivacyInformationScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(router.replace).toHaveBeenCalledWith('/profile/edit');
    expect(router.back).not.toHaveBeenCalled();
  });
});

// 2026-10-17 (wave 4, census-trust TV-7c restatement). A mutation that rewrote the
// erasure sentence to "Account deletion deletes Portava's verification records"
// left every case above green: the ORDER the data flow states — the provider is
// asked first, because the reference that lets anyone ask is deleted with the
// row (census-trust TV-7a) — was unpinned. Appended so no line above moves.
describe('TV-7c — the stated erasure order of the identity-check data flow', () => {
  it('says the verification service is asked to delete its copy BEFORE Rumazi deletes its records, and where deletion is requested', async () => {
    const screen = await render(<PrivacyInformationScreen />);
    expect(screen.getByText(/asking the verification service to delete its copy before\s+deleting Rumazi.s verification records/)).toBeTruthy();
    expect(screen.getByText(/Settings → Account → Delete account/)).toBeTruthy();
  });
});

describe('Privacy before and after sign-in', () => {
  it('offers public account help before sign-in without opening a private page', async () => {
    mockAuthed = false;
    jest.mocked(router.canGoBack).mockReturnValue(false);
    process.env.EXPO_PUBLIC_SUPPORT_URL = 'https://support.privacy-fixture.com/help';
    process.env.EXPO_PUBLIC_ACCOUNT_DELETION_URL = 'https://support.privacy-fixture.com/delete';
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    const screen = await render(<PrivacyInformationScreen />);
    expect(screen.queryByText('Related settings')).toBeNull();
    expect(screen.getAllByRole('link')).toHaveLength(2);
    expect(open).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('link', { name: 'Contact support' }));
    await fireEvent.press(screen.getByRole('link', { name: 'Request account deletion online' }));
    expect(open.mock.calls).toEqual([[process.env.EXPO_PUBLIC_SUPPORT_URL], [process.env.EXPO_PUBLIC_ACCOUNT_DELETION_URL]]);
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(router.replace).toHaveBeenCalledWith('/(auth)/sign-in');
    expect(router.push).not.toHaveBeenCalled();
  });

  it('keeps the policy available after sign-out and hides the settings controls', async () => {
    process.env.EXPO_PUBLIC_PRIVACY_POLICY_URL = 'https://policy.privacy-fixture.com/privacy';
    const screen = await render(<PrivacyInformationScreen />);
    await fireEvent.press(screen.getByRole('link', { name: 'Account settings' }));
    expect(router.push).toHaveBeenCalledWith('/profile/edit/account');
    mockAuthed = false;
    await screen.rerender(<PrivacyInformationScreen />);
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Read privacy policy' })).toBeTruthy();
  });

  it('never offers an invalid policy or account link', async () => {
    mockAuthed = false;
    process.env.EXPO_PUBLIC_PRIVACY_POLICY_URL = 'https://example.org/privacy';
    process.env.EXPO_PUBLIC_SUPPORT_URL = 'https://127.0.0.1/account';
    process.env.EXPO_PUBLIC_ACCOUNT_DELETION_URL = 'https://help.privacy-fixture.com/delete?secret=value';
    const screen = await render(<PrivacyInformationScreen />);
    expect(screen.queryAllByRole('link')).toEqual([]);
    expect(screen.queryByText('Account help')).toBeNull();
    expect(screen.getByText('About identity checks')).toBeTruthy();
  });
});
