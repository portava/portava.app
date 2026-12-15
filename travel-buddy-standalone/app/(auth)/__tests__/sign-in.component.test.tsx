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
import { render, screen, fireEvent } from '@testing-library/react-native';

// ── Router ────────────────────────────────────────────────────────────────────
// NOTE: intentionally exhaustive — test only exercises push/replace navigation; spreading
// requireActual would pull in real Expo Router internals that crash the test renderer.
jest.mock('expo-router', () => ({
  router: { replace: jest.fn(), push: jest.fn() },
  useLocalSearchParams: jest.fn().mockReturnValue({}),
}));

// ── Safe area ─────────────────────────────────────────────────────────────────
// NOTE: intentionally exhaustive — only the insets hook is used by this screen;
// requireActual pulls in native modules unavailable in the Jest environment.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// ── Session context ───────────────────────────────────────────────────────────
// NOTE: intentionally exhaustive — the signed-out view requires only this fixed shape;
// spreading requireActual would import the real context's Supabase subscription.
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => ({ isAuthed: false, loading: false, configured: true }),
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
  signIn:                jest.fn().mockResolvedValue({ error: null }),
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

import SignIn from '../sign-in';
import * as authProviders from '../../../src/services/authProviders';
import * as buildCapabilities from '../../../src/lib/buildCapabilities';
import * as ssoAuth from '../../../src/services/ssoAuth';

describe('SignIn screen — redesign smoke test', () => {
  it('renders PortavaLogoMark', async () => {
    await render(<SignIn />);
    // PortavaLogoMark renders as an SVG without a text label — verify sign-in screen mounts without crashing
    expect(screen.getByText('PORTAV')).toBeTruthy();
  });

  it('renders PortavaWordmark ("PORTAV")', async () => {
    await render(<SignIn />);
    expect(screen.getByText('PORTAV')).toBeTruthy();
    // The "A" is rendered as an SVG path (gradient glyph), not a text node — no text assertion needed.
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

  it('renders the New to Portava passport card', async () => {
    await render(<SignIn />);
    expect(screen.getByLabelText('Portava passport')).toBeTruthy();
  });

  it('renders "Create your Passport" CTA', async () => {
    await render(<SignIn />);
    expect(screen.getByLabelText('Create your Passport')).toBeTruthy();
  });

  it('renders all five feature icons', async () => {
    await render(<SignIn />);
    expect(screen.getByLabelText(/MEET/)).toBeTruthy();
    expect(screen.getByLabelText(/DISCOVER/)).toBeTruthy();
    expect(screen.getByLabelText(/JOIN/)).toBeTruthy();
    expect(screen.getByLabelText(/EXPLORE/)).toBeTruthy();
    expect(screen.getByLabelText(/SHARE/)).toBeTruthy();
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
    await render(<SignIn />);
    await fireEvent.press(await screen.findByLabelText('Continue with Google'));
    expect(await screen.findByText(line)).toBeTruthy();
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
