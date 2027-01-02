/**
 * sign-in.component.test.tsx
 *
 * Render test for the redesigned login / welcome screen.
 * Confirms that the new brand components, social buttons, form fields,
 * and primary CTA are all present in the tree.
 *
 * Deliberately keeps mocks minimal — we mock only things that would crash
 * the test environment (network, native modules, router).
 */

import React from 'react';
import { AccessibilityInfo, DeviceEventEmitter, Platform, ScrollView, StyleSheet, TextInput } from 'react-native';
import { act, render, screen, fireEvent } from '@testing-library/react-native';

// ── Router ────────────────────────────────────────────────────────────────────
// NOTE: intentionally exhaustive — test only exercises the mocked navigation methods; spreading
// requireActual would pull in real Expo Router internals that crash the test renderer.
jest.mock('expo-router', () => ({
  router: { replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: jest.fn() },
  useLocalSearchParams: jest.fn().mockReturnValue({}),
}));

// ── Safe area ─────────────────────────────────────────────────────────────────
// The privacy navigation tests use the native stack's SafeAreaProvider.
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// ── Session context ───────────────────────────────────────────────────────────
const mockSignInSession = { userId: 'u1', isAuthed: false, loading: false, configured: true };
// NOTE: intentionally exhaustive — the sign-in view only reads this session state;
// spreading requireActual would import the real context's Supabase subscription.
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => mockSignInSession,
}));

// ── Supabase guard ────────────────────────────────────────────────────────────
// NOTE: intentionally exhaustive — only the isSupabaseConfigured flag is read here;
// the real client would attempt a network connection on import.
jest.mock('../../../src/lib/supabase', () => ({
  isSupabaseConfigured: true,
}));

// ── Auth services (stub — no network calls) ───────────────────────────────────
// NOTE: intentionally exhaustive — these are fire-and-forget stubs for the auth flow;
// spreading requireActual would invoke real Supabase calls in the test environment.
jest.mock('../../../src/services/auth', () => ({
  ensureProfile:         jest.fn().mockResolvedValue(undefined),
  signIn:                jest.fn().mockResolvedValue({ error: null, userId: 'u1' }),
  signUp:                jest.fn().mockResolvedValue({ error: null, userId: 'u1' }),
  requestPasswordReset:  jest.fn().mockResolvedValue({ error: null }),
  lookupUsernameByEmail: jest.fn().mockResolvedValue({ handle: 'traveler', error: null }),
  getSignupStatus:       jest.fn().mockResolvedValue({ signupsEnabled: true, inviteOnly: false }),
}));

// NOTE: intentionally exhaustive — only getMyProfile is called after sign-in; the real
// module would hit the network and requires auth state unavailable in the test renderer.
jest.mock('../../../src/services/profile', () => ({
  getMyProfile: jest.fn().mockResolvedValue({ ok: true, data: { displayName: 'Test', username: 'test' } }),
}));

// ── Provider availability (build + backend) ───────────────────────────────────
// The real getAuthProviderAvailability reads GET /auth/v1/settings; the real
// buildCanSignInWithApple reads expo-constants. Both are swapped per test below.
jest.mock('../../../src/services/authProviders', () => ({
  ...jest.requireActual('../../../src/services/authProviders'),
  getAuthProviderAvailability: jest.fn().mockResolvedValue({ apple: true, google: true, email: true }),
}));
jest.mock('../../../src/lib/buildCapabilities', () => ({
  ...jest.requireActual('../../../src/lib/buildCapabilities'),
  buildCanSignInWithApple: jest.fn().mockReturnValue(true),
  // Store build by default: no diagnostics line. The real one reads expo-constants and the inlined env.
  testBuildDiagnosticsLine: jest.fn().mockReturnValue(null),
  // Store build by default: a Google browser session that closes without returning says nothing.
  testBuildBrowserSignInClosedLine: jest.fn().mockReturnValue(null),
}));

// ── Browser / native sign-in (Google, Apple) ──────────────────────────────────
// The real signInWithGoogle opens a browser session; each test below says how it ended.
jest.mock('../../../src/services/ssoAuth', () => ({
  ...jest.requireActual('../../../src/services/ssoAuth'),
  signInWithApple: jest.fn(),
  signInWithGoogle: jest.fn().mockResolvedValue({ userId: null, error: null, cancelled: true }),
}));

// ── react-native-svg (simplified stub for test renderer) ─────────────────────
jest.mock('react-native-svg', () => {
  const React = require('react');
  const { View, Text } = require('react-native');
  const stub = (name: string) =>
    ({ children, ...props }: any) =>
      React.createElement(View, { testID: `svg-${name}`, ...props }, children);

  return {
    __esModule: true,
    default: stub('Svg'),
    Svg:            stub('Svg'),
    Path:           stub('Path'),
    Rect:           stub('Rect'),
    G:              stub('G'),
    Defs:           stub('Defs'),
    LinearGradient: stub('LinearGradient'),
    Stop:           stub('Stop'),
    Text:           ({ children, ...p }: any) => React.createElement(Text, p, children),
    TextPath:       ({ children, ...p }: any) => React.createElement(Text, p, children),
    Line:           stub('Line'),
  };
});

// ── expo-linear-gradient ──────────────────────────────────────────────────────
jest.mock('expo-linear-gradient', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    LinearGradient: ({ children, ...p }: any) => React.createElement(View, p, children),
  };
});

// ── @expo/vector-icons ────────────────────────────────────────────────────────
jest.mock('@expo/vector-icons', () => {
  const React = require('react');
  const { Text } = require('react-native');
  return {
    Ionicons: ({ name, ...p }: any) =>
      React.createElement(Text, { testID: `icon-${name}`, ...p }, name),
  };
});

// ── Background images (no network) ───────────────────────────────────────────
// NOTE: intentionally exhaustive — fixed test images prevent random background rotation
// from affecting snapshot assertions; spreading requireActual would import real asset URIs.
jest.mock('../../../constants/loginBackgrounds', () => ({
  LOGIN_BACKGROUNDS: [
    { uri: 'https://example.com/img1.jpg' },
    { uri: 'https://example.com/img2.jpg' },
  ],
  BG_DISPLAY_DURATION_MS: 99999,
  BG_FADE_DURATION_MS:    1,
}));

// ─────────────────────────────────────────────────────────────────────────────

import { NavigationContainer, createNavigationContainerRef } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import PrivacyInformationScreen from '../../settings/privacy-policy';
import { PORTAVA_ROUTES } from '../../../src/navigation/portavaRoutes';

import SignIn from '../sign-in';
import { moveTo, photoIsThere } from './photoGoesUp.ts';
import * as authProviders from '../../../src/services/authProviders';
import * as buildCapabilities from '../../../src/lib/buildCapabilities';
import * as ssoAuth from '../../../src/services/ssoAuth';

describe('SignIn screen — redesign smoke test', () => {
  it('announces the tilted greeting as a single heading', async () => {
    await render(<SignIn />);
    expect(screen.getByRole('header', { name: 'Welcome back.' })).toBeTruthy();
  });

  it('renders the wordmark with the name of the app', async () => {
    await render(<SignIn />);
    expect(screen.getByLabelText('Rumazi')).toHaveTextContent('Rumazi');
    expect(screen.queryByText(/PORTAV/)).toBeNull();
  });

  it('renders "Continue with Apple" social button', async () => {
    await render(<SignIn />);
    expect(screen.getByLabelText('Continue with Apple')).toBeTruthy();
  });

  it('renders "Continue with Google" social button', async () => {
    await render(<SignIn />);
    expect(screen.getByLabelText('Continue with Google')).toBeTruthy();
  });

  it('renders Email input', async () => {
    await render(<SignIn />);
    expect(screen.getByLabelText('Email')).toBeTruthy();
  });

  it('renders Password input', async () => {
    await render(<SignIn />);
    expect(screen.getByLabelText('Password')).toBeTruthy();
  });

  it('renders the Sign In gradient button', async () => {
    await render(<SignIn />);
    expect(screen.getByLabelText('Sign In')).toBeTruthy();
  });

  it('renders the New to Rumazi passport card', async () => {
    await render(<SignIn />);
    expect(screen.getByLabelText('Rumazi passport')).toBeTruthy();
  });

  it('renders "Create your Passport" CTA', async () => {
    await render(<SignIn />);
    expect(screen.getByLabelText('Create your Passport')).toBeTruthy();
  });

  it('describes the five features together without presenting an inactive tab bar', async () => {
    await render(<SignIn />);
    const features = screen.getByText(/meet travelers.*discover events.*join local plans.*explore nightlife.*share your trip/i);
    expect(features.props.onPress).toBeUndefined();
  });
});

// ── Invite-only beta: the sign-up form says so BEFORE anyone types a password ──
// GET /api/auth/signup-status is read when the sign-up form opens. While it says
// inviteOnly (or sign-ups are closed) the screen shows why and the Create
// Account button is disabled, so pressing it cannot call signUp. The healthy
// case is asserted beside it: an open beta shows no message and creates.
describe('SignIn screen — invite-only sign-up', () => {
  const auth = jest.requireMock('../../../src/services/auth') as {
    getSignupStatus: jest.Mock; signUp: jest.Mock;
  };

  beforeEach(() => {
    auth.signUp.mockClear();
    auth.getSignupStatus.mockReset();
  });

  async function openSignup() {
    await render(<SignIn />);
    await fireEvent.press(screen.getByLabelText('Create your Passport'));
  }

  it('waits for signup status on both submit paths and keeps login credentials out of registration', async () => {
    let open!: () => void;
    auth.getSignupStatus.mockImplementationOnce(() => new Promise(resolve => {
      open = () => resolve({ signupsEnabled: true, inviteOnly: false });
    }));
    await render(<SignIn />);
    await fireEvent.changeText(screen.getByLabelText('Email'), 'someone@example.com');
    await fireEvent.changeText(screen.getByLabelText('Password'), 'sign-in-only');
    await fireEvent.press(screen.getByLabelText('Show password'));
    await fireEvent.press(screen.getByLabelText('Create your Passport'));
    const password = screen.getByLabelText('Password');
    expect(password.props).toMatchObject({ secureTextEntry: true, value: '' });
    await fireEvent.changeText(password, 'registration');
    const button = () => screen.getByRole('button', { name: 'Create Account' });
    expect(button().props.accessibilityState).toMatchObject({ busy: true, disabled: true });
    await fireEvent.press(button());
    await fireEvent(password, 'submitEditing');
    expect(auth.signUp).not.toHaveBeenCalled();
    await act(async () => open());
    expect(button().props.accessibilityState).toMatchObject({ busy: false, disabled: false });
  });

  it('INVITE-ONLY: shows the invite-only message and Create Account cannot submit', async () => {
    auth.getSignupStatus.mockResolvedValue({ signupsEnabled: true, inviteOnly: true });
    await openSignup();
    const msg = await screen.findByTestId('signup-gate-message');
    expect(msg.props.children).toMatch(/invite-only beta/);
    await fireEvent.changeText(screen.getByLabelText('Email'), 'someone@example.com');
    await fireEvent.changeText(screen.getByLabelText('Password'), 'long-enough');
    await fireEvent.press(screen.getByText('Create Account'));
    expect(auth.signUp).not.toHaveBeenCalled();
  });

  it('CLOSED: disable_signups shows the closed message', async () => {
    auth.getSignupStatus.mockResolvedValue({ signupsEnabled: false, inviteOnly: true });
    await openSignup();
    const msg = await screen.findByTestId('signup-gate-message');
    expect(msg.props.children).toMatch(/temporarily closed/);
  });

  it('keeps confirmation instructions visible and withholds onboarding when signup has no session', async () => {
    auth.getSignupStatus.mockResolvedValue({ signupsEnabled: true, inviteOnly: false });
    auth.signUp.mockResolvedValueOnce({ userId: null, error: null });
    const replace = jest.mocked(require('expo-router').router.replace);
    replace.mockClear();
    await openSignup();
    await fireEvent.changeText(screen.getByLabelText('Email'), 'someone@example.com');
    await fireEvent.changeText(screen.getByLabelText('Password'), 'fixture-password');
    await fireEvent.press(screen.getByText('Create Account'));
    expect(await screen.findByText('Check your email to confirm your account, then sign in.')).toBeTruthy();
    expect(replace).not.toHaveBeenCalledWith('/(auth)/onboarding');
    expect(screen.getByLabelText('Password').props.value).toBe('');
  });

  it('OPEN: no message, and Create Account submits', async () => {
    auth.getSignupStatus.mockResolvedValue({ signupsEnabled: true, inviteOnly: false });
    await openSignup();
    expect(auth.getSignupStatus).toHaveBeenCalled();
    expect(screen.queryByTestId('signup-gate-message')).toBeNull();
    await fireEvent.changeText(screen.getByLabelText('Email'), 'someone@example.com');
    await fireEvent.changeText(screen.getByLabelText('Password'), 'long-enough');
    await fireEvent.press(screen.getByText('Create Account'));
    expect(auth.signUp).toHaveBeenCalledTimes(1);
  });
});

describe('SignIn screen — social buttons follow what the build and the backend can do', () => {
  const availability = authProviders.getAuthProviderAvailability as jest.Mock;
  const buildApple = buildCapabilities.buildCanSignInWithApple as jest.Mock;

  beforeEach(() => {
    availability.mockReset().mockResolvedValue({ apple: true, google: true, email: true });
    buildApple.mockReset().mockReturnValue(true);
  });

  it('Apple off in Supabase (production on 2026-11-04): no Apple button, Google stays', async () => {
    availability.mockResolvedValue({ apple: false, google: true, email: true });
    await render(<SignIn />);
    expect(await screen.findByLabelText('Continue with Google')).toBeTruthy();
    expect(screen.queryByLabelText('Continue with Apple')).toBeNull();
  });

  it('Google off in Supabase: no Google button, Apple stays', async () => {
    availability.mockResolvedValue({ apple: true, google: false, email: true });
    await render(<SignIn />);
    expect(await screen.findByLabelText('Continue with Apple')).toBeTruthy();
    expect(screen.queryByLabelText('Continue with Google')).toBeNull();
  });

  it('a build without the Apple entitlement (Personal Team): no Apple button even with the backend on', async () => {
    buildApple.mockReturnValue(false);
    await render(<SignIn />);
    expect(await screen.findByLabelText('Continue with Google')).toBeTruthy();
    expect(screen.queryByLabelText('Continue with Apple')).toBeNull();
  });

  it('no answer from the backend (fail-open): both buttons', async () => {
    availability.mockResolvedValue(null);
    await render(<SignIn />);
    expect(await screen.findByLabelText('Continue with Apple')).toBeTruthy();
    expect(screen.getByLabelText('Continue with Google')).toBeTruthy();
  });
});

describe('SignIn screen — a test build names its backend; a store build shows nothing', () => {
  const diagnostics = buildCapabilities.testBuildDiagnosticsLine as jest.Mock;

  afterEach(() => {
    diagnostics.mockReset().mockReturnValue(null);
  });

  it('store build: no diagnostics line', async () => {
    await render(<SignIn />);
    expect(screen.queryByLabelText('Test build diagnostics')).toBeNull();
    expect(screen.queryByText(/Test build/)).toBeNull();
  });

  it('Personal Team build: the line says which deployment and API host the binary talks to', async () => {
    diagnostics.mockReturnValue('Test build v1.4.2 · backend production (ajrurzioarfkagpuxfnb) · API rumazi.com');
    await render(<SignIn />);
    expect(await screen.findByLabelText('Test build diagnostics')).toBeTruthy();
    expect(screen.getByText('Test build v1.4.2 · backend production (ajrurzioarfkagpuxfnb) · API rumazi.com')).toBeTruthy();
  });
});

describe('SignIn screen — a Google browser session that closes without returning to the app', () => {
  const google = ssoAuth.signInWithGoogle as jest.Mock;
  const closedLine = buildCapabilities.testBuildBrowserSignInClosedLine as jest.Mock;
  const closed = { userId: null, error: null, cancelled: true, browserOutcome: 'cancel', redirectTo: 'travelbuddy://auth/callback' };
  const line =
    'Google sign-in closed without returning to the app (browser result: cancel). ' +
    "If the sheet showed the website instead of coming back here, the backend's redirect allow-list is missing travelbuddy://auth/callback.";

  afterEach(() => {
    google.mockReset().mockResolvedValue({ userId: null, error: null, cancelled: true });
    closedLine.mockReset().mockReturnValue(null);
  });

  it('store build: a cancel stays silent, no error and no notice', async () => {
    google.mockResolvedValue(closed);
    await render(<SignIn />);
    await fireEvent.press(await screen.findByLabelText('Continue with Google'));
    expect(await screen.findByLabelText('Continue with Google')).toBeTruthy();
    expect(screen.queryByText(/sign-in closed/)).toBeNull();
    expect(screen.queryByText(/failed/)).toBeNull();
    expect(closedLine).toHaveBeenCalledWith('Google', 'cancel', 'travelbuddy://auth/callback');
  });

  it('Personal Team build: the notice names the browser result and the return address, not an error', async () => {
    google.mockResolvedValue(closed);
    closedLine.mockReturnValue(line);
    const spoken = jest.mocked(AccessibilityInfo.announceForAccessibility);
    spoken.mockClear();
    await render(<SignIn />);
    await fireEvent.press(await screen.findByLabelText('Continue with Google'));
    expect(await screen.findByText(line)).toBeTruthy();
    expect(spoken).not.toHaveBeenCalled();
    expect(screen.queryByText(/failed/)).toBeNull();
  });

  it('a cancel without browser details (Apple-style result) still asks the build with the defaults', async () => {
    google.mockResolvedValue({ userId: null, error: null, cancelled: true });
    await render(<SignIn />);
    await fireEvent.press(await screen.findByLabelText('Continue with Google'));
    expect(await screen.findByLabelText('Continue with Google')).toBeTruthy();
    expect(closedLine).toHaveBeenCalledWith('Google', 'cancel', 'travelbuddy://auth/callback');
  });
});

describe('Expired password link', () => {
  const {router, useLocalSearchParams} = jest.requireMock('expo-router');
  const {requestPasswordReset} = jest.requireMock('../../../src/services/auth');
  const redirect = jest.requireActual('../../../src/lib/postAuthRedirect.ts');
  beforeEach(() => {
    router.replace.mockClear();
    useLocalSearchParams.mockReturnValue({ mode: 'forgot-password' });
    redirect.setPostAuthRedirect('/trips/test-invite');
  });
  afterEach(() => {
    mockSignInSession.isAuthed = false;
    useLocalSearchParams.mockReturnValue({});
    redirect.clearPostAuthRedirect();
  });

  it.each([false, true])('keeps reset open through acknowledgement with signed-in=%s', async signedIn => {
    mockSignInSession.isAuthed = signedIn;
    requestPasswordReset.mockClear();
    await render(<SignIn />);
    expect(screen.queryByLabelText('Password')).toBeNull();
    expect(router.replace).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByLabelText('Email'), 'test@example.invalid');
    await fireEvent.press(screen.getByRole('button', {name: 'Send reset email'}));
    expect(requestPasswordReset).toHaveBeenCalledWith('test@example.invalid');
    expect(screen.getByText(/check your inbox/i)).toBeTruthy();
    expect(router.replace).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByLabelText('Back to sign in'));
    if (signedIn) {
      expect(router.replace).toHaveBeenCalledTimes(1);
      expect(router.replace).toHaveBeenCalledWith('/trips/test-invite');
    } else {
      expect(screen.getByLabelText('Password')).toBeTruthy();
      expect(router.replace).not.toHaveBeenCalled();
    }
  });

  it('handles a warm reset link during session restoration and returns to ordinary routing on removal', async () => {
    useLocalSearchParams.mockReturnValue({});
    const ui = await render(<SignIn />);
    mockSignInSession.isAuthed = true;
    useLocalSearchParams.mockReturnValue({ mode: 'forgot-password' });
    await ui.rerender(<SignIn />);
    expect(screen.getByRole('button', {name: 'Send reset email'})).toBeTruthy();
    expect(router.replace).not.toHaveBeenCalled();
    useLocalSearchParams.mockReturnValue({});
    await ui.rerender(<SignIn />);
    expect(router.replace).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith('/trips/test-invite');
  });

  it('preserves ordinary authenticated entry, including unsupported mode parameters', async () => {
    mockSignInSession.isAuthed = true;
    useLocalSearchParams.mockReturnValue({ mode: 'unsupported' });
    await render(<SignIn />);
    expect(router.replace).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith('/trips/test-invite');
  });
});

describe('Sign-in destination ownership', () => {
  const {router, useLocalSearchParams} = jest.requireMock('expo-router');
  const {getMyProfile} = jest.requireMock('../../../src/services/profile');
  const redirect = jest.requireActual('../../../src/lib/postAuthRedirect.ts');
  const enter = async () => {
    await fireEvent.changeText(screen.getByLabelText('Email'), 'test@example.invalid');
    await fireEvent.changeText(screen.getByLabelText('Password'), 'synthetic-input');
  };
  beforeEach(() => {
    router.replace.mockClear();
    useLocalSearchParams.mockReturnValue({});
    redirect.setPostAuthRedirect('/trips/test-invite');
  });
  afterEach(() => {
    mockSignInSession.isAuthed = false;
    mockSignInSession.userId = 'u1';
    useLocalSearchParams.mockReturnValue({});
    router.replace.mockReset();
    redirect.clearPostAuthRedirect();
  });

  const holdProfile = async (username: string) => {
    let resolve!: () => void;
    getMyProfile.mockImplementationOnce(() => new Promise(done => {
      resolve = () => done({ ok: true, data: { displayName: 'Test', username } });
    }));
    const ui = await render(<SignIn />);
    await enter();
    let pending!: Promise<unknown>;
    await act(async () => { pending = fireEvent.press(screen.getByRole('button', { name: 'Sign In' })); });
    const finish = async () => { await act(async () => { resolve(); await pending; }); };
    return { ui, finish };
  };

  it.each([true, false])('uses exactly one destination when the session arrives before the profile, complete=%s', async complete => {
    const { ui, finish } = await holdProfile(complete ? 'ready' : '');
    mockSignInSession.isAuthed = true;
    await ui.rerender(<SignIn />);
    expect(router.replace).not.toHaveBeenCalled();
    await finish();
    expect(router.replace.mock.calls).toEqual([[complete ? '/trips/test-invite' : '/(auth)/onboarding']]);
  });

  it('waits for publication and keeps the invite even if the destination immediately clears the pending path', async () => {
    const ui = await render(<SignIn />);
    await enter();
    await fireEvent.press(screen.getByRole('button', { name: 'Sign In' }));
    expect(router.replace).not.toHaveBeenCalled();
    router.replace.mockImplementationOnce(() => redirect.clearPostAuthRedirect());
    mockSignInSession.isAuthed = true;
    await ui.rerender(<SignIn />);
    expect(router.replace.mock.calls).toEqual([['/trips/test-invite']]);
  });

  it.each(['Apple', 'Google'])('routes %s only after the account is published', async provider => {
    const signIn = provider === 'Apple' ? ssoAuth.signInWithApple : ssoAuth.signInWithGoogle;
    (signIn as jest.Mock).mockResolvedValueOnce({ userId: 'u1', email: 'test@example.invalid' });
    (authProviders.getAuthProviderAvailability as jest.Mock).mockResolvedValueOnce({ apple: true, google: true });
    (buildCapabilities.buildCanSignInWithApple as jest.Mock).mockReturnValueOnce(true);
    const ui = await render(<SignIn />);
    await fireEvent.press(screen.getByRole('checkbox', { name: 'Remember me' }));
    await fireEvent.press(await screen.findByLabelText(`Continue with ${provider}`));
    expect(signIn).toHaveBeenCalledWith(true);
    expect(router.replace).not.toHaveBeenCalled();
    mockSignInSession.isAuthed = true;
    await ui.rerender(<SignIn />);
    expect(router.replace.mock.calls).toEqual([['/trips/test-invite']]);
  });

  it('keeps a new account on onboarding and leaves its trip invite pending', async () => {
    const ui = await render(<SignIn />);
    await fireEvent.press(screen.getByLabelText('Create your Passport'));
    await enter();
    await fireEvent.press(screen.getByText('Create Account'));
    expect(router.replace).not.toHaveBeenCalled();
    mockSignInSession.isAuthed = true;
    await ui.rerender(<SignIn />);
    expect(router.replace.mock.calls).toEqual([['/(auth)/onboarding']]);
    expect(redirect.getPostAuthRedirect()).toBe('/trips/test-invite');
  });

  it('keeps onboarding as the only destination after the account gate remounts the screen', async () => {
    const { ui, finish } = await holdProfile('');
    await ui.unmount();
    mockSignInSession.isAuthed = true;
    await render(<SignIn />);
    expect(router.replace).not.toHaveBeenCalled();
    await finish();
    expect(router.replace.mock.calls).toEqual([['/(auth)/onboarding']]);
    expect(redirect.getPostAuthRedirect()).toBe('/trips/test-invite');
  });

  it('does not redirect from a signed-out profile response after a different viewer arrives', async () => {
    const { ui, finish } = await holdProfile('');
    redirect.clearPostAuthRedirect();
    mockSignInSession.isAuthed = true;
    mockSignInSession.userId = 'u2';
    await ui.rerender(<SignIn />);
    await finish();
    expect(router.replace.mock.calls).toEqual([['/(tabs)']]);
  });

  it('a warm password reset supersedes an unfinished profile lookup', async () => {
    const { ui, finish } = await holdProfile('ready');
    mockSignInSession.isAuthed = true;
    useLocalSearchParams.mockReturnValue({ mode: 'forgot-password' });
    await ui.rerender(<SignIn />);
    await finish();
    expect(router.replace).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Send reset email' })).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Back to sign in'));
    expect(router.replace.mock.calls).toEqual([['/trips/test-invite']]);
  });
});

describe('Accessible authentication feedback', () => {
  const api = jest.requireMock('../../../src/services/auth') as {
    signIn: jest.Mock; signUp: jest.Mock; requestPasswordReset: jest.Mock; getSignupStatus: jest.Mock;
  };
  const action = (name: string) => screen.getByRole('button', { name });
  const speech = () => jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockClear().mockImplementation(() => {});
  const enter = async () => {
    await fireEvent.changeText(screen.getByLabelText('Email'), 'test@example.invalid');
    await fireEvent.changeText(screen.getByLabelText('Password'), 'synthetic-input');
  };
  const os = Platform.OS;
  afterEach(() => {
    Platform.OS = os;
    jest.restoreAllMocks();
  });

  it('uses the checkbox for each login attempt and keeps it fixed while signing in', async () => {
    await render(<SignIn />);
    await enter();
    const checkbox = () => screen.getByRole('checkbox', { name: 'Remember me' });
    expect(checkbox().props.accessibilityState.checked).toBe(false);
    api.signIn.mockResolvedValueOnce({ error: 'Please retry.' });
    await fireEvent.press(action('Sign In'));
    expect(api.signIn).toHaveBeenLastCalledWith('test@example.invalid', 'synthetic-input', false);
    await fireEvent.press(checkbox());
    let finish!: () => void;
    api.signIn.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ error: 'Please retry.' });
    }));
    let pending!: Promise<unknown>;
    await act(async () => { pending = fireEvent.press(action('Sign In')); });
    expect(api.signIn).toHaveBeenLastCalledWith('test@example.invalid', 'synthetic-input', true);
    expect(checkbox().props.accessibilityState).toMatchObject({ checked: true, disabled: true });
    await act(async () => { finish(); await pending; });
    expect(checkbox().props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(await screen.findByLabelText('Continue with Google'));
    expect(ssoAuth.signInWithGoogle).toHaveBeenLastCalledWith(true);
    await fireEvent.press(checkbox());
    await fireEvent.press(await screen.findByLabelText('Continue with Google'));
    expect(ssoAuth.signInWithGoogle).toHaveBeenLastCalledWith(false);
  });

  it.each([
    'Cannot reach the server. Check your internet connection and try again.',
    'The server is temporarily unavailable. Please try again.',
  ])('announces %s and lets the traveler retry', async message => {
    const say = speech();
    await render(<SignIn />);
    await enter();
    api.signIn.mockResolvedValueOnce({ error: message });
    await fireEvent.press(action('Sign In'));
    expect(screen.getByRole('alert').props.children).toBe(message);
    expect(say).toHaveBeenCalledWith(message);
    api.signIn.mockResolvedValueOnce({ error: 'Invalid login credentials' });
    await fireEvent.press(action('Sign In'));
    expect(screen.getByRole('alert').props.children).toBe('Invalid login credentials');
  });

  it('asks for the email address, and says so when a username is typed', async () => {
    api.signIn.mockClear();
    await render(<SignIn />);
    expect(screen.getByPlaceholderText('Your email address')).toBeTruthy();
    await enter();
    await fireEvent.changeText(screen.getByLabelText('Email'), 'lab_traveler');
    await fireEvent.press(action('Sign In'));
    expect(screen.getByRole('alert').props.children).toBe('Enter your email address, not your username.');
    expect(api.signIn).not.toHaveBeenCalled();
  });

  it('announces each identical rejection and each repeated validation error only once on iOS', async () => {
    const say = speech();
    await render(<SignIn />);
    for (let i = 0; i < 2; i++) await fireEvent.press(action('Sign In'));
    expect(screen.getByRole('alert').props.children).toBe('Enter your email and password.');
    await enter();
    for (let i = 0; i < 2; i++) {
      api.signIn.mockResolvedValueOnce({ error: 'Invalid login credentials' });
      await fireEvent.press(action('Sign In'));
    }
    expect(say.mock.calls.map(([message]) => message)).toEqual([
      'Enter your email and password.', 'Enter your email and password.',
      'Invalid login credentials', 'Invalid login credentials',
    ]);
    expect(screen.getByRole('alert').props.children).toBe('Invalid login credentials');
  });

  it('uses an assertive Android alert for each new failure without a second speech call', async () => {
    Platform.OS = 'android';
    const say = speech();
    await render(<SignIn />);
    await fireEvent.press(action('Sign In'));
    const first = screen.getByRole('alert');
    expect(first.props.accessibilityLiveRegion).toBe('assertive');
    await fireEvent.press(action('Sign In'));
    expect(screen.getByRole('alert')).not.toBe(first);
    expect(say).not.toHaveBeenCalled();
  });

  it.each(['Sign In', 'Create Account', 'Send reset email'])('keeps %s named and busy until acknowledgement', async name => {
    const say = speech();
    const signup = name === 'Create Account';
    const reset = name === 'Send reset email';
    const submit = signup ? api.signUp : reset ? api.requestPasswordReset : api.signIn;
    api.getSignupStatus.mockResolvedValue({ signupsEnabled: true, inviteOnly: false });
    submit.mockClear();
    let finish!: () => void;
    submit.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ error: signup || reset ? null : 'Invalid login credentials', userId: null });
    }));
    await render(<SignIn />);
    if (signup) await fireEvent.press(action('Create your Passport'));
    if (reset) await fireEvent.press(action('Forgot password?'));
    if (reset) await fireEvent.changeText(screen.getByLabelText('Email'), 'test@example.invalid');
    else await enter();
    let pending!: Promise<unknown>;
    await act(async () => { pending = fireEvent.press(action(name)); });
    expect(action(name).props.accessibilityState).toMatchObject({ busy: true, disabled: true });
    await fireEvent.press(action(name));
    expect(submit).toHaveBeenCalledTimes(1);
    expect(say).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
    await act(async () => { finish(); await pending; });
    expect(say).toHaveBeenCalledTimes(1);
    expect(say).toHaveBeenCalledWith(screen.getByRole('alert').props.children);
    expect(say.mock.calls[0]?.[0]).toMatch(signup ? /confirm your account/ : reset ? /Check your inbox/ : /Invalid login/);
  });

  it('never reads out unexpected credential details from the provider', async () => {
    const say = speech();
    await render(<SignIn />);
    await enter();
    api.signIn.mockResolvedValueOnce({ error: 'Provider error test@example.invalid synthetic-input' });
    await fireEvent.press(action('Sign In'));
    expect(say).toHaveBeenCalledTimes(1);
    expect(say.mock.calls[0]?.[0]).not.toMatch(/synthetic|@/);
    expect(screen.getByRole('alert').props.children).not.toMatch(/synthetic|@/);
  });

  it('discards a late reset notice after returning to the sign-in form', async () => {
    let finish!: () => void;
    api.requestPasswordReset.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ error: null });
    }));
    const say = speech();
    await render(<SignIn />);
    await fireEvent.press(action('Forgot password?'));
    await fireEvent.changeText(screen.getByLabelText('Email'), 'test@example.invalid');
    let pending!: Promise<unknown>;
    await act(async () => { pending = fireEvent.press(action('Send reset email')); });
    await fireEvent.press(action('Back to sign in'));
    await act(async () => { finish(); await pending; });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(action('Sign In').props.accessibilityState.disabled).toBe(false);
    expect(say).not.toHaveBeenCalled();
  });
});

it('provides a full touch target for password visibility and both returns to sign-in', async () => {
  const auth = jest.requireMock('../../../src/services/auth') as { getSignupStatus: jest.Mock };
  auth.getSignupStatus.mockResolvedValue({ signupsEnabled: true, inviteOnly: false });
  await render(<SignIn />);
  const button = (name: string) => screen.getByRole('button', { name });
  const pressIcon = async (name: string) => {
    const control = button(name);
    expect(StyleSheet.flatten(control.props.style)).toMatchObject({ width: 48, height: 48 });
    await fireEvent.press(control);
  };
  expect(screen.getByLabelText('Password').props.secureTextEntry).toBe(true);
  await pressIcon('Show password');
  expect(screen.getByLabelText('Password').props.secureTextEntry).toBe(false);
  await pressIcon('Hide password');
  expect(screen.getByLabelText('Password').props.secureTextEntry).toBe(true);
  for (const name of ['Forgot password?', 'Create your Passport']) {
    await fireEvent.press(button(name));
    await pressIcon('Back to sign in');
    expect(button('Sign In')).toBeTruthy();
  }
});

// jest lays nothing out and has no keyboard, so the places are those of an iPhone 13 Pro, in points from the top of the
// page: the keyboard covers everything below 516, and the phone itself moves the page only as far as the field in use.
describe('The form while the keyboard is up', () => {
  const api = jest.requireMock('../../../src/services/auth') as {
    signIn: jest.Mock; signUp: jest.Mock; requestPasswordReset: jest.Mock; getSignupStatus: jest.Mock;
  };
  const KEYBOARD = 516, CLOCK = 47, CARD = 424, FORM = { x: 19, y: 19, width: 312, height: 207 }, PASSWORD_ENDS = 559;
  const scrollTo = jest.mocked(ScrollView.prototype.scrollTo);
  const focus = (TextInput as unknown as { prototype: { focus: jest.Mock } }).prototype.focus;
  const layout = (of: ReturnType<typeof screen.getByLabelText>, at: object) => fireEvent(of, 'layout', { nativeEvent: { layout: at } });
  const lay = async (form = FORM) => {
    const card = screen.getByLabelText('Sign in form');
    const inside = card.children.find((c): c is typeof card => typeof c !== 'string' && 'onLayout' in c.props);
    await layout(card, { x: 20, y: CARD, width: 350, height: form.height + 65 });
    if (inside) await layout(inside, form);
  };
  const keyboardUp = () => act(async () => {
    DeviceEventEmitter.emit('keyboardDidShow', { endCoordinates: { screenX: 0, screenY: KEYBOARD, width: 390, height: 328 } });
  });
  const press = (label: string) => fireEvent(screen.getByLabelText(label), 'submitEditing', { nativeEvent: { text: '' } });
  const movedBy = () => scrollTo.mock.lastCall?.[0] ? (scrollTo.mock.lastCall[0] as { y: number }).y : 0;

  beforeEach(() => {
    for (const mock of [scrollTo, focus, api.signIn, api.signUp, api.requestPasswordReset]) mock.mockClear();
    api.getSignupStatus.mockResolvedValue({ signupsEnabled: true, inviteOnly: false });
  });
  afterEach(() => act(async () => { DeviceEventEmitter.emit('keyboardDidHide', {}); }));

  it('shows both text fields and the button above the keyboard after a tap into the first field', async () => {
    await render(<SignIn />);
    await lay();
    await keyboardUp();
    expect(PASSWORD_ENDS - movedBy()).toBeLessThanOrEqual(KEYBOARD);
    expect(CARD + FORM.y + FORM.height - movedBy()).toBeLessThan(KEYBOARD);
    expect(CARD + FORM.y - movedBy()).toBeGreaterThan(CLOCK);
  });

  it('moves once more when Android has made the room, and when a message pushes the button down', async () => {
    const ui = await render(<SignIn />);
    await lay();
    await keyboardUp();
    scrollTo.mockClear();
    const list = ui.container.queryAll(n => n.type === 'RCTScrollView')[0]!;
    await layout(list, { x: 0, y: 0, width: 390, height: KEYBOARD });
    const before = movedBy();
    expect(before).toBeGreaterThan(0);
    await lay({ ...FORM, height: FORM.height + 56 });
    expect(movedBy()).toBe(before + 56);
  });

  it('leaves a form that is taller than the room to the phone, so that the field in use stays on the screen', async () => {
    await render(<SignIn />);
    await lay({ ...FORM, height: KEYBOARD });
    await keyboardUp();
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('leads from the address to the password with the keyboard open, and signs in with its own key', async () => {
    await render(<SignIn />);
    expect(screen.getByLabelText('Email').props).toMatchObject({ returnKeyType: 'next', submitBehavior: 'submit' });
    await fireEvent.changeText(screen.getByLabelText('Email'), 'test@example.invalid');
    await press('Email');
    expect(focus.mock.contexts.map(field => field.props.accessibilityLabel)).toEqual(['Password']);
    expect(api.signIn).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByLabelText('Password'), 'synthetic-input');
    expect(screen.getByLabelText('Password').props.returnKeyType).toBe('go');
    await press('Password');
    expect(api.signIn.mock.calls).toEqual([['test@example.invalid', 'synthetic-input', false]]);
  });

  it('goes through the three fields of a new account, but creates none while the button is off', async () => {
    api.getSignupStatus.mockResolvedValue({ signupsEnabled: true, inviteOnly: true });
    await render(<SignIn />);
    await fireEvent.press(screen.getByLabelText('Create your Passport'));
    await screen.findByTestId('signup-gate-message');
    for (const label of ['Name', 'Email']) await press(label);
    expect(focus.mock.contexts.map(field => field.props.accessibilityLabel)).toEqual(['Email', 'Password']);
    await fireEvent.changeText(screen.getByLabelText('Email'), 'test@example.invalid');
    await fireEvent.changeText(screen.getByLabelText('Password'), 'synthetic-input');
    await press('Password');
    expect(api.signUp).not.toHaveBeenCalled();
  });

  it('sends the reset email with the keyboard of the only field', async () => {
    await render(<SignIn />);
    await fireEvent.press(screen.getByText('Forgot password?'));
    await fireEvent.changeText(screen.getByLabelText('Email'), 'test@example.invalid');
    expect(screen.getByLabelText('Email').props).toMatchObject({ returnKeyType: 'send', submitBehavior: 'blurAndSubmit' });
    await press('Email');
    expect(api.requestPasswordReset.mock.calls).toEqual([['test@example.invalid']]);
  });
});

it.each([
  ['stands between a button and the form', { apple: false, google: true, email: true }, 1],
  ['is not there without such a button', { apple: false, google: false, email: true }, 0],
])('"OR" %s', async (_what, backend, count) => {
  (authProviders.getAuthProviderAvailability as jest.Mock).mockResolvedValueOnce(backend);
  await render(<SignIn />);
  expect(screen.queryAllByText('OR')).toHaveLength(count);
  expect(screen.queryAllByLabelText(/^Continue with/)).toHaveLength(count);
});

it('puts paper and a dark clock over the form once the photograph has gone up', async () => {
  const ui = await render(<SignIn />);
  await photoIsThere(ui);
  await moveTo(screen.getByLabelText('Email'), 300);
  expect(screen.queryByTestId('clock-ground')).toBeNull();
  await moveTo(screen.getByLabelText('Email'), 301);
  expect(screen.getByTestId('clock-ground')).toBeTruthy();
});

it.each(['sign-in', 'registration', 'recovery'])('opens public privacy information and returns to %s without submitting the form', async mode => {
  const { router } = jest.requireMock('expo-router');
  const api = jest.requireMock('../../../src/services/auth');
  type PrivacyStack = { '/(auth)/sign-in': undefined; '/settings/privacy-policy': undefined };
  const nav = createNavigationContainerRef<PrivacyStack>();
  const Stack = createNativeStackNavigator<PrivacyStack>();
  jest.clearAllMocks();
  router.push.mockImplementation((href: '/settings/privacy-policy') => nav.navigate(href));
  router.canGoBack.mockImplementation(() => nav.canGoBack());
  router.back.mockImplementation(() => nav.goBack());
  await render(
    <NavigationContainer ref={nav}>
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        <Stack.Screen name="/(auth)/sign-in" component={SignIn} />
        <Stack.Screen name="/settings/privacy-policy" component={PrivacyInformationScreen} />
      </Stack.Navigator>
    </NavigationContainer>,
  );
  if (mode === 'registration') await fireEvent.press(screen.getByLabelText('Create your Passport'));
  if (mode === 'recovery') await fireEvent.press(screen.getByText('Forgot password?'));
  const email = 'traveler@example.invalid';
  await fireEvent.changeText(screen.getByLabelText('Email'), email);
  expect(router.push).not.toHaveBeenCalled();
  await act(async () => { await fireEvent.press(screen.getByRole('link', { name: 'Privacy information' })); });
  expect(nav.getCurrentRoute()?.name).toBe('/settings/privacy-policy');
  expect(PORTAVA_ROUTES.find(route => route.path === 'settings/privacy-policy')?.requiresAuth).toBe(false);
  expect(await screen.findByTestId('privacy-information-content')).toBeTruthy();
  expect(screen.queryByText('Related settings')).toBeNull();
  await act(async () => { await fireEvent.press(screen.getByRole('button', { name: 'Back' })); });
  expect(nav.getCurrentRoute()?.name).toBe('/(auth)/sign-in');
  expect(screen.getByLabelText('Email').props.value).toBe(email);
  expect(router.replace).not.toHaveBeenCalled();
  expect(api.signIn).not.toHaveBeenCalled();
  expect(api.signUp).not.toHaveBeenCalled();
  expect(api.requestPasswordReset).not.toHaveBeenCalled();
});
