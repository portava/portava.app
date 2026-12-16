/**
 * sign-in.tsx — Rumazi sign-in / sign-up / reset screen.
 *
 * Visual redesign only (Rumazi: off social media, into the real world). All
 * auth logic (signIn, signUp, requestPasswordReset, lookupUsernameByEmail,
 * Apple / Google SSO, post-auth routing, ?mode deep links) is unchanged from
 * the previous version; only the JSX and styles changed. Accessibility labels
 * and testIDs the tests and screen readers rely on are kept.
 *
 * The wordmark is a plain-text placeholder until the owner picks a Rumazi mark.
 */

import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  TextInput,
  Pressable,
  ActivityIndicator,
  StyleSheet,
  Platform,
  ScrollView,
  Alert,
  useColorScheme,
  useWindowDimensions,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { KeyboardSafeScrollView } from '../../src/components/ui/KeyboardSafeView';
import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Lock,
  Eye,
  EyeOff,
  Shield,
  ArrowLeft,
  User as UserIcon,
  Mail,
} from 'lucide-react-native';

import { signIn, signUp, requestPasswordReset, lookupUsernameByEmail, ensureProfile, reportEnsureProfileFailure, getSignupStatus } from '../../src/services/auth';
import { signInWithApple, signInWithGoogle } from '../../src/services/ssoAuth';
import { getMyProfile } from '../../src/services/profile';
import { useSession } from '../../src/context/SessionContext';
import { isSupabaseConfigured } from '../../src/lib/supabase';
import { getAuthProviderAvailability, type AuthProviderAvailability } from '../../src/services/authProviders';
import { visibleSignInProviders } from '../../src/lib/signInProviders';
import { buildCanSignInWithApple, testBuildBrowserSignInClosedLine, testBuildDiagnosticsLine } from '../../src/lib/buildCapabilities';
import { postAuthDestination } from '../../src/lib/postAuthRedirect.ts';
import { color as tokens } from '../../src/theme/tokens';

// ─── Palette ──────────────────────────────────────────────────────────────────
// Paper and ink from src/theme/tokens.ts, with one vermilion accent. Paper in
// light mode, ink in dark (follows the system colour scheme). Text clears
// 4.5:1 on its ground in both schemes.

type Palette = {
  ground: string;
  text: string;
  mute: string;
  field: string;
  fieldBorder: string;
  placeholder: string;
  icon: string;
  ctaBg: string;
  ctaText: string;
  accent: string;       // links + headline accent
  error: string;
  notice: string;
  statusBar: 'light' | 'dark';
};

const INK_RAISED = '#1C1B18';
const INK_LINE   = '#34322D';

function paletteFor(dark: boolean): Palette {
  if (dark) {
    return {
      ground: tokens.ink,
      text: tokens.onInk,
      mute: tokens.onInkMute,
      field: INK_RAISED,
      fieldBorder: INK_LINE,
      placeholder: 'rgba(250,249,246,0.55)',
      icon: 'rgba(250,249,246,0.62)',
      ctaBg: tokens.paper,
      ctaText: tokens.ink,
      accent: tokens.signal,
      error: '#FF8A80',
      notice: '#7FD1A8',
      statusBar: 'light',
    };
  }
  return {
    ground: tokens.paper,
    text: tokens.ink,
    mute: tokens.mute,
    field: tokens.paperRaised,
    fieldBorder: tokens.haze,
    placeholder: tokens.mute,
    icon: tokens.mute,
    ctaBg: tokens.ink,
    ctaText: tokens.onInk,
    accent: tokens.signalStrong,
    error: '#B3261E',
    notice: tokens.success,
    statusBar: 'dark',
  };
}

type Mode = 'signin' | 'signup' | 'forgot-password' | 'forgot-username';

// ─── Wordmark (placeholder) ───────────────────────────────────────────────────

/** Plain-text Rumazi wordmark — a placeholder until a mark is chosen. */
function RumaziWordmark({ color }: { color: string }) {
  return (
    <Text
      style={[s.wordmark, { color }]}
      accessibilityRole="header"
      accessibilityLabel="Rumazi"
      testID="rumazi-wordmark"
    >
      rumazi
    </Text>
  );
}

// ─── Copy ─────────────────────────────────────────────────────────────────────

function headlineFor(mode: Mode): { lead: string; accent?: string } {
  if (mode === 'signup') return { lead: 'Create your Passport' };
  if (mode === 'forgot-password') return { lead: 'Reset your password' };
  if (mode === 'forgot-username') return { lead: 'Find your username' };
  return { lead: 'Less scrolling.\nMore ', accent: 'out there.' };
}

function subFor(mode: Mode): string {
  if (mode === 'signup') return 'Find people to meet, not posts to like.';
  if (mode === 'forgot-password') return "Enter your email and we'll send you a link to set a new password.";
  if (mode === 'forgot-username') return "Enter the email you signed up with and we'll show you your username.";
  return 'Sign in to find people and plans near you.';
}

// ─── Main screen ──────────────────────────────────────────────────────────────

export default function SignIn() {
  const insets   = useSafeAreaInsets();
  const p        = paletteFor(useColorScheme() === 'dark');
  const { height: winH } = useWindowDimensions();
  // Small phones (iPhone SE class, ≤ 700 pt tall) get a tighter layout.
  const compact  = winH <= 700;
  const { isAuthed } = useSession();
  const { mode: modeParam } = useLocalSearchParams<{ mode?: string }>();

  // ── Existing auth state (UNCHANGED) ────────────────────────────────────────
  const [mode,         setMode]         = useState<Mode>('signin');
  const [name,         setName]         = useState('');
  const [email,        setEmail]        = useState('');
  const [password,     setPassword]     = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy,         setBusy]         = useState(false);
  const [oauthBusy,    setOauthBusy]    = useState<'apple' | 'google' | null>(null);
  const [error,        setError]        = useState<string | null>(null);
  const [notice,       setNotice]       = useState<string | null>(null);
  // Invite-only beta / closed sign-ups, read from GET /api/auth/signup-status
  // when the sign-up form opens, so the person is told BEFORE typing a password.
  const [signupGate,   setSignupGate]   = useState<'invite_only' | 'closed' | null>(null);

  // ── New visual state ────────────────────────────────────────────────────────
  // TODO: wire rememberMe to a persistent session preference when auth supports it
  const [rememberMe, setRememberMe] = useState(false);
  // Which social providers Supabase has switched on: null until answered, and
  // null hides nothing (src/services/authProviders.ts is fail-open).
  const [backendProviders, setBackendProviders] = useState<AuthProviderAvailability | null>(null);

  // ── Redirect once authenticated (suppressed during any in-flight SSO request
  //    so the handler can make onboarding/tabs routing decisions itself) ───────
  useEffect(() => {
    if (isAuthed && !busy && !oauthBusy) router.replace(postAuthDestination() as any);
  }, [isAuthed, busy, oauthBusy]);

  // Ask whether sign-up is open each time the sign-up form is shown.
  useEffect(() => {
    if (mode !== 'signup') { setSignupGate(null); return; }
    let alive = true;
    getSignupStatus().then((st) => {
      if (!alive) return;
      setSignupGate(!st.signupsEnabled ? 'closed' : st.inviteOnly ? 'invite_only' : null);
    });
    return () => { alive = false; };
  }, [mode]);

  // Ask Supabase which sign-in providers are enabled (once per process), so the
  // screen never offers a button the backend would refuse.
  useEffect(() => {
    let alive = true;
    getAuthProviderAvailability().then((p) => { if (alive) setBackendProviders(p); });
    return () => { alive = false; };
  }, []);

  // Honour ?mode=forgot-password deep links (e.g. from the expired reset screen)
  useEffect(() => {
    if (modeParam === 'forgot-password') switchMode('forgot-password');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modeParam]);

  // ── Existing auth functions (UNCHANGED logic) ───────────────────────────────

  function switchMode(next: Mode) {
    setMode(next);
    setError(null);
    setNotice(null);
  }

  async function submit() {
    setError(null); setNotice(null);
    if (!isSupabaseConfigured) { setError('Backend not configured. Add your Supabase keys to .env.'); return; }
    if (!email.trim() || !password) { setError('Enter your email and password.'); return; }
    if (mode === 'signup' && password.length < 6) { setError('Password must be at least 6 characters.'); return; }
    setBusy(true);
    try {
      const res = mode === 'signin'
        ? await signIn(email.trim(), password)
        : await signUp(email.trim(), password, { name: name.trim() || email.split('@')[0] });
      if (res.error) { setError(res.error); return; }
      if (mode === 'signup' && !res.userId) {
        setNotice('Check your email to confirm your account, then sign in.');
        switchMode('signin');
        return;
      }
      if (mode === 'signup' && res.userId) {
        router.replace('/(auth)/onboarding');
        return;
      }
      try {
        const profileRes = await getMyProfile();
        if (profileRes.ok && profileRes.data &&
            (!profileRes.data.displayName || !profileRes.data.username)) {
          router.replace('/(auth)/onboarding');
          return;
        }
      } catch {
        // Non-fatal — if the profile check fails, proceed to tabs normally.
      }
      router.replace(postAuthDestination() as any);
    } catch (e: any) {
      setError(e?.message ?? 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }

  async function sendPasswordReset() {
    setError(null); setNotice(null);
    if (!email.trim()) { setError('Enter your email address.'); return; }
    setBusy(true);
    try {
      const res = await requestPasswordReset(email.trim());
      if (res.error) { setError(res.error); return; }
      setNotice('Password reset email sent — check your inbox (and spam folder).');
    } catch {
      setError('Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function lookupUsername() {
    setError(null); setNotice(null);
    if (!email.trim()) { setError('Enter your email address.'); return; }
    setBusy(true);
    try {
      const res = await lookupUsernameByEmail(email.trim());
      if (res.error || !res.handle) { setError(res.error ?? 'No account found with that email address.'); return; }
      setNotice(`Your username is @${res.handle}`);
    } catch {
      setError('Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  // ── OAuth handlers ──────────────────────────────────────────────────────────

  /**
   * Post-SSO routing helper — shared by Apple and Google handlers.
   * Calls ensureProfile (non-fatal) then routes to onboarding or tabs.
   */
  async function _finishSSOSignIn(
    userId: string,
    email: string,
    displayName: string | undefined,
  ) {
    try {
      await ensureProfile(userId, email, { name: displayName });
    } catch (e) {
      // Non-fatal: profile row may already exist, or SessionContext will recover.
      // Still surface it — this is the one point in the SSO flow where a
      // profile-creation failure is directly attributable to a foreground
      // user action, so a silent failure here is the least visible of all.
      reportEnsureProfileFailure('sso', userId, e);
      Alert.alert(
        "We're finishing setup",
        "You're signed in, but we hit a snag setting up your profile. If some features seem unavailable, try signing out and back in.",
      );
    }
    try {
      const profileRes = await getMyProfile();
      if (
        profileRes.ok &&
        profileRes.data &&
        (!profileRes.data.displayName || !profileRes.data.username)
      ) {
        router.replace('/(auth)/onboarding');
        return;
      }
    } catch {
      // Non-fatal: if the check fails, proceed to tabs normally.
    }
    router.replace(postAuthDestination() as any);
  }

  async function handleAppleSignIn() {
    if (busy || oauthBusy) return;
    setError(null);
    setNotice(null);
    setOauthBusy('apple');
    try {
      const result = await signInWithApple();
      if (result.cancelled) return;   // user dismissed — silent
      if (!result.userId || result.error) {
        setError(result.error ?? 'Apple sign-in failed. Please try again.');
        return;
      }
      await _finishSSOSignIn(result.userId, result.email ?? '', result.displayName);
    } catch (e: any) {
      setError(e?.message ?? 'Apple sign-in failed. Please try again.');
    } finally {
      setOauthBusy(null);
    }
  }

  async function handleGoogleSignIn() {
    if (busy || oauthBusy) return;
    setError(null);
    setNotice(null);
    setOauthBusy('google');
    try {
      const result = await signInWithGoogle();
      if (result.cancelled) {
        // Store builds stay silent, as before: a cancel is the person's own choice.
        // A test build says how the browser session ended, because a redirect the
        // backend refuses (return address not on its allow-list) shows the website
        // in the sheet and ends exactly here, with nothing to report.
        const closed = testBuildBrowserSignInClosedLine('Google', result.browserOutcome ?? 'cancel', result.redirectTo ?? 'travelbuddy://auth/callback');
        if (closed) setNotice(closed);
        return;
      }
      if (!result.userId || result.error) {
        setError(result.error ?? 'Google sign-in failed. Please try again.');
        return;
      }
      await _finishSSOSignIn(result.userId, result.email ?? '', result.displayName);
    } catch (e: any) {
      setError(e?.message ?? 'Google sign-in failed. Please try again.');
    } finally {
      setOauthBusy(null);
    }
  }

  const isForgot    = mode === 'forgot-password' || mode === 'forgot-username';
  const isSignin    = mode === 'signin';
  // Platform, build and backend must all be able to: src/lib/signInProviders.ts
  const socialProviders = visibleSignInProviders({ platform: Platform.OS, buildCanSignInWithApple: buildCanSignInWithApple(), backend: backendProviders });
  // Test builds only (Personal Team): which backend this binary talks to, so a report from a phone can say.
  const buildDiagnostics = testBuildDiagnosticsLine();

  // ── Render ──────────────────────────────────────────────────────────────────

  const ctaDisabled = busy || !!oauthBusy || (mode === 'signup' && !!signupGate);
  const headline = headlineFor(mode);
  const showSub = !(isForgot && notice);

  const header = (
    <View style={s.headBlock}>
      {!isSignin && (
        <Pressable
          onPress={() => switchMode('signin')}
          style={s.backBtn}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="Back to sign in"
        >
          <ArrowLeft size={20} color={p.text} />
        </Pressable>
      )}
      <Text style={[s.headline, compact && s.headlineCompact, !isSignin && s.headlineSmall, { color: p.text }]} accessibilityRole="header">
        {headline.lead}
        {headline.accent ? <Text style={{ color: p.accent }}>{headline.accent}</Text> : null}
      </Text>
      {showSub && <Text style={[s.sub, { color: p.mute }]}>{subFor(mode)}</Text>}
    </View>
  );

  const form = (
    <View style={s.form} accessibilityLabel="Sign in form">

      {/* Invite-only beta / closed sign-ups — shown before the form is filled */}
      {mode === 'signup' && signupGate && (
        <Text style={[s.message, { color: p.text, borderColor: p.fieldBorder, backgroundColor: p.field }]} accessibilityRole="alert" testID="signup-gate-message">
          {signupGate === 'invite_only'
            ? 'Rumazi is in a private, invite-only beta. You need an invite to create an account. If you have been invited, go back and sign in with the email and password you were given.'
            : 'New sign-ups are temporarily closed. Please check back soon.'}
        </Text>
      )}

      {/* Name field (signup only) */}
      {mode === 'signup' && (
        <View style={[s.field, { backgroundColor: p.field, borderColor: p.fieldBorder }]}>
          <UserIcon size={17} color={p.icon} />
          <TextInput
            style={[s.input, { color: p.text }]}
            placeholder="Your name"
            placeholderTextColor={p.placeholder}
            value={name}
            onChangeText={setName}
            autoCapitalize="words"
            accessibilityLabel="Name"
          />
        </View>
      )}

      {/* Email field */}
      <View style={[s.field, { backgroundColor: p.field, borderColor: p.fieldBorder }]}>
        <Mail size={17} color={p.icon} />
        <TextInput
          style={[s.input, { color: p.text }]}
          placeholder={isForgot ? 'Your email address' : 'Email or username'}
          placeholderTextColor={p.placeholder}
          value={email}
          onChangeText={setEmail}
          autoCapitalize="none"
          keyboardType="email-address"
          autoComplete="email"
          accessibilityLabel="Email"
        />
      </View>

      {/* Password field (signin / signup only) */}
      {!isForgot && (
        <View style={[s.field, { backgroundColor: p.field, borderColor: p.fieldBorder }]}>
          <Lock size={17} color={p.icon} />
          <TextInput
            style={[s.input, { color: p.text }]}
            placeholder="Password"
            placeholderTextColor={p.placeholder}
            value={password}
            onChangeText={setPassword}
            secureTextEntry={!showPassword}
            autoCapitalize="none"
            accessibilityLabel="Password"
          />
          <Pressable
            onPress={() => setShowPassword(v => !v)}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel={showPassword ? 'Hide password' : 'Show password'}
          >
            {showPassword
              ? <EyeOff size={17} color={p.icon} />
              : <Eye    size={17} color={p.icon} />}
          </Pressable>
        </View>
      )}

      {/* Remember me + Forgot password row (signin only) */}
      {isSignin && (
        <View style={s.rememberRow}>
          <Pressable
            style={s.rememberLeft}
            onPress={() => setRememberMe(v => !v)}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: rememberMe }}
            hitSlop={6}
          >
            <View style={[s.checkbox, { borderColor: p.icon }, rememberMe && { backgroundColor: p.text, borderColor: p.text }]}>
              {rememberMe && <Ionicons name="checkmark" size={12} color={p.ground} />}
            </View>
            <Text style={[s.smallText, { color: p.mute }]}>Remember me</Text>
          </Pressable>
          <Pressable onPress={() => switchMode('forgot-password')} hitSlop={8}>
            <Text style={[s.link, { color: p.accent }]}>Forgot password?</Text>
          </Pressable>
        </View>
      )}

      {/* Error / notice */}
      {error  && <Text style={[s.status, { color: p.error }]}>{error}</Text>}
      {error && mode === 'signin' ? (
        <Pressable accessibilityRole="link" onPress={() => router.push('/(auth)/account-access')}>
          <Text style={[s.link, { color: p.accent }]}>Account access & appeals</Text>
        </Pressable>
      ) : null}
      {notice && <Text style={[s.status, { color: p.notice }]}>{notice}</Text>}

      {/* Primary CTA */}
      {isSignin ? (
        <Pressable
          onPress={submit}
          disabled={busy || !!oauthBusy}
          style={({ pressed }) => [s.cta, { backgroundColor: p.ctaBg }, pressed && s.pressed]}
          accessibilityRole="button"
          accessibilityLabel="Sign In"
        >
          {busy
            ? <ActivityIndicator color={p.ctaText} />
            : <Text style={[s.ctaText, { color: p.ctaText }]}>Sign in</Text>}
        </Pressable>
      ) : (
        <Pressable
          style={({ pressed }) => [s.cta, { backgroundColor: p.ctaBg }, ctaDisabled && { opacity: 0.5 }, pressed && s.pressed]}
          onPress={
            mode === 'forgot-password' ? sendPasswordReset
            : mode === 'forgot-username' ? lookupUsername
            : submit
          }
          disabled={ctaDisabled}
          accessibilityRole="button"
          accessibilityState={{ disabled: ctaDisabled }}
        >
          {busy
            ? <ActivityIndicator color={p.ctaText} />
            : <Text style={[s.ctaText, { color: p.ctaText }]}>
                {mode === 'signup'          ? 'Create Account'
                 : mode === 'forgot-password' ? 'Send reset email'
                 : 'Find my username'}
              </Text>}
        </Pressable>
      )}

      {/* Social sign-in — signin only, and only providers the platform, build
          and backend all allow (src/lib/signInProviders.ts). */}
      {isSignin && (socialProviders.apple || socialProviders.google) && (
        <>
          <View style={s.orRow}>
            <View style={[s.orLine, { backgroundColor: p.fieldBorder }]} />
            <Text style={[s.orText, { color: p.mute }]}>or</Text>
            <View style={[s.orLine, { backgroundColor: p.fieldBorder }]} />
          </View>

          {socialProviders.apple && (
            <Pressable
              style={({ pressed }) => [s.social, { borderColor: p.fieldBorder, backgroundColor: p.field }, (busy || !!oauthBusy) && s.socialDisabled, pressed && s.pressed]}
              onPress={handleAppleSignIn}
              disabled={busy || !!oauthBusy}
              accessibilityRole="button"
              accessibilityLabel="Continue with Apple"
              accessibilityState={{ busy: oauthBusy === 'apple' }}
            >
              {oauthBusy === 'apple'
                ? <ActivityIndicator size="small" color={p.text} style={{ width: 20 }} />
                : <Ionicons name="logo-apple" size={19} color={p.text} />}
              <Text style={[s.socialText, { color: p.text }]}>Continue with Apple</Text>
            </Pressable>
          )}

          {socialProviders.google && (
            <Pressable
              style={({ pressed }) => [s.social, { borderColor: p.fieldBorder, backgroundColor: p.field }, (busy || !!oauthBusy) && s.socialDisabled, pressed && s.pressed]}
              onPress={handleGoogleSignIn}
              disabled={busy || !!oauthBusy}
              accessibilityRole="button"
              accessibilityLabel="Continue with Google"
              accessibilityState={{ busy: oauthBusy === 'google' }}
            >
              {oauthBusy === 'google'
                ? <ActivityIndicator size="small" color={p.text} style={{ width: 20, height: 20 }} />
                : <Ionicons name="logo-google" size={17} color={p.text} />}
              <Text style={[s.socialText, { color: p.text }]}>Continue with Google</Text>
            </Pressable>
          )}
        </>
      )}

      {/* Privacy note (signin only) */}
      {isSignin && (
        <View style={s.privacyRow}>
          <Shield size={12} color={p.mute} />
          <Text style={[s.tinyText, { color: p.mute }]}>
            Your data is private and secure
          </Text>
        </View>
      )}
      {buildDiagnostics && (
        <Text style={[s.tinyText, s.center, { color: p.mute }]} accessibilityLabel="Test build diagnostics">{buildDiagnostics}</Text>
      )}
    </View>
  );

  const footer = (
    <View style={s.footer}>
      {isSignin && (
        <View style={s.newRow}>
          <Text style={[s.smallText, { color: p.mute }]}>New here?</Text>
          <Pressable
            onPress={() => switchMode('signup')}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Create your Passport"
          >
            <Text style={[s.newLink, { color: p.text }]}>Create your Passport</Text>
          </Pressable>
        </View>
      )}
      <Text style={[s.legal, { color: p.mute }]}>
        By continuing you agree to show up kindly and respect the people you meet.
      </Text>
    </View>
  );

  const scrollPad = { paddingTop: insets.top + (compact ? 16 : 28), paddingBottom: insets.bottom + 20 };

  // Paper page: wordmark, headline, form, footer pinned to the bottom.
  return (
    <View style={[s.root, { backgroundColor: p.ground }]}>
      <StatusBar style={p.statusBar} />
      <KeyboardSafeScrollView style={{ flex: 1 }}>
        <ScrollView
          contentContainerStyle={[s.scroll, scrollPad]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          bounces={false}
        >
          <RumaziWordmark color={p.text} />
          <View style={[s.paperBody, { paddingTop: compact ? 16 : 44 }]}>
            {header}
            {form}
          </View>
          {footer}
        </ScrollView>
      </KeyboardSafeScrollView>
    </View>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  root: { flex: 1 },
  center: { textAlign: 'center' },

  scroll: {
    flexGrow: 1,
    paddingHorizontal: 24,
    gap: 20,
    width: '100%',
    maxWidth: 480,
    alignSelf: 'center',
  },

  wordmark: {
    fontSize: 22,
    fontWeight: '800',
    letterSpacing: -0.6,
  },

  // ── Headline block
  headBlock: { gap: 8 },
  backBtn: { alignSelf: 'flex-start', paddingVertical: 4, marginBottom: 4 },
  headline: {
    fontSize: 38,
    lineHeight: 41,
    fontWeight: '800',
    letterSpacing: -1.2,
  },
  headlineCompact: { fontSize: 32, lineHeight: 35, letterSpacing: -1 },
  headlineSmall: { fontSize: 28, lineHeight: 32, letterSpacing: -0.8 },
  sub: { fontSize: 15, lineHeight: 21 },

  paperBody: { flexGrow: 1, gap: 24 },

  // ── Form
  form: { gap: 12 },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 14,
    minHeight: 52,
  },
  input: {
    flex: 1,
    fontSize: 16,
    paddingVertical: 14,
  },
  rememberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 2,
  },
  rememberLeft: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  checkbox: {
    width: 18,
    height: 18,
    borderRadius: 5,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  smallText: { fontSize: 14 },
  tinyText: { fontSize: 12, lineHeight: 16 },
  link: { fontSize: 14, fontWeight: '600' },
  status: { fontSize: 14, lineHeight: 19, fontWeight: '600' },
  message: {
    fontSize: 14,
    lineHeight: 20,
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
  },

  cta: {
    minHeight: 54,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  ctaText: { fontSize: 16, fontWeight: '700', letterSpacing: 0.1 },
  pressed: { opacity: 0.85 },

  orRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginVertical: 2 },
  orLine: { flex: 1, height: StyleSheet.hairlineWidth * 2 },
  orText: { fontSize: 13 },

  social: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    minHeight: 50,
    borderRadius: 14,
    borderWidth: 1,
  },
  socialDisabled: { opacity: 0.5 },
  socialText: { fontSize: 15, fontWeight: '600' },

  privacyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginTop: 2,
  },

  // ── Footer
  footer: { gap: 14, alignItems: 'center', paddingTop: 4 },
  newRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'center' },
  newLink: { fontSize: 15, fontWeight: '700', textDecorationLine: 'underline' },
  legal: { fontSize: 12, lineHeight: 17, textAlign: 'center', paddingHorizontal: 8 },
});
