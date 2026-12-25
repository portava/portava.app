/**
 * sign-in.tsx — Portava login / welcome screen (redesigned).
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
  Animated,
  Platform,
  Alert,
  Dimensions,
} from 'react-native';
import { useAuthAnnouncement } from '../../src/hooks/useAuthAnnouncement.ts';
import { useFormInSight } from '../../src/hooks/useFormInSight.ts';
import { KeyboardSafeView } from '../../src/components/ui/KeyboardSafeView'; import { ltrInput } from '../../src/i18n/direction';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, {
  Path,
  Rect,
  Defs,
  LinearGradient as SvgLinearGradient,
  Stop,
  G,
  Text as SvgText,
  Line as SvgLine,
} from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Lock,
  Eye,
  EyeOff,
  Globe,
  Shield,
  User as UserIcon,
  Mail,
} from 'lucide-react-native';
import {
  ArrowRight, ArrowLeft, ChevronRight,
} from '../../src/components/icons/directional';

import { signIn, signUp, requestPasswordReset, lookupUsernameByEmail, ensureProfile, reportEnsureProfileFailure, getSignupStatus } from '../../src/services/auth';
import { signInWithApple, signInWithGoogle } from '../../src/services/ssoAuth';
import { getMyProfile } from '../../src/services/profile';
import { useSession } from '../../src/context/SessionContext';
import { isSupabaseConfigured } from '../../src/lib/supabase';
import { getAuthProviderAvailability, type AuthProviderAvailability } from '../../src/services/authProviders';
import { visibleSignInProviders } from '../../src/lib/signInProviders';
import { buildCanSignInWithApple, testBuildBrowserSignInClosedLine, testBuildDiagnosticsLine } from '../../src/lib/buildCapabilities';
import { PortavaLogoMark, PortavaWordmark } from '../../src/components/brand/PortavaLogo'; import { AppLanguageButton } from '../../src/components/settings/AppLanguageLinks'; import { FrontStatusBar } from '../../src/components/ui/FrontStatusBar.tsx';
import { beginSignInRoute, routeSignedInViewer } from '../../src/lib/postAuthRedirect.ts';
import {
  LOGIN_BACKGROUNDS,
  BG_DISPLAY_DURATION_MS,
  BG_FADE_DURATION_MS,
} from '../../constants/loginBackgrounds'; import { appLocale, tr, labelled } from '../../src/i18n/index.ts';

// ─── Constants ────────────────────────────────────────────────────────────────

const TEAL   = '#26C6DA';
const ORANGE = '#FF7A3D';
const RED    = '#E63946';
const GOLD   = '#D4AF37';
const AMBER  = '#FFB347';

// Semi-transparent card background for dark-overlay cards
const CARD_BG     = 'rgba(10, 10, 20, 0.65)';
const CARD_BORDER = 'rgba(255,255,255,0.12)';

type Mode = 'signin' | 'signup' | 'forgot-password' | 'forgot-username';

// Provider and transport failures can contain request details. Announce only
// recognized messages or local guidance, never the raw exception. Supabase answers in English; the rest is what our services say.
function accountError(reason: unknown, fallback: string): string {
  if (typeof reason !== 'string') return fallback; switch (reason) {
    case 'Invalid login credentials': return tr('auth.invalidLoginCredentials');
    case 'Email not confirmed': return tr('auth.emailNotConfirmed');
    case 'User already registered': return tr('auth.userAlreadyRegistered');
    case tr('auth.newSignUpsTemporarilyClosedPleaseCheck'):
    case tr('auth.portavaInviteOnlyRightNowNeedInvite'):
    case tr('auth.theServerTemporarilyUnavailablePlease'):
    case tr('auth.cannotReachServerCheckInternetConnection'): case tr('ui.cannotReachServerCheckInternetConnection'):
    case tr('auth.couldNotFindAccountEmail'):
    case tr('ui.appleSignNotAvailableDevice'):
      return reason;
    case 'Signups not allowed for this instance':
      return tr('auth.newSignUpsTemporarilyClosedPleaseCheck');
    case 'Email rate limit exceeded':
    case 'Request rate limit reached':
      return tr('auth.tooManyAttemptsWaitFewMinutesTry');
    default:
      return fallback;
  }
}

// ─── PassportCard ─────────────────────────────────────────────────────────────

/**
 * Small illustrated passport card (≈80×110 pt) rendered as SVG.
 * Brown/leather background, gold border, inner window with the Portava P mark,
 * "PASSPORT" at top and "PORTAVA" at bottom in gold small-caps.
 */
function PassportCard() {
  return (
    <Svg width={80} height={110} viewBox="0 0 80 110" accessibilityLabel={tr('auth.portavaPassport')}>
      <Defs>
        <SvgLinearGradient id="pcWarm" x1="0" y1="0" x2="0.6" y2="1">
          <Stop offset="0" stopColor={ORANGE} />
          <Stop offset="0.5" stopColor="#FF4D3D" />
          <Stop offset="1" stopColor={RED} />
        </SvgLinearGradient>
        <SvgLinearGradient id="pcTeal" x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor={TEAL} />
          <Stop offset="1" stopColor="#00ACC1" />
        </SvgLinearGradient>
        <SvgLinearGradient id="pcLeather" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor="#8B5030" />
          <Stop offset="1" stopColor="#5C3018" />
        </SvgLinearGradient>
      </Defs>

      {/* Leather background */}
      <Rect width="80" height="110" rx="8" fill="url(#pcLeather)" />

      {/* Outer gold frame */}
      <Rect
        x="4" y="4" width="72" height="102" rx="6"
        stroke={GOLD} strokeWidth="1.2" fill="none"
      />

      {/* "PASSPORT" — top label */}
      <SvgText
        x="40" y="22"
        fill={GOLD}
        fontSize="7"
        fontWeight="700"
        letterSpacing="2.5"
        textAnchor="middle"
      >
        {tr('auth.passport')}
      </SvgText>

      {/* Inner window with gold border */}
      <Rect
        x="18" y="29" width="44" height="50" rx="4"
        stroke={GOLD} strokeWidth="1.2"
        fill="rgba(0,0,0,0.35)"
      />

      {/* Portava P mark inside the window */}
      {/* Original P viewBox: 70×100 → scale 0.38 → ~26×38 → center in window (40, 54) */}
      <G transform="translate(26.6, 35) scale(0.38)">
        <Path d="M 5 6 L 24 6 A 25 25 0 0 1 24 56 L 24 94 L 5 94 Z" fill="url(#pcWarm)" />
        <Path d="M 28 16 Q 46 15 48 31 Q 46 47 28 46 Z" fill="url(#pcTeal)" />
      </G>

      {/* "PORTAVA" — bottom label */}
      <SvgText
        x="40" y="94"
        fill={GOLD}
        fontSize="7"
        fontWeight="700"
        letterSpacing="2.5"
        textAnchor="middle"
      >
        {tr('auth.portava')}
      </SvgText>
    </Svg>
  );
}

// ─── Feature icons row ────────────────────────────────────────────────────────

const FEATURES = [
  { icon: 'people-outline',      label: tr('auth.meet'),      sub: tr('auth.newPeople'),  color: TEAL   },
  { icon: 'calendar-outline',    label: tr('auth.discover'),  sub: tr('auth.events'),      color: '#FF6B35' },
  { icon: 'person-add-outline',  label: tr('auth.join'),      sub: tr('auth.getTogethers'), color: RED  },
  { icon: 'wine-outline',        label: tr('auth.explore'),   sub: tr('auth.nightlife'),   color: '#9C6FDE' },
  { icon: 'camera-outline',      label: tr('auth.share'),     sub: tr('auth.yourJourney'), color: ORANGE },
] as const;

// ─── Main screen ──────────────────────────────────────────────────────────────

export default function SignIn() {
  const insets   = useSafeAreaInsets(), inSight = useFormInSight(insets.top);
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
  const [signupGate,   setSignupGate]   = useState<'invite_only' | 'closed' | null>(null);

  // ── New visual state ────────────────────────────────────────────────────────
  const [rememberMe, setRememberMe] = useState(false);
  // Which social providers Supabase has switched on: null until answered, and
  // null hides nothing (src/services/authProviders.ts is fail-open).
  const [backendProviders, setBackendProviders] = useState<AuthProviderAvailability | null>(null);

  // Background rotation
  const bgCurrentRef  = useRef(0);
  const bgNextRef     = useRef(1 % LOGIN_BACKGROUNDS.length);
  const [bgState, setBgState] = useState({ current: 0, next: 1 % LOGIN_BACKGROUNDS.length });
  const fadeAnim      = useRef(new Animated.Value(0)).current;
  const isAnimating   = useRef(false);
  const isPaused      = useRef(false);
  const resumeTimer   = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const rotationTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const switchMode = useCallback((next: Mode) => {
    formRevision.current++;
    setMode(next);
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

  // ── Background rotation ─────────────────────────────────────────────────────
  const scheduleNextRef = useRef<(() => void) | undefined>(undefined);
  scheduleNextRef.current = useCallback(() => {
    rotationTimer.current = setTimeout(() => {
      if (isPaused.current || isAnimating.current) {
        scheduleNextRef.current?.();
        return;
      }
      isAnimating.current = true;
      Animated.timing(fadeAnim, {
        toValue: 1,
        duration: BG_FADE_DURATION_MS,
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (finished) {
          bgCurrentRef.current = bgNextRef.current;
          bgNextRef.current    = (bgNextRef.current + 1) % LOGIN_BACKGROUNDS.length;
          setBgState({ current: bgCurrentRef.current, next: bgNextRef.current });
          fadeAnim.setValue(0);
          isAnimating.current = false;
          scheduleNextRef.current?.();
        }
      });
    }, BG_DISPLAY_DURATION_MS);
  }, [fadeAnim]);

  useEffect(() => {
    scheduleNextRef.current?.();
    return () => {
      clearTimeout(rotationTimer.current);
      clearTimeout(resumeTimer.current);
      fadeAnim.stopAnimation();
    };
  }, []);

  // Pause rotation while the user is typing; resume 5 s after activity stops
  const handleInputActivity = useCallback(() => {
    isPaused.current = true;
    clearTimeout(resumeTimer.current);
    resumeTimer.current = setTimeout(() => { isPaused.current = false; }, 5000);
  }, []);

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
    if (!isSupabaseConfigured) { setError(tr('auth.signUnavailableBuild')); return; }
    if (!email.trim() || !password) { setError(tr('auth.enterEmailPassword')); return; }
    // A login belongs to an email address. With a username the server only says that the details are wrong.
    if (!email.includes('@')) { setError(tr('auth.enterEmailNotUsername')); return; }
    if (mode === 'signup' && password.length < 6) { setError(tr('auth.passwordMustLeast6Characters')); return; }
    setBusy(true);
    const finish = beginSignInRoute();
    let route = null;
    try {
      const res = mode === 'signin'
        ? await signIn(email.trim(), password, rememberMe)
        : await signUp(email.trim(), password, { name: name.trim() || email.split('@')[0] });
      if (res.error) {
        if (form === formRevision.current) setError(accountError(res.error,
          mode === 'signup' ? tr('auth.couldNotCreateAccountCheckDetailsTry') : tr('auth.couldNotSignCheckDetailsTryAgain')));
        return;
      }
      if (mode === 'signup' && !res.userId) {
        switchMode('signin');
        setPassword('');
        setNotice({ text: tr('auth.checkEmailConfirmAccountThenSign'), announce: true });
        return;
      }
      if (res.userId) {
        route = { userId: res.userId, onboarding: mode === 'signup' || await needsOnboarding() };
      }
    } catch {
      if (form === formRevision.current) setError(tr('auth.couldNotFinishSigningPleaseTryAgain'));
    } finally {
      finish(route);
      setBusy(false);
    }
  }

  async function sendPasswordReset() {
    const form = formRevision.current;
    beginAttempt();
    setError(null); setNotice(null);
    if (!email.trim()) { setError(tr('auth.enterYourEmailAddress')); return; }
    if (!email.includes('@')) { setError(tr('auth.enterEmailNotUsername')); return; }
    setBusy(true);
    try {
      const res = await requestPasswordReset(email.trim());
      if (form !== formRevision.current) return;
      if (res.error) { setError(accountError(res.error, tr('auth.couldNotSendResetEmailPleaseTry'))); return; }
      setNotice({ text: tr('auth.passwordResetEmailSentCheckInboxSpam'), announce: true });
    } catch {
      if (form === formRevision.current) setError(tr('common.somethingWentWrongPleaseTryAgain'));
    } finally {
      setBusy(false);
    }
  }

  async function lookupUsername() {
    const form = formRevision.current;
    beginAttempt();
    setError(null); setNotice(null);
    if (!email.trim()) { setError(tr('auth.enterYourEmailAddress')); return; }
    setBusy(true);
    try {
      const res = await lookupUsernameByEmail(email.trim());
      if (form !== formRevision.current) return;
      if (res.error || !res.handle) { setError(accountError(res.error, tr('auth.couldNotFindAccountEmail'))); return; }
      setNotice({ text: tr('auth.yourUsernameIs', { handle: `@${res.handle}` }), announce: false });
    } catch {
      if (form === formRevision.current) setError(tr('common.somethingWentWrongPleaseTryAgain'));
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
        tr('auth.wereFinishingSetup'),
        tr('auth.youreSignedButWeHitSnagSetting'),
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
        if (form === formRevision.current) setError(accountError(result.error, tr('auth.appleSignFailedPleaseTryAgain')));
        return;
      }
      route = await finishSocialProfile(result.userId, result.email ?? '', result.displayName);
    } catch {
      if (form === formRevision.current) setError(tr('auth.appleSignFailedPleaseTryAgain'));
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
        const closed = testBuildBrowserSignInClosedLine('Google', result.browserOutcome ?? 'cancel', result.redirectTo ?? 'travelbuddy://auth/callback'); // i18n-ignore: the name of a company
        if (closed && form === formRevision.current) setNotice({ text: closed, announce: false });
        return;
      }
      if (!result.userId || result.error) {
        if (form === formRevision.current) setError(accountError(result.error, tr('auth.googleSignFailedPleaseTryAgain')));
        return;
      }
      route = await finishSocialProfile(result.userId, result.email ?? '', result.displayName);
    } catch {
      if (form === formRevision.current) setError(tr('auth.googleSignFailedPleaseTryAgain'));
    } finally {
      finish(route);
      setOauthBusy(null);
    }
  }

  const isForgot    = mode === 'forgot-password' || mode === 'forgot-username';
  const isSignin    = mode === 'signin';
  const submitLabel = mode === 'signup' ? tr('auth.createAccount') : mode === 'forgot-password' ? tr('auth.sendResetEmail') : tr('auth.findMyUsername');
  const send = () => { if (!busy && !oauthBusy && !(mode === 'signup' && signupGate)) void (mode === 'forgot-password' ? sendPasswordReset : mode === 'forgot-username' ? lookupUsername : submit)(); }; // the keyboard's own key does what the button does
  // Platform, build and backend must all be able to: src/lib/signInProviders.ts
  const socialProviders = visibleSignInProviders({ platform: Platform.OS, buildCanSignInWithApple: buildCanSignInWithApple(), backend: backendProviders });
  // Test builds only (Personal Team): which backend this binary talks to, so a report from a phone can say.
  const buildDiagnostics = testBuildDiagnosticsLine();

  // ── Render ──────────────────────────────────────────────────────────────────

  return (
    <View style={s.root}>
      <FrontStatusBar style="light" />
      {/* ── Background image layer ── */}
      <Animated.Image
        source={LOGIN_BACKGROUNDS[bgState.current]}
        style={s.bgImage}
        resizeMode="cover"
      />
      <Animated.Image
        source={LOGIN_BACKGROUNDS[bgState.next]}
        style={[s.bgImage, { opacity: fadeAnim }]}
        resizeMode="cover"
      />

      {/* ── Dark gradient overlay (darker at top+bottom, lighter mid) ── */}
      <LinearGradient
        colors={[
          'rgba(4,8,18,0.82)',
          'rgba(4,8,18,0.30)',
          'rgba(4,8,18,0.30)',
          'rgba(4,8,18,0.88)',
        ]}
        locations={[0, 0.25, 0.65, 1]}
        style={StyleSheet.absoluteFill}
        pointerEvents="none"
      />

      {/* ── Scrollable foreground content ── */}
      {/* before the form: somebody who cannot read the form needs it first */}<AppLanguageButton /><KeyboardSafeView
          scrollViewRef={inSight.list}
          contentContainerStyle={[
            s.scroll,
            { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 },
          ]}
          scrollViewProps={{
            onLayout: inSight.show,
            bounces: false,
          }}>

          {/* 1 ── Logo block ────────────────────────────────────────── */}
          <View style={s.logoBlock}>
            <PortavaLogoMark size="xl" />
            <View style={{ marginTop: 14 }}>
              <PortavaWordmark size="lg" variant="light" />
            </View>
            {/* Tri-color gradient tagline */}
            <View style={s.taglineRow}>
              <Text style={[s.taglineWord, { color: TEAL }]}>{tr('auth.explore')}</Text>
              <Text style={s.taglineSep}>·</Text>
              <Text style={[s.taglineWord, { color: '#FF5533' }]}>{tr('auth.connect')}</Text>
              <Text style={s.taglineSep}>·</Text>
              <Text style={[s.taglineWord, { color: AMBER }]}>{tr('auth.belong')}</Text>
            </View>
          </View>

          {/* 2 ── Divider with globe icon (signin only) ─────────────── */}
          {isSignin && (
            <View style={s.globeRow}>
              <View style={s.globeLine} />
              <View style={s.globeIconWrap}>
                <Globe size={14} color="rgba(255,255,255,0.45)" />
              </View>
              <View style={s.globeLine} />
            </View>
          )}

          {/* 3+4 ── Welcome back / subtitle (signin only) ────────────── */}
          {isSignin && (
            <View style={s.welcomeBlock}>
              <Text style={s.welcomeHead}>{tr('auth.welcomeBack')}</Text>
              <Text style={s.welcomeSub}>
                {tr('auth.goodPeopleGreatPlacesRealConnections')}
              </Text>
            </View>
          )}

          {/* 5 ── Auth card ──────────────────────────────────────────── */}
          <View style={s.card} accessibilityLabel={tr('auth.signInForm')} onLayout={inSight.onBox}>

            {/* Forgot flow header */}
            {isForgot && (
              <View style={s.forgotHeader}>
                <Pressable accessibilityRole="button" accessibilityLabel={tr('auth.backToSignIn')}
                  onPress={() => switchMode('signin')} style={s.backBtn}>
                  <ArrowLeft size={18} color="rgba(255,255,255,0.6)" />
                </Pressable>
                <Text style={s.forgotTitle}>
                  {mode === 'forgot-password' ? tr('auth.resetPassword') : tr('auth.findYourUsername')}
                </Text>
              </View>
            )}

            {/* Signup header */}
            {mode === 'signup' && (
              <View style={s.forgotHeader}>
                <Pressable accessibilityRole="button" accessibilityLabel={tr('auth.backToSignIn')}
                  onPress={() => switchMode('signin')} style={s.backBtn}>
                  <ArrowLeft size={18} color="rgba(255,255,255,0.6)" />
                </Pressable>
                <Text style={s.forgotTitle}>{tr('auth.createYourPassport')}</Text>
              </View>
            )}

            {/* Invite-only beta / closed sign-ups — shown before the form is filled */}
            {mode === 'signup' && signupGate && (
              <Text style={s.noticeText} accessibilityRole="alert" testID="signup-gate-message">
                {signupGate === 'invite_only'
                  ? tr('auth.portavaPrivateInviteOnlyBetaNeedInvite')
                  : tr('auth.newSignUpsTemporarilyClosedPleaseCheck')}
              </Text>
            )}

            {/* Social buttons — signin only */}
            {isSignin && (
              <>
                {/* Apple sign-in — iOS only, and only when this build carries the
                    entitlement and Supabase has the provider on (socialProviders).
                    Android: Apple web OAuth not implemented; button hidden. */}
                {socialProviders.apple && (
                  <Pressable
                    style={[s.socialBtn, (busy || !!oauthBusy) && s.socialBtnDisabled]}
                    onPress={handleAppleSignIn}
                    disabled={busy || !!oauthBusy}
                    accessibilityRole="button"
                    accessibilityLabel={tr('auth.continueWithApple')}
                    accessibilityState={{ busy: oauthBusy === 'apple' }}
                  >
                    {oauthBusy === 'apple'
                      ? <ActivityIndicator size="small" color="#000" style={{ width: 20 }} />
                      : <Ionicons name="logo-apple" size={20} color="#000" />
                    }
                    <Text style={s.socialBtnText}>{tr('auth.continueWithApple')}</Text>
                  </Pressable>
                )}

                {/* Google sign-in — iOS and Android, while Supabase has the provider on */}
                {socialProviders.google && (
                  <Pressable
                    style={[s.socialBtn, (busy || !!oauthBusy) && s.socialBtnDisabled]}
                    onPress={handleGoogleSignIn}
                    disabled={busy || !!oauthBusy}
                    accessibilityRole="button"
                    accessibilityLabel={tr('auth.continueWithGoogle')}
                    accessibilityState={{ busy: oauthBusy === 'google' }}
                  >
                    {oauthBusy === 'google'
                      ? <ActivityIndicator size="small" color="#4285F4" style={{ width: 20, height: 20 }} />
                      : <View style={s.googleG}><Text style={s.googleGText}>G</Text></View>
                    }
                    <Text style={s.socialBtnText}>{tr('auth.continueWithGoogle')}</Text>
                  </Pressable>
                )}

                {/* OR divider, between one of those buttons and the form */}
                {(socialProviders.apple || socialProviders.google) && <View style={s.orRow}>
                  <View style={s.orLine} />
                  <Text style={s.orText}>{tr('auth.or')}</Text>
                  <View style={s.orLine} />
                </View>}
              </>
            )}
            <View style={{ gap: 12 }} onLayout={inSight.onForm}>
            {/* Name field (signup only) */}
            {mode === 'signup' && (
              <View style={s.field}>
                <UserIcon size={16} color="rgba(255,255,255,0.45)" />
                <TextInput
                  style={s.input}
                  placeholder={tr('auth.yourName')}
                  placeholderTextColor="rgba(255,255,255,0.65)"
                  value={name}
                  onChangeText={v => { setName(v); handleInputActivity(); }}
                  onFocus={handleInputActivity}
                  autoCapitalize="words" returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => emailField.current?.focus()}
                  accessibilityLabel={tr('auth.nameLabel')}
                />
              </View>
            )}

            {/* Email field */}
            <View style={s.field}>
              <Mail size={16} color="rgba(255,255,255,0.45)" />
              <TextInput ref={emailField}
                style={[s.input, ltrInput()]}
                placeholder={tr('auth.yourEmailAddress')}
                placeholderTextColor="rgba(255,255,255,0.65)"
                value={email}
                onChangeText={v => { setEmail(v); handleInputActivity(); }}
                onFocus={handleInputActivity}
                autoCapitalize="none" returnKeyType={isForgot ? 'send' : 'next'} submitBehavior={isForgot ? 'blurAndSubmit' : 'submit'}
                keyboardType="email-address" onSubmitEditing={isForgot ? send : () => passwordField.current?.focus()}
                autoComplete="email"
                accessibilityLabel={tr('auth.email')}
              />
            </View>

            {/* Password field (signin / signup only) */}
            {!isForgot && (
              <View style={s.field}>
                <Lock size={16} color="rgba(255,255,255,0.45)" />
                <TextInput ref={passwordField}
                  style={[s.input, ltrInput()]}
                  placeholder={tr('auth.password')}
                  placeholderTextColor="rgba(255,255,255,0.65)"
                  value={password}
                  onChangeText={v => { setPassword(v); handleInputActivity(); }}
                  onFocus={handleInputActivity}
                  secureTextEntry={!showPassword} returnKeyType="go" onSubmitEditing={send}
                  autoCapitalize="none"
                  accessibilityLabel={tr('auth.password')}
                />
                <Pressable
                  onPress={() => setShowPassword(v => !v)}
                  style={s.visibilityBtn}
                  accessibilityRole="button"
                  accessibilityLabel={showPassword ? tr('auth.hidePassword') : tr('auth.showPassword')}
                >
                  {showPassword
                    ? <EyeOff size={16} color="rgba(255,255,255,0.45)" />
                    : <Eye    size={16} color="rgba(255,255,255,0.45)" />}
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
                  accessibilityLabel={tr('auth.rememberMe')}
                  accessibilityHint={tr('auth.staySignedWhenReopenAppDevice')}
                  accessibilityState={{ checked: rememberMe, disabled: busy || !!oauthBusy }}
                >
                  <View style={[s.checkbox, rememberMe && s.checkboxOn]}>
                    {rememberMe && <Ionicons name="checkmark" size={11} color="#fff" />}
                  </View>
                  <Text style={s.rememberText}>{tr('auth.rememberMe')}</Text>
                </Pressable>
                <Pressable accessibilityRole="button" onPress={() => switchMode('forgot-password')} hitSlop={6}>
                  <Text style={s.forgotLink}>{tr('auth.forgotPassword')}</Text>
                </Pressable>
              </View>
            )}

            {/* Forgot flow hint */}
            {isForgot && !notice && (
              <Text style={s.forgotHint}>
                {mode === 'forgot-password'
                  ? tr('auth.enterEmailWellSendLinkSetNew')
                  : tr('auth.enterEmailSignedUpWellShowUsername')}
              </Text>
            )}

            {/* Error / notice */}
            {error && <Text key={`error-${attempt}`} style={s.errorText}
              accessibilityRole="alert" accessibilityLiveRegion="assertive">{error}</Text>}
            {error && mode === 'signin' ? (
              <Pressable accessibilityRole="link" onPress={() => router.push('/(auth)/account-access')}>
                <Text style={s.forgotLink}>{tr('auth.accountAccessAppeals')}</Text>
              </Pressable>
            ) : null}
            {notice && <Text key={`notice-${attempt}`} style={s.noticeText}
              accessibilityRole={notice.announce ? 'alert' : 'text'}
              accessibilityLiveRegion={notice.announce ? 'polite' : 'none'}>{notice.text}</Text>}

            {/* Primary CTA */}
            {isSignin ? (
              /* Gradient Sign In button */
              <Pressable
                onPress={submit}
                disabled={busy || !!oauthBusy}
                style={{ borderRadius: 14, overflow: 'hidden', marginTop: 4 }}
                accessibilityRole="button"
                accessibilityLabel={tr('auth.signIn')}
                accessibilityState={{ busy, disabled: busy || !!oauthBusy }}
              >
                <LinearGradient
                  colors={[TEAL, ORANGE, AMBER]}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 0 }}
                  style={s.signInBtn}
                >
                  {busy
                    ? <ActivityIndicator color="#fff" />
                    : <>
                        <Text style={s.signInText}>{tr('auth.signIn')}</Text>
                        <ArrowRight size={18} color="#fff" />
                      </>}
                </LinearGradient>
              </Pressable>
            ) : (
              /* Plain dark CTA for signup / forgot flows */
              <Pressable
                style={[s.darkBtn, (busy || !!oauthBusy || (mode === 'signup' && !!signupGate)) && { opacity: 0.7 }]}
                onPress={
                  mode === 'forgot-password' ? sendPasswordReset
                  : mode === 'forgot-username' ? lookupUsername
                  : submit
                }
                disabled={busy || !!oauthBusy || (mode === 'signup' && !!signupGate)}
                accessibilityRole="button"
                accessibilityLabel={submitLabel}
                accessibilityState={{ busy, disabled: busy || !!oauthBusy || (mode === 'signup' && !!signupGate) }}
              >
                {busy
                  ? <ActivityIndicator color="#fff" />
                  : <Text style={s.darkBtnText}>{submitLabel}</Text>}
              </Pressable>
            )}
            </View>
            {/* Privacy note (signin only) */}
            {isSignin && (
              <View style={s.privacyRow}>
                <Shield size={12} color="rgba(255,255,255,0.35)" />
                <Text style={s.privacyText}>{tr('auth.yourDataPrivateSecure')}</Text>
              </View>
            )}
            {buildDiagnostics && (
              <Text style={s.diagnosticsText} accessibilityLabel={tr('auth.testBuildDiagnostics')}>{buildDiagnostics}</Text>
            )}
          </View>

          {/* 6 ── New to Portava card (signin only) ─────────────────── */}
          {isSignin && (
            <View style={s.card}>
              <View style={s.passportRow}>
                <PassportCard />
                <View style={s.passportContent}>
                  <Text style={s.passportHead}>{tr('auth.newToPortava')}</Text>
                  <Pressable
                    style={s.createPassportBtn}
                    onPress={() => switchMode('signup')}
                    accessibilityRole="button"
                    accessibilityLabel={tr('auth.createYourPassport')}
                  >
                    <Text style={s.createPassportText}>{tr('auth.createYourPassport')}</Text>
                    <ChevronRight size={15} color={ORANGE} />
                  </Pressable>
                  <Text style={s.passportSub}>{tr('auth.joinTheCommunity')}</Text>
                </View>
              </View>
            </View>
          )}

          {/* 7 ── Feature icons (signin only) ───────────────────────── */}
          {isSignin && (
            <View style={s.featureRow} accessibilityLabel={tr('auth.appFeatures')}>
              {FEATURES.map(f => (
                <View
                  key={f.icon}
                  style={s.featureItem}
                  accessibilityRole="none"
                  accessibilityLabel={labelled(f.label, f.sub)}
                >
                  <Ionicons
                    name={f.icon as any}
                    size={22}
                    color={f.color}
                  />
                  <Text style={[s.featureLabel, { color: f.color }]}>{f.label}</Text>
                  <Text style={s.featureSub}>{f.sub}</Text>
                </View>
              ))}
            </View>
          )}

          {/* 8 ── Script tagline (signin only) ──────────────────────── */}
          {isSignin && (
            <View style={s.scriptRow}>
              <Text style={[s.scriptText, { color: TEAL }]}>{tr('auth.yourWorld')}</Text>
              <Text style={[s.scriptText, { color: '#FF4444' }]}> {tr('auth.yourPeople')}</Text>
              <Text style={[s.scriptText, { color: AMBER }]}> {tr('auth.yourJourney2')}</Text>
              <Ionicons name="airplane-outline" size={13} color={ORANGE} style={{ marginStart: 5 }} />
            </View>
          )}

          <Text style={s.legal}>
            {tr('auth.byContinuingAgreeTravelKindlyRespect')}
          </Text>

      </KeyboardSafeView>
    </View>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#04080C',
  },
  bgImage: {
    ...StyleSheet.absoluteFillObject,
  },

  scroll: {
    flexGrow: 1,
    paddingHorizontal: 20,
    gap: 18,
    alignItems: 'center',
  },

  // ── Logo block
  logoBlock: {
    alignItems: 'center',
    gap: 8,
    marginTop: 8,
  },
  taglineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 4,
  },
  taglineWord: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 2,
    textTransform: 'uppercase',
  },
  taglineSep: {
    color: 'rgba(255,255,255,0.30)',
    fontSize: 10,
  },

  // ── Globe divider
  globeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    width: '100%',
    gap: 8,
  },
  globeLine: {
    flex: 1,
    height: 1,
    backgroundColor: 'rgba(255,255,255,0.15)',
  },
  globeIconWrap: {
    padding: 2,
  },

  // ── Welcome back
  welcomeBlock: {
    alignItems: 'center',
    gap: 4,
  },
  welcomeHead: {
    fontSize: 26,
    fontWeight: '700', textAlign: 'center',
    color: '#fff',
    letterSpacing: -0.4,
  },
  welcomeSub: {
    fontSize: 14,
    color: 'rgba(255,255,255,0.85)',
    textAlign: 'center',
    lineHeight: 20,
  },

  // ── Card (auth card + passport card)
  card: {
    width: '100%',
    backgroundColor: CARD_BG,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: CARD_BORDER,
    padding: 18,
    gap: 12,
  },

  // ── Social buttons
  socialBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    backgroundColor: '#fff',
    borderRadius: 12,
    paddingVertical: 13,
  },
  socialBtnDisabled: {
    opacity: 0.55,
  },
  socialBtnText: {
    fontSize: 15,
    fontWeight: '600',
    color: '#111', flexShrink: 1,
  },
  googleG: {
    width: 20,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  googleGText: {
    fontSize: 16,
    fontWeight: '700',
    color: '#4285F4',
  },

  // ── OR divider
  orRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  orLine: {
    flex: 1,
    height: 1,
    backgroundColor: 'rgba(255,255,255,0.18)',
  },
  orText: {
    fontSize: 12,
    fontWeight: '600',
    color: 'rgba(255,255,255,0.70)',
    letterSpacing: 1,
  },

  // ── Input fields
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: 'rgba(255,255,255,0.07)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 2,
  },
  input: {
    flex: 1,
    fontSize: 15,
    color: '#fff',
    paddingVertical: 13,
  },

  // ── Remember me row
  rememberRow: {
    flexDirection: 'row', flexWrap: 'wrap', columnGap: 12, rowGap: 8,
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: -4,
  },
  rememberLeft: {
    flexDirection: 'row', flexShrink: 1,
    alignItems: 'center',
    gap: 8,
  },
  checkbox: {
    width: 18,
    height: 18,
    borderRadius: 5,
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxOn: {
    backgroundColor: TEAL,
    borderColor: TEAL,
  },
  rememberText: {
    fontSize: 13,
    color: 'rgba(255,255,255,0.75)', flexShrink: 1,
  },
  forgotLink: {
    fontSize: 13,
    color: ORANGE,
    fontWeight: '600',
  },

  // ── Forgot flow
  forgotHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  backBtn: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  visibilityBtn: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center', marginEnd: -10 },
  forgotTitle: {
    flexShrink: 1,
    fontSize: 15,
    fontWeight: '700',
    color: '#fff',
  },
  forgotHint: {
    fontSize: 13,
    color: 'rgba(255,255,255,0.75)',
    lineHeight: 19,
  },

  // ── Error / notice
  errorText: {
    fontSize: 13,
    color: '#FF6B6B',
    fontWeight: '600',
  },
  noticeText: {
    fontSize: 13,
    color: '#4CAF50',
    fontWeight: '600',
  },

  // ── Sign In gradient button
  signInBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 15,
    borderRadius: 14,
  },
  signInText: {
    fontSize: 16,
    fontWeight: '700',
    color: '#fff',
    letterSpacing: 0.3,
  },

  // ── Dark CTA (signup / forgot flows)
  darkBtn: {
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
  },
  darkBtnText: {
    fontSize: 15,
    fontWeight: '700',
    color: '#fff',
  },

  // ── Privacy note
  privacyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    marginTop: -4,
  },
  privacyText: {
    fontSize: 12,
    color: 'rgba(255,255,255,0.65)', flexShrink: 1,
  },
  // Test-build diagnostics line (never rendered in store builds)
  diagnosticsText: {
    fontSize: 11,
    color: 'rgba(255,255,255,0.65)',
    textAlign: 'center',
    marginTop: 6,
  },

  // ── New to Portava card
  passportRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
  },
  passportContent: {
    flex: 1,
    gap: 6,
  },
  passportHead: {
    fontSize: 16,
    fontWeight: '700',
    color: '#fff',
  },
  createPassportBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  createPassportText: {
    fontSize: 14,
    fontWeight: '700',
    color: ORANGE, flexShrink: 1,
  },
  passportSub: {
    fontSize: 12,
    color: 'rgba(255,255,255,0.75)',
  },

  // ── Feature icons
  featureRow: {
    flexDirection: 'row', gap: 4,
    justifyContent: 'space-between',
    width: '100%',
    paddingHorizontal: 4,
  },
  featureItem: {
    alignItems: 'center', flexShrink: 1,
    gap: 4,
    minWidth: 52,
  },
  featureLabel: {
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: appLocale() === 'en' ? 1 : 0.2, // five longer words side by side
    textTransform: 'uppercase',
  },
  featureSub: {
    fontSize: 9,
    color: 'rgba(255,255,255,0.75)',
    textAlign: 'center',
  },

  // ── Script tagline
  scriptRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    flexWrap: 'wrap',
  },
  scriptText: {
    fontSize: 13,
    fontStyle: 'italic',
    fontFamily: Platform.OS === 'ios' ? 'Georgia' : 'serif',
  },

  // ── Legal
  legal: {
    fontSize: 11,
    color: 'rgba(255,255,255,0.75)',
    textAlign: 'center',
    paddingHorizontal: 12,
    marginTop: 4,
  },
});
