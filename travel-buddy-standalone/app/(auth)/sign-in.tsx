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
  Animated,
  Easing,
  useWindowDimensions,
} from 'react-native';
import { useAuthAnnouncement } from '../../src/hooks/useAuthAnnouncement.ts';
import { useFormInSight } from '../../src/hooks/useFormInSight.ts';
import { KeyboardSafeView } from '../../src/components/ui/KeyboardSafeView';
import { Image } from 'expo-image';
import { useReducedMotionSetting } from '../../src/features/wall/hooks/useReducedMotionSetting.ts';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, { Path } from 'react-native-svg';
import { brand, corner, voice } from '../../src/theme/brand.ts';
import { avatar } from '../../src/theme/tokens.ts';
import { FitHeading } from '../../src/components/auth/FitHeading.tsx';
import { ARRIVAL_COLUMN, arrivalShade, HERO_CORNER } from '../../src/components/auth/PhotoHero.tsx';
import { RoundField, roundField } from '../../src/components/auth/RoundField.tsx';
import { TicketShape, TicketTear } from '../../src/components/ui/Ticket.tsx';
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
  ArrowUpRight,
  BookUser,
  Check,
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
import { PageClock } from '../../src/components/ui/DarkPage.tsx'; import { useHeroClock } from '../../src/components/auth/useHeroClock.ts'; import { webState } from '../../src/lib/spokenOnWeb.ts';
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

/** The small orange ticket of the logo, with a passport on it. */
function PassportCard() {
  return (
    <View style={s.passport}>
      <TicketShape width={58} height={42} tilted />
      <View accessibilityLabel="Rumazi passport" style={s.passportIcon}>
        <BookUser size={22} strokeWidth={2.2} color={brand.ink} />
      </View>
    </View>
  );
}

// ─── Main screen ──────────────────────────────────────────────────────────────

export default function SignIn() {
  const insets   = useSafeAreaInsets(), inSight = useFormInSight(insets.top), formList = inSight.list;
  const { width, height, fontScale } = useWindowDimensions();
  const wide = width >= 900, clock = useHeroClock();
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
  // The photograph stands still behind the list. It ends just below the headline, so that the part of it that is worth
  // looking at is not under the form, and the form slides over it when the page is scrolled.
  const [stage, setStage] = useState({ width: 0, height: 0 });
  const [headline, setHeadline] = useState(0);
  const rise = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduceMotion) { rise.setValue(1); return; }
    const arrive = Animated.timing(rise, {
      toValue: 1, duration: 620, easing: Easing.out(Easing.cubic),
      useNativeDriver: Platform.OS !== 'web', isInteraction: false,
    });
    arrive.start();
    return () => arrive.stop();
  }, [reduceMotion, rise]);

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
    formList.current?.scrollTo({ y: 0, animated: false }); // the way here is at the foot of the page, and the new title at its head
  }, [formList]);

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
      setNotice({ text: 'Password reset email sent. Check your inbox and spam folder.', announce: true });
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
  const title = isSignin ? 'Welcome back.' : mode === 'signup' ? 'Your Passport.'
    : mode === 'forgot-password' ? 'Reset password.' : 'Find your username.';
  // A new account has one field more, so its photograph gives up a little room.
  const heroHeight = Math.max(264, Math.min(height * (mode === 'signup' ? 0.4 : isForgot ? 0.52 : 0.46), 560));
  const sheetSide = Math.max(24, (width - ARRIVAL_COLUMN) / 2 + 24);

  // On a wide screen the form stands beside the headline, on the same photograph, so the shade is as wide as that.
  const shade = (
    <LinearGradient
      {...arrivalShade(stage.height + (wide ? 0 : SHEET_CORNER), headline + (wide ? 58 : 26 + SHEET_CORNER), insets.top)}
      style={wide ? StyleSheet.absoluteFill : s.shade}
      pointerEvents="none"
    />
  );

  return (
    <View style={s.root}>
      <PageClock past={!wide && clock.past} />
      <View style={wide ? StyleSheet.absoluteFill : [s.photo, { height: Math.max(stage.height, heroHeight) + SHEET_CORNER }]}>
        <Image
          source={LOGIN_BACKGROUNDS[destination]} placeholder={require('../../assets/fallbacks/beach.webp')}
          style={StyleSheet.absoluteFill} contentFit="cover" placeholderContentFit="cover"
          accessible={false} transition={reduceMotion ? 0 : BG_FADE_DURATION_MS}
        />
        {wide ? shade : null}
      </View>
      <KeyboardSafeView
        scrollViewRef={inSight.list}
        contentContainerStyle={[s.scroll, wide && s.wide]}
        scrollViewProps={{ onLayout: inSight.show, onScroll: clock.onScroll, scrollEventThrottle: 32, bounces: false }}
      >
        <View onLayout={event => { const { width: w, height: h } = event.nativeEvent.layout; setStage({ width: w, height: h }); clock.onHero(event); }}
          style={[
            s.hero, wide && s.heroWide,
            !wide && { paddingHorizontal: sheetSide },
            { minHeight: wide ? height : heroHeight, paddingTop: insets.top + (wide ? 42 : 18) },
          ]}>
          {wide ? null : shade}
          <View style={s.masthead}>
            {!isSignin && (
              <Pressable accessibilityRole="button" accessibilityLabel="Back to sign in"
                onPress={() => switchMode('signin')} style={s.backBtn}>
                <ArrowLeft size={22} strokeWidth={2.3} color={brand.paper} />
              </Pressable>
            )}
            <RumaziMark size={36} inverse />
            <Text style={s.wordmark} accessibilityLabel="Rumazi">Rumazi</Text>
          </View>
          <View onLayout={event => setHeadline(event.nativeEvent.layout.height)}>
            <FitHeading title={title} color={brand.paper} max={wide ? 132 : 104}
              width={(stage.width || (wide ? width * 0.5 : width)) - (wide ? 92 : 2 * sheetSide)} />
          </View>
        </View>

        <Animated.View style={[
          s.card, wide ? s.cardWide : { paddingHorizontal: sheetSide }, { paddingBottom: insets.bottom + 24 },
          { transform: [{ translateY: rise.interpolate({ inputRange: [0, 1], outputRange: [SHEET_CORNER - 4, 0] }) }] }, // no lower than the photo reaches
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
              <RoundField label="Name" named icon={UserIcon} focused={activeField === 'name'}>
                <TextInput
                  style={roundField.input}
                  placeholder="Your name"
                  placeholderTextColor={brand.secondary}
                  selectionColor={brand.strong}
                  value={name}
                  onChangeText={setName}
                  onFocus={() => setActiveField('name')} onBlur={() => setActiveField(null)}
                  autoCapitalize="words" returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => emailField.current?.focus()}
                  accessibilityLabel="Name"
                />
              </RoundField>
            )}

            {/* Email field */}
            <RoundField label="Email" named icon={Mail} focused={activeField === 'email'}>
              <TextInput ref={emailField}
                style={roundField.input}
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
            </RoundField>

            {/* Password field (signin / signup only) */}
            {!isForgot && (
              <RoundField label="Password" named icon={Lock} focused={activeField === 'password'}>
                <TextInput ref={passwordField}
                  style={roundField.input}
                  placeholder="Your password"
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
                    ? <EyeOff size={20} strokeWidth={2.1} color={brand.secondary} />
                    : <Eye    size={20} strokeWidth={2.1} color={brand.secondary} />}
                </Pressable>
              </RoundField>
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
                  accessibilityState={{ checked: rememberMe, disabled: busy || !!oauthBusy }} {...webState({ checked: rememberMe }, 'checkbox')}
                >
                  <View style={[s.checkbox, rememberMe && s.checkboxOn]}>
                    {rememberMe && <Check size={16} strokeWidth={3} color={brand.paper} />}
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
              {busy || checkingSignup ? <ActivityIndicator color={brand.ink} /> : (
                <>
                  <Text style={s.primaryText}>{isSignin ? 'Sign In' : submitLabel}</Text>
                  <ArrowRight size={21} strokeWidth={2.5} color={brand.ink} />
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
                <View style={[s.passportBody, fontScale > 1.35 && s.passportBodyTall]}>
                  <PassportCard />
                  <View style={s.passportContent}>
                    <Text style={s.passportHead}>New to Rumazi?</Text>
                    <Text style={s.createPassportText}>Create your Passport</Text>
                  </View>
                </View>
                <TicketTear vertical ground={brand.paper} line="#5A5A62" />
                <View style={s.passportStub}>
                  <ArrowUpRight size={24} strokeWidth={2.3} color={brand.paper} />
                </View>
              </Pressable>
              <Text style={s.features}>
                Meet travelers, discover events and join local plans. Explore nightlife and share your trip.
              </Text>
            </>
          )}
          <Text style={s.legal}>By continuing you agree to travel kindly and respect fellow travelers.</Text>
          <Pressable accessibilityRole="link" accessibilityLabel="Privacy information"
            onPress={() => router.push('/settings/privacy-policy')} style={s.privacyLink}>
            <Text style={s.forgotLink}>Privacy information</Text>
          </Pressable>
        </Animated.View>
      </KeyboardSafeView>
    </View>
  );
}

const SHEET_CORNER = HERO_CORNER;

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.ink },
  photo: { position: 'absolute', top: 0, left: 0, right: 0 },
  scroll: { flexGrow: 1 },
  wide: { flexDirection: 'row' },
  hero: { paddingBottom: 26, gap: 34, justifyContent: 'space-between' },
  // The shade goes on below the round corners of the form, which lies over the lower end of the photograph.
  shade: { position: 'absolute', top: 0, left: 0, right: 0, bottom: -SHEET_CORNER },
  heroWide: { flex: 1, paddingHorizontal: 46, paddingBottom: 58 },
  masthead: { flexDirection: 'row', alignItems: 'center', gap: 11 },
  backBtn: {
    width: avatar.s48, height: avatar.s48, alignItems: 'center', justifyContent: 'center',
    borderRadius: avatar.s48 / 2, backgroundColor: 'rgba(20,20,22,0.6)', marginRight: 6,
  },
  wordmark: { color: brand.paper, fontWeight: '900', fontSize: 29, letterSpacing: -1.1, flexShrink: 1 },

  card: {
    flexGrow: 1, borderTopLeftRadius: SHEET_CORNER, borderTopRightRadius: SHEET_CORNER,
    backgroundColor: brand.paper, paddingTop: 28,
  },
  cardWide: {
    flexGrow: 0, margin: 20, marginLeft: 0, borderRadius: SHEET_CORNER, justifyContent: 'center', paddingHorizontal: 48, paddingTop: 40,
    width: '43%', minWidth: 426, maxWidth: 560,
  },
  form: { gap: 16 },
  visibilityBtn: { width: avatar.s48, height: avatar.s48, alignItems: 'center', justifyContent: 'center', marginRight: -14 },
  rememberRow: {
    flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between',
    columnGap: 6, marginVertical: -6, paddingHorizontal: 2,
  },
  rememberLeft: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
  checkbox: {
    width: 24, height: 24, backgroundColor: brand.paper, borderRadius: 8, borderWidth: 2,
    borderColor: '#86868E', alignItems: 'center', justifyContent: 'center',
  },
  checkboxOn: { backgroundColor: brand.ink, borderColor: brand.ink },
  rememberText: { color: brand.ink, fontSize: 15, fontWeight: '500', letterSpacing: -0.2, flexShrink: 1 },
  forgotBtn: { minHeight: 44, justifyContent: 'center' },
  forgotLink: { color: brand.strong, fontSize: 15, fontWeight: '700', letterSpacing: -0.3 },
  forgotHint: { color: brand.secondary, fontSize: 16, lineHeight: 23, letterSpacing: -0.2, paddingHorizontal: 4 },
  errorText: {
    color: '#A33324', fontSize: 15, fontWeight: '600', lineHeight: 21, letterSpacing: -0.2,
    backgroundColor: brand.tint, borderRadius: 18, overflow: 'hidden', paddingHorizontal: 18, paddingVertical: 14,
  },
  noticeText: {
    color: brand.ink, fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, marginBottom: 12,
    backgroundColor: brand.soft, borderRadius: 18, overflow: 'hidden', paddingHorizontal: 18, paddingVertical: 14,
  },

  primary: {
    flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 10,
    minHeight: 60, paddingVertical: 16, paddingHorizontal: 22, borderRadius: 30, backgroundColor: brand.orange,
  },
  primaryText: { ...voice.button, color: brand.ink, fontWeight: '800', fontSize: 18, lineHeight: 23, flexShrink: 1 },
  disabled: { opacity: 0.6 },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
  orRow: { flexDirection: 'row', alignItems: 'center', gap: 14, marginVertical: 16 },
  orLine: { flex: 1, height: 1, backgroundColor: brand.line },
  orText: { color: brand.secondary, fontSize: 13, fontWeight: '600' },
  providers: { flexDirection: 'row', gap: 10 },
  stack: { flexDirection: 'column' },
  socialBtn: {
    flexGrow: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: 10, backgroundColor: brand.soft, borderRadius: 28, minHeight: 56, paddingHorizontal: 14,
    paddingVertical: 12,
  },
  socialBtnText: { ...voice.button, color: brand.ink, flexShrink: 1 },
  diagnosticsText: { fontSize: 12, color: brand.secondary, textAlign: 'center', marginTop: 12 },

  passportRow: {
    flexDirection: 'row', alignItems: 'stretch', marginTop: 28, borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.ink,
  },
  passportBody: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 16, paddingLeft: 18, paddingVertical: 22 },
  passportStub: { width: 52, alignItems: 'center', justifyContent: 'center', paddingRight: 10 },
  passport: { width: 58, height: 42 },
  passportIcon: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  // With large words the ticket stands above them, so that "Passport" fits on a line.
  passportBodyTall: { flexDirection: 'column', alignItems: 'flex-start' },
  passportContent: { flexGrow: 1, flexShrink: 1, gap: 2 },
  passportHead: { color: brand.onInk, fontSize: 14, lineHeight: 19, letterSpacing: -0.2 },
  createPassportText: { ...voice.card, fontSize: 20, lineHeight: 24, color: brand.paper },
  features: { color: brand.secondary, fontSize: 15, lineHeight: 22, letterSpacing: -0.2, marginTop: 24, textAlign: 'center' },
  privacyLink: { minHeight: 48, alignSelf: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  legal: { color: brand.secondary, fontSize: 13, lineHeight: 19, textAlign: 'center', marginTop: 18, paddingHorizontal: 12 },
});
