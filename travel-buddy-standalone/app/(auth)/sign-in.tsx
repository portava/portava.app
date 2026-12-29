/**
 * Rumazi account entry and recovery.
 *
 * Authentication and recovery remain owned by the existing auth services.
 * This form supplies accessible feedback for the current submission.
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View,
  Text,
  TextInput,
  Pressable,
  ActivityIndicator,
  StyleSheet,
  Platform,
  Alert,
  useWindowDimensions,
} from 'react-native';
import { useAuthAnnouncement } from '../../src/hooks/useAuthAnnouncement.ts';
import { useFormInSight } from '../../src/hooks/useFormInSight.ts';
import { KeyboardSafeView } from '../../src/components/ui/KeyboardSafeView';
import { Image } from 'expo-image';
import { useReducedMotionSetting } from '../../src/features/wall/hooks/useReducedMotionSetting.ts';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, { Path, Rect } from 'react-native-svg';
import { brand } from '../../src/theme/brand.ts';
import { avatar } from '../../src/theme/tokens.ts';
import { TiltWord } from '../../src/components/ui/TiltWord.tsx';
import { RumaziMark } from '../../src/components/ui/RumaziMark.tsx';
import { useOnScreen } from '../../src/hooks/useIsOnScreen.ts';
import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Lock,
  Eye,
  EyeOff,
  ArrowRight,
  ArrowLeft,
  ChevronRight,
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
import { FrontStatusBar } from '../../src/components/ui/FrontStatusBar.tsx';
import { beginSignInRoute, routeSignedInViewer } from '../../src/lib/postAuthRedirect.ts';
import {
  LOGIN_BACKGROUNDS,
  BG_DISPLAY_DURATION_MS,
  BG_FADE_DURATION_MS,
} from '../../constants/loginBackgrounds';

type Mode = 'signin' | 'signup' | 'forgot-password' | 'forgot-username';

// Provider and transport failures can contain request details. Announce only
// recognized messages or local guidance, never the raw exception.
function accountError(reason: unknown, fallback: string): string {
  switch (reason) {
    case 'Invalid login credentials':
    case 'Email not confirmed':
    case 'User already registered':
    case 'New sign-ups are temporarily closed. Please check back soon.':
    case 'Rumazi is invite-only right now. You need an invite to create an account.':
    case 'The server is temporarily unavailable. Please try again.':
    case 'Cannot reach the server. Check your internet connection and try again.':
    case 'Could not find an account with that email.':
    case 'Apple sign-in is not available on this device.':
      return reason;
    case 'Signups not allowed for this instance':
      return 'New sign-ups are temporarily closed. Please check back soon.';
    case 'Email rate limit exceeded':
    case 'Request rate limit reached':
      return 'Too many attempts. Wait a few minutes and try again.';
    default:
      return fallback;
  }
}

function PassportCard() {
  return (
    <Svg width={39} height={50} viewBox="0 0 39 50" accessibilityLabel="Rumazi passport" style={s.passport}>
      <Rect x="2" y="2" width="35" height="46" rx="5" fill={brand.dark} />
      <Rect x="6" y="5" width="28" height="40" rx="3" fill="none" stroke={brand.strong} />
      <Path d="M14 12h12M16 39h8M12 25h16M20 17a8 8 0 1 1 0 16a8 8 0 1 1 0-16m0 0c-5 4-5 12 0 16 5-4 5-12 0-16z"
        stroke={brand.accent} strokeWidth={1.2} strokeLinecap="round" fill="none" />
    </Svg>
  );
}

// ─── Main screen ──────────────────────────────────────────────────────────────

export default function SignIn() {
  const insets   = useSafeAreaInsets(), inSight = useFormInSight(insets.top);
  const { width, height, fontScale } = useWindowDimensions();
  const wide = width >= 900;
  const headingSize = wide ? Math.min(78, width * 0.049) : Math.min(62, width * 0.116);
  const { isAuthed, userId } = useSession();
  const { mode: modeParam } = useLocalSearchParams<{ mode?: string }>();

  const resetLink = modeParam === 'forgot-password';
  const previousResetLink = useRef(resetLink);
  const [mode,         setMode]         = useState<Mode>(resetLink ? 'forgot-password' : 'signin');
  const [name,         setName]         = useState('');
  const [email,        setEmail]        = useState('');
  const [password,     setPassword]     = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy,         setBusy]         = useState(false);
  const [oauthBusy,    setOauthBusy]    = useState<'apple' | 'google' | null>(null);
  const [error,        setError]        = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; announce: boolean } | null>(null);
  const formRevision = useRef(0), emailField = useRef<TextInput>(null), passwordField = useRef<TextInput>(null);
  // Private lookup results and test build diagnostics remain available on
  // demand. Only public form feedback should interrupt the screen reader.
  const { attempt, beginAttempt } = useAuthAnnouncement(error ?? (notice?.announce ? notice.text : null));
  // Invite-only beta / closed sign-ups, read from GET /api/auth/signup-status
  // when the sign-up form opens, so the person is told BEFORE typing a password.
  const [signupGate,   setSignupGate]   = useState<'checking' | 'invite_only' | 'closed' | null>(null);

  const [rememberMe, setRememberMe] = useState(false);
  // Which social providers Supabase has switched on: null until answered, and
  // null hides nothing (src/services/authProviders.ts is fail-open).
  const [backendProviders, setBackendProviders] = useState<AuthProviderAvailability | null>(null);

  const [activeField, setActiveField] = useState<'name' | 'email' | 'password' | null>(null);
  const [destination, setDestination] = useState(0);
  const reduceMotion = useReducedMotionSetting();
  const visible = useOnScreen();

  const switchMode = useCallback((next: Mode) => {
    formRevision.current++;
    setMode(next);
    setSignupGate(next === 'signup' ? 'checking' : null);
    setShowPassword(false);
    setPassword('');
    setActiveField(null);
    setRememberMe(false);
    setError(null);
    setNotice(null);
  }, []);

  // An expired link can arrive while an ordinary session is being restored.
  // Apply each route change once, so Back can still leave the email request.
  useEffect(() => {
    if (previousResetLink.current !== resetLink) {
      previousResetLink.current = resetLink;
      switchMode(resetLink ? 'forgot-password' : 'signin');
      if (resetLink) return;
    }
    if (mode !== 'forgot-password' && isAuthed && userId && !busy && !oauthBusy) {
      return routeSignedInViewer(userId, path => router.replace(path as any));
    }
  }, [resetLink, mode, isAuthed, userId, busy, oauthBusy, switchMode]);

  // Ask whether sign-up is open each time the sign-up form is shown.
  useEffect(() => {
    if (mode !== 'signup') return;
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

  // Keep the current travel photo in place while a field is in use. Expo
  // fades to the next photo once it loads and can show a bundled image offline.
  useEffect(() => {
    if (!visible || reduceMotion || activeField) return;
    const timer = setInterval(() => {
      setDestination(current => (current + 1) % LOGIN_BACKGROUNDS.length);
    }, BG_DISPLAY_DURATION_MS + BG_FADE_DURATION_MS);
    return () => clearInterval(timer);
  }, [activeField, reduceMotion, visible]);

  async function needsOnboarding(): Promise<boolean> {
    try {
      const profile = await getMyProfile();
      return !!(profile.ok && profile.data && (!profile.data.displayName || !profile.data.username));
    } catch {
      return false; // Preserve the existing fallback when the profile is unavailable.
    }
  }

  async function submit() {
    if (busy || oauthBusy) return;
    const form = formRevision.current;
    beginAttempt();
    setError(null); setNotice(null);
    if (!isSupabaseConfigured) { setError('Sign-in is unavailable in this build.'); return; }
    if (!email.trim() || !password) { setError('Enter your email and password.'); return; }
    // A login belongs to an email address. With a username the server only says that the details are wrong.
    if (!email.includes('@')) { setError('Enter your email address, not your username.'); return; }
    if (mode === 'signup' && password.length < 6) { setError('Password must be at least 6 characters.'); return; }
    setBusy(true);
    const finish = beginSignInRoute();
    let route = null;
    try {
      const res = mode === 'signin'
        ? await signIn(email.trim(), password, rememberMe)
        : await signUp(email.trim(), password, { name: name.trim() || email.split('@')[0] });
      if (res.error) {
        if (form === formRevision.current) setError(accountError(res.error,
          mode === 'signup' ? 'Could not create your account. Check your details and try again.' : 'Could not sign in. Check your details and try again.'));
        return;
      }
      if (mode === 'signup' && !res.userId) {
        switchMode('signin');
        setNotice({ text: 'Check your email to confirm your account, then sign in.', announce: true });
        return;
      }
      if (res.userId) {
        route = { userId: res.userId, onboarding: mode === 'signup' || await needsOnboarding() };
      }
    } catch {
      if (form === formRevision.current) setError('Could not finish signing in. Please try again.');
    } finally {
      finish(route);
      setBusy(false);
    }
  }

  async function sendPasswordReset() {
    const form = formRevision.current;
    beginAttempt();
    setError(null); setNotice(null);
    if (!email.trim()) { setError('Enter your email address.'); return; }
    if (!email.includes('@')) { setError('Enter your email address, not your username.'); return; }
    setBusy(true);
    try {
      const res = await requestPasswordReset(email.trim());
      if (form !== formRevision.current) return;
      if (res.error) { setError(accountError(res.error, 'Could not send the reset email. Please try again.')); return; }
      setNotice({ text: 'Password reset email sent — check your inbox (and spam folder).', announce: true });
    } catch {
      if (form === formRevision.current) setError('Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function lookupUsername() {
    const form = formRevision.current;
    beginAttempt();
    setError(null); setNotice(null);
    if (!email.trim()) { setError('Enter your email address.'); return; }
    setBusy(true);
    try {
      const res = await lookupUsernameByEmail(email.trim());
      if (form !== formRevision.current) return;
      if (res.error || !res.handle) { setError(accountError(res.error, 'Could not find an account with that email.')); return; }
      setNotice({ text: `Your username is @${res.handle}`, announce: false });
    } catch {
      if (form === formRevision.current) setError('Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  // ── OAuth handlers ──────────────────────────────────────────────────────────

  async function finishSocialProfile(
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
    return { userId, onboarding: await needsOnboarding() };
  }

  async function handleAppleSignIn() {
    const form = formRevision.current;
    if (busy || oauthBusy) return;
    beginAttempt();
    setError(null);
    setNotice(null);
    setOauthBusy('apple');
    const finish = beginSignInRoute();
    let route = null;
    try {
      const result = await signInWithApple(rememberMe);
      if (result.cancelled) return;   // user dismissed — silent
      if (!result.userId || result.error) {
        if (form === formRevision.current) setError(accountError(result.error, 'Apple sign-in failed. Please try again.'));
        return;
      }
      route = await finishSocialProfile(result.userId, result.email ?? '', result.displayName);
    } catch {
      if (form === formRevision.current) setError('Apple sign-in failed. Please try again.');
    } finally {
      finish(route);
      setOauthBusy(null);
    }
  }

  async function handleGoogleSignIn() {
    const form = formRevision.current;
    if (busy || oauthBusy) return;
    beginAttempt();
    setError(null);
    setNotice(null);
    setOauthBusy('google');
    const finish = beginSignInRoute();
    let route = null;
    try {
      const result = await signInWithGoogle(rememberMe);
      if (result.cancelled) {
        // Store builds stay silent, as before: a cancel is the person's own choice.
        // A test build says how the browser session ended, because a redirect the
        // backend refuses (return address not on its allow-list) shows the website
        // in the sheet and ends exactly here, with nothing to report.
        const closed = testBuildBrowserSignInClosedLine('Google', result.browserOutcome ?? 'cancel', result.redirectTo ?? 'travelbuddy://auth/callback');
        if (closed && form === formRevision.current) setNotice({ text: closed, announce: false });
        return;
      }
      if (!result.userId || result.error) {
        if (form === formRevision.current) setError(accountError(result.error, 'Google sign-in failed. Please try again.'));
        return;
      }
      route = await finishSocialProfile(result.userId, result.email ?? '', result.displayName);
    } catch {
      if (form === formRevision.current) setError('Google sign-in failed. Please try again.');
    } finally {
      finish(route);
      setOauthBusy(null);
    }
  }

  const isForgot    = mode === 'forgot-password' || mode === 'forgot-username';
  const isSignin    = mode === 'signin';
  const submitLabel = mode === 'signup' ? 'Create Account' : mode === 'forgot-password' ? 'Send reset email' : 'Find my username';
  const checkingSignup = mode === 'signup' && signupGate === 'checking';
  const disabled = busy || !!oauthBusy || (mode === 'signup' && !!signupGate);
  const send = () => {
    if (disabled) return;
    return mode === 'forgot-password' ? sendPasswordReset() : mode === 'forgot-username' ? lookupUsername() : submit();
  };
  // Platform, build and backend must all be able to: src/lib/signInProviders.ts
  const socialProviders = visibleSignInProviders({ platform: Platform.OS, buildCanSignInWithApple: buildCanSignInWithApple(), backend: backendProviders });
  // Test builds only (Personal Team): which backend this binary talks to, so a report from a phone can say.
  const buildDiagnostics = testBuildDiagnosticsLine();

  const bothProviders = socialProviders.apple && socialProviders.google;
  const title = isSignin ? ['Welcome', 'back.'] : mode === 'signup' ? ['Your', 'Passport.']
    : mode === 'forgot-password' ? ['Reset', 'password.'] : ['Find your', 'username.'];
  const headingStyle = {
    fontSize: headingSize,
    lineHeight: Math.ceil(headingSize * 1.14),
    letterSpacing: -headingSize * 0.05,
    fontWeight: '700' as const,
  };

  return (
    <View style={s.root}>
      <FrontStatusBar style="light" />
      <KeyboardSafeView
        scrollViewRef={inSight.list}
        contentContainerStyle={[s.scroll, wide && s.wide]}
        scrollViewProps={{ onLayout: inSight.show, bounces: false }}
      >
        <View style={[
          s.hero, wide && s.heroWide,
          { minHeight: wide ? height : Math.max(248, Math.min(height * 0.42, 460)), paddingTop: insets.top + (wide ? 42 : 18) },
        ]}>
          <Image
            source={LOGIN_BACKGROUNDS[destination]} placeholder={require('../../assets/fallbacks/beach.webp')}
            style={StyleSheet.absoluteFill} contentFit="cover" placeholderContentFit="cover"
            accessible={false} transition={reduceMotion ? 0 : BG_FADE_DURATION_MS}
          />
          <LinearGradient
            colors={['rgba(18,15,12,0.66)', 'rgba(18,15,12,0.52)', 'rgba(18,15,12,0.04)', 'rgba(18,15,12,0.12)', 'rgba(18,15,12,0.84)', 'rgba(18,15,12,0.96)']}
            locations={wide ? [0, 0.11, 0.33, 0.67, 0.85, 1] : [0, 0.28, 0.44, 0.53, 0.73, 1]}
            style={StyleSheet.absoluteFill}
            pointerEvents="none"
          />
          <View style={s.masthead}>
            {!isSignin && (
              <Pressable accessibilityRole="button" accessibilityLabel="Back to sign in"
                onPress={() => switchMode('signin')} style={s.backBtn}>
                <ArrowLeft size={21} color="#fff" />
              </Pressable>
            )}
            <RumaziMark size={34} inverse />
            <Text style={s.wordmark} accessibilityLabel="Rumazi">Rumazi</Text>
          </View>
          <View accessible accessibilityRole="header" accessibilityLabel={title.join(' ')} style={s.headline}>
            <Text style={[headingStyle, s.heading]}>{title[0]}</Text>
            <TiltWord key={mode} style={headingStyle}>{title[1]}</TiltWord>
          </View>
        </View>

        <View style={[
          s.card, wide && s.cardWide, { paddingBottom: insets.bottom + 20 },
        ]} accessibilityLabel="Sign in form" onLayout={inSight.onBox}>
          {/* Invite-only beta / closed sign-ups — shown before the form is filled */}
          {mode === 'signup' && signupGate && !checkingSignup && (
            <Text style={s.noticeText} accessibilityRole="alert" testID="signup-gate-message">
              {signupGate === 'invite_only'
                ? 'Rumazi is in a private, invite-only beta. You need an invite to create an account. If you have been invited, go back and sign in with the email and password you were given.'
                : 'New sign-ups are temporarily closed. Please check back soon.'}
            </Text>
          )}

          <View style={s.form} onLayout={inSight.onForm}>
            {/* Name field (signup only) */}
            {mode === 'signup' && (
              <View style={[s.field, activeField === 'name' && s.focused]}>
                <UserIcon size={19} color={brand.secondary} />
                <TextInput
                  style={s.input}
                  placeholder="Your name"
                  placeholderTextColor={brand.secondary}
                  selectionColor={brand.strong}
                  value={name}
                  onChangeText={setName}
                  onFocus={() => setActiveField('name')} onBlur={() => setActiveField(null)}
                  autoCapitalize="words" returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => emailField.current?.focus()}
                  accessibilityLabel="Name"
                />
              </View>
            )}

            {/* Email field */}
            <View style={[s.field, activeField === 'email' && s.focused]}>
              <Mail size={19} color={brand.secondary} />
              <TextInput ref={emailField}
                style={s.input}
                placeholder="Your email address"
                placeholderTextColor={brand.secondary}
                selectionColor={brand.strong}
                value={email}
                onChangeText={setEmail}
                onFocus={() => setActiveField('email')} onBlur={() => setActiveField(null)}
                autoCapitalize="none" returnKeyType={isForgot ? 'send' : 'next'} submitBehavior={isForgot ? 'blurAndSubmit' : 'submit'}
                keyboardType="email-address" onSubmitEditing={isForgot ? send : () => passwordField.current?.focus()}
                autoComplete="email"
                accessibilityLabel="Email"
              />
            </View>

            {/* Password field (signin / signup only) */}
            {!isForgot && (
              <View style={[s.field, activeField === 'password' && s.focused]}>
                <Lock size={19} color={brand.secondary} />
                <TextInput ref={passwordField}
                  style={s.input}
                  placeholder="Password"
                  placeholderTextColor={brand.secondary}
                  selectionColor={brand.strong}
                  value={password}
                  onChangeText={setPassword}
                  onFocus={() => setActiveField('password')} onBlur={() => setActiveField(null)}
                  secureTextEntry={!showPassword} returnKeyType="go" onSubmitEditing={send}
                  autoCapitalize="none"
                  accessibilityLabel="Password"
                />
                <Pressable
                  onPress={() => setShowPassword(v => !v)}
                  style={s.visibilityBtn}
                  accessibilityRole="button"
                  accessibilityLabel={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword
                    ? <EyeOff size={19} color={brand.secondary} />
                    : <Eye    size={19} color={brand.secondary} />}
                </Pressable>
              </View>
            )}

            {/* Remember me + Forgot password row (signin only) */}
            {isSignin && (
              <View style={s.rememberRow}>
                <Pressable
                  style={s.rememberLeft}
                  onPress={() => setRememberMe(v => !v)}
                  disabled={busy || !!oauthBusy}
                  accessibilityRole="checkbox"
                  accessibilityLabel="Remember me"
                  accessibilityHint="Stay signed in when you reopen the app on this device."
                  accessibilityState={{ checked: rememberMe, disabled: busy || !!oauthBusy }}
                >
                  <View style={[s.checkbox, rememberMe && s.checkboxOn]}>
                    {rememberMe && <Ionicons name="checkmark" size={14} color="#fff" />}
                  </View>
                  <Text style={s.rememberText}>Remember me</Text>
                </Pressable>
                <Pressable accessibilityRole="button" style={s.forgotBtn} onPress={() => switchMode('forgot-password')}>
                  <Text style={s.forgotLink}>Forgot password?</Text>
                </Pressable>
              </View>
            )}

            {/* Forgot flow hint */}
            {isForgot && !notice && (
              <Text style={s.forgotHint}>
                {mode === 'forgot-password'
                  ? "Enter your email and we'll send you a link to set a new password."
                  : "Enter the email you signed up with and we'll show you your username."}
              </Text>
            )}

            {/* Error / notice */}
            {error && <Text key={`error-${attempt}`} style={s.errorText}
              accessibilityRole="alert" accessibilityLiveRegion="assertive">{error}</Text>}
            {error && mode === 'signin' ? (
              <Pressable accessibilityRole="link" onPress={() => router.push('/(auth)/account-access')}>
                <Text style={s.forgotLink}>Account access & appeals</Text>
              </Pressable>
            ) : null}
            {notice && <Text key={`notice-${attempt}`} style={s.noticeText}
              accessibilityRole={notice.announce ? 'alert' : 'text'}
              accessibilityLiveRegion={notice.announce ? 'polite' : 'none'}>{notice.text}</Text>}

            <Pressable
              onPress={send}
              disabled={disabled}
              style={({ pressed }) => [s.primary, disabled && s.disabled, pressed && s.pressed]}
              accessibilityRole="button"
              accessibilityLabel={isSignin ? 'Sign In' : submitLabel}
              accessibilityState={{ busy: busy || checkingSignup, disabled }}
            >
              {busy || checkingSignup ? <ActivityIndicator color={brand.paper} /> : (
                <>
                  <Text style={s.primaryText}>{isSignin ? 'Sign In' : submitLabel}</Text>
                  <ArrowRight size={19} color={brand.accent} />
                </>
              )}
            </Pressable>
          </View>

          {isSignin && (socialProviders.apple || socialProviders.google) && (
            <>
              <View style={s.orRow}>
                <View style={s.orLine} />
                <Text style={s.orText}>OR</Text>
                <View style={s.orLine} />
              </View>
              <View style={[s.providers, fontScale > 1.35 && s.stack]}>
                {socialProviders.apple && (
                  <Pressable
                    style={({ pressed }) => [s.socialBtn, disabled && s.disabled, pressed && s.pressed]}
                    onPress={handleAppleSignIn} disabled={disabled}
                    accessibilityRole="button" accessibilityLabel="Continue with Apple"
                    accessibilityState={{ busy: oauthBusy === 'apple', disabled }}
                  >
                    {oauthBusy === 'apple'
                      ? <ActivityIndicator size="small" color="#000" />
                      : <Ionicons name="logo-apple" size={21} color="#000" />}
                    <Text style={s.socialBtnText}>{bothProviders ? 'Apple' : 'Continue with Apple'}</Text>
                  </Pressable>
                )}
                {socialProviders.google && (
                  <Pressable
                    style={({ pressed }) => [s.socialBtn, disabled && s.disabled, pressed && s.pressed]}
                    onPress={handleGoogleSignIn} disabled={disabled}
                    accessibilityRole="button" accessibilityLabel="Continue with Google"
                    accessibilityState={{ busy: oauthBusy === 'google', disabled }}
                  >
                    {oauthBusy === 'google' ? <ActivityIndicator size="small" color={brand.ink} /> : (
                      <Svg width={19} height={19} viewBox="0 0 24 24">
                        <Path fill="#4285F4" d="M23.5 12.3c0-.8-.07-1.57-.2-2.3H12v4.51h6.45a5.52 5.52 0 0 1-2.4 3.6v3h3.87c2.26-2.1 3.58-5.17 3.58-8.81Z" />
                        <Path fill="#34A853" d="M12 24c3.24 0 5.96-1.08 7.92-2.89l-3.87-3A7.19 7.19 0 0 1 5.3 14.4H1.28v3.1A12 12 0 0 0 12 24Z" />
                        <Path fill="#FBBC05" d="M5.3 14.4a7.3 7.3 0 0 1 0-4.8V6.49H1.28a12 12 0 0 0 0 11.01Z" />
                        <Path fill="#EA4335" d="M12 4.77c1.77 0 3.35.61 4.6 1.8l3.45-3.45A11.52 11.52 0 0 0 12 0 12 12 0 0 0 1.28 6.49L5.3 9.6A7.08 7.08 0 0 1 12 4.77Z" />
                      </Svg>
                    )}
                    <Text style={s.socialBtnText}>{bothProviders ? 'Google' : 'Continue with Google'}</Text>
                  </Pressable>
                )}
              </View>
            </>
          )}
          {buildDiagnostics && (
            <Text style={s.diagnosticsText} accessibilityLabel="Test build diagnostics">{buildDiagnostics}</Text>
          )}
          {isSignin && (
            <>
              <Pressable style={({ pressed }) => [s.passportRow, pressed && s.pressed]}
                onPress={() => switchMode('signup')}
                accessibilityRole="button" accessibilityLabel="Create your Passport">
                <PassportCard />
                <View style={s.passportContent}>
                  <Text style={s.passportHead}>New to Rumazi?</Text>
                  <Text style={s.createPassportText}>Create your Passport</Text>
                </View>
                <ChevronRight size={20} color={brand.strong} />
              </Pressable>
              <Text style={s.features}>
                Meet travelers, discover events and join local plans. Explore nightlife and share your trip.
              </Text>
            </>
          )}
          <Text style={s.legal}>By continuing you agree to travel kindly and respect fellow travelers.</Text>
        </View>
      </KeyboardSafeView>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  scroll: { flexGrow: 1 },
  wide: { flexDirection: 'row' },
  hero: {
    backgroundColor: brand.dark,
    paddingHorizontal: 24, paddingBottom: 60, gap: 48,
    justifyContent: 'space-between', overflow: 'hidden',
  },
  heroWide: { flex: 1, paddingHorizontal: 46, paddingBottom: 64 },
  masthead: { flexDirection: 'row', alignItems: 'center', gap: 11 },
  backBtn: {
    width: avatar.s48, height: avatar.s48, alignItems: 'center', justifyContent: 'center',
    borderRadius: avatar.s48 / 2, backgroundColor: 'rgba(18,15,12,0.65)', marginRight: 6,
  },
  wordmark: { color: '#fff', fontWeight: '800', fontSize: 26, letterSpacing: -1.2, flexShrink: 1 },
  headline: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, rowGap: 1 },
  heading: { color: brand.paper },

  card: {
    marginTop: -28, borderTopLeftRadius: 28, borderTopRightRadius: 28,
    backgroundColor: brand.paper, paddingTop: 28, paddingHorizontal: 24,
  },
  cardWide: {
    marginTop: 0, justifyContent: 'center', paddingHorizontal: 48, paddingTop: 40,
    width: '43%', minWidth: 426, maxWidth: 600,
  },
  form: { gap: 12 },
  field: {
    flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16,
    backgroundColor: '#fff', borderColor: '#DAD6CF', borderWidth: 1, borderRadius: 16, minHeight: 54,
  },
  focused: { borderColor: brand.strong, outlineColor: brand.strong, outlineWidth: 1 },
  input: { flex: 1, minWidth: 0, outlineWidth: 0, color: brand.ink, fontSize: 16, minHeight: 50, paddingVertical: 12 },
  visibilityBtn: { width: avatar.s48, height: avatar.s48, alignItems: 'center', justifyContent: 'center', marginRight: -12 },
  rememberRow: {
    flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between',
    columnGap: 8, marginVertical: -6,
  },
  rememberLeft: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
  checkbox: {
    width: 20, height: 20, backgroundColor: '#fff', borderRadius: 6, borderWidth: 1.4,
    borderColor: '#86817B', alignItems: 'center', justifyContent: 'center',
  },
  checkboxOn: { backgroundColor: brand.strong, borderColor: brand.strong },
  rememberText: { color: brand.ink, fontSize: 14, flexShrink: 1 },
  forgotBtn: { minHeight: 44, justifyContent: 'center' },
  forgotLink: { color: brand.strong, fontSize: 14, fontWeight: '700' },
  forgotHint: { color: brand.secondary, fontSize: 15, lineHeight: 21 },
  errorText: { color: '#A33324', fontSize: 14, fontWeight: '600', lineHeight: 20 },
  noticeText: { color: brand.ink, fontSize: 14, lineHeight: 20, fontWeight: '600', marginBottom: 12 },

  primary: {
    flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 10,
    minHeight: 54, paddingVertical: 14, paddingHorizontal: 18, borderRadius: 28, backgroundColor: brand.dark,
  },
  primaryText: { color: brand.paper, fontWeight: '700', fontSize: 17, letterSpacing: -0.3, flexShrink: 1 },
  disabled: { opacity: 0.6 },
  pressed: { opacity: 0.76 },
  orRow: { flexDirection: 'row', alignItems: 'center', gap: 14, marginVertical: 17 },
  orLine: { flex: 1, height: 1, backgroundColor: brand.line },
  orText: { color: brand.secondary, fontSize: 11, fontWeight: '600', letterSpacing: 1.2 },
  providers: { flexDirection: 'row', gap: 12 },
  stack: { flexDirection: 'column' },
  socialBtn: {
    flexGrow: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: 10, backgroundColor: '#fff', borderRadius: 26, minHeight: 50, paddingHorizontal: 10,
    paddingVertical: 10, borderWidth: 1, borderColor: '#DAD6CF',
  },
  socialBtnText: { fontSize: 15, fontWeight: '600', color: brand.ink, flexShrink: 1 },
  diagnosticsText: { fontSize: 12, color: brand.secondary, textAlign: 'center', marginTop: 12 },

  passportRow: {
    flexDirection: 'row', alignItems: 'center', gap: 16, marginTop: 24, paddingVertical: 18,
    borderTopWidth: 1, borderBottomWidth: 1, borderColor: brand.line,
  },
  passport: { transform: [{ rotate: '-8deg' }] },
  passportContent: { flex: 1, gap: 3 },
  passportHead: { color: brand.secondary, fontSize: 14 },
  createPassportText: { color: brand.ink, fontSize: 17, letterSpacing: -0.4, fontWeight: '700' },
  features: { color: brand.secondary, fontSize: 14, lineHeight: 21, marginTop: 18, textAlign: 'center' },
  legal: { color: brand.secondary, fontSize: 12, lineHeight: 18, textAlign: 'center', marginTop: 24, paddingHorizontal: 12 },
});
