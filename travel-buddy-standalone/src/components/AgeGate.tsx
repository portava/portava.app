/**
 * AgeGate — wraps the authenticated app tree.
 *
 * After the user is signed in and their account status is confirmed active,
 * this component checks whether they have a valid 18+ date of birth on file
 * by reading the `ageGateRequired` flag returned by GET /me/profile.
 *
 * Fail-closed: if the profile fetch fails for any reason, the user is shown a
 * blocking retry screen — protected app content is never rendered until
 * eligibility is confirmed.
 *
 * Persistence: once a userId passes the gate, the result is written to
 * AsyncStorage so subsequent reloads/rebuilds skip the network round-trip and
 * never re-show the DOB screen for that user.
 *
 * DEV/preview bypass: in development builds (__DEV__ === true) the gate is
 * auto-satisfied for the currently signed-in account so the preview app opens
 * without asking for DOB each time. __DEV__ is stripped to `false` by Metro in
 * every production build — this bypass is never present in production.
 */
import React, { useEffect, useState, useRef, type PropsWithChildren } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Lock } from 'lucide-react-native';
import { brand, voice } from '../theme/brand.ts';
import { RoundButton } from './auth/RoundButton.tsx';
import { GatePage, GateSecond, GateSecondButton, GateText, GateWait } from './GatePage.tsx';
import { field } from './ui/formKit.tsx';
import { useSession } from '../context/SessionContext.tsx';
import { getMyProfile, updateMyProfile } from '../services/profile.ts';
import { DatePickerField } from './DatePickerField'; import { errorCopy } from '../lib/errorCopy.ts';

/** Calculate full years from a YYYY-MM-DD string. Returns null if unparseable. */
function computeAge(dob: string | null | undefined): number | null {
  if (!dob) return null;
  const birth = new Date(dob + 'T00:00:00');
  if (isNaN(birth.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - birth.getFullYear();
  const m = now.getMonth() - birth.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < birth.getDate())) age--;
  return age;
}

/** AsyncStorage key that persists a verified userId across reloads. */
const ageVerifiedKey = (uid: string) => `@travel_buddy/age_verified:${uid}`;

/**
 * In development builds only: auto-satisfy the gate so the preview opens
 * directly. Metro replaces __DEV__ with `false` in every production bundle,
 * so any branch guarded by it is dead-code-eliminated before shipping.
 *
 * NOTE: __DEV__ is checked inline inside the effect (not captured as a
 * module-level const) so that test environments can override global.__DEV__
 * in beforeEach/afterEach without needing to reload the module.
 */


type GateState = 'loading' | 'clear' | 'blocked' | 'error';

export function AgeGate({ children }: PropsWithChildren) {
  const { userId, isAuthed, loading: sessionLoading } = useSession();
  const [gateState, setGateState] = useState<GateState>('loading');
  // Track the latest check so stale responses from a prior auth state are ignored.
  const checkSeqRef = useRef(0);
  /**
   * Once a userId is confirmed eligible — either by the persisted AsyncStorage
   * value, the initial profile fetch, or by the user successfully submitting
   * the DOB form — store it here so that subsequent effect re-runs triggered
   * by token refreshes or other auth events don't re-trigger the gate.
   *
   * Stored per-userId so a sign-out → sign-in as a different user forces a
   * fresh check for the new account.
   */
  const verifiedUserIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (sessionLoading) return;

    if (!isAuthed || !userId) {
      setGateState('clear');
      return;
    }

    // Already confirmed eligible for this user in this JS session — skip
    // everything and stay clear without flashing a loading spinner.
    if (verifiedUserIdRef.current === userId) {
      setGateState('clear');
      return;
    }

    // ── DEV/preview bypass ────────────────────────────────────────────────
    // Auto-satisfy the gate in development so the preview app opens without
    // asking for DOB. Persisted to AsyncStorage so subsequent reloads in dev
    // are instant too.  Metro inlines __DEV__ = false in every production
    // bundle, so this entire block is dead-code-eliminated before shipping.
    // eslint-disable-next-line no-undef
    if (__DEV__) {
      verifiedUserIdRef.current = userId;
      AsyncStorage.setItem(ageVerifiedKey(userId), '1').catch(() => {});
      setGateState('clear');
      return;
    }

    // Transition to loading immediately so protected content is never briefly shown.
    setGateState('loading');

    const seq = ++checkSeqRef.current;
    let alive = true;

    (async () => {
      // ── 1. Persisted check (survives reloads and hot rebuilds) ─────────
      // If we've previously confirmed this userId is eligible, skip the
      // network round-trip entirely.
      try {
        const persisted = await AsyncStorage.getItem(ageVerifiedKey(userId));
        if (!alive || checkSeqRef.current !== seq) return;
        if (persisted === '1') {
          verifiedUserIdRef.current = userId;
          setGateState('clear');
          return;
        }
      } catch {
        // Non-fatal — AsyncStorage unavailable (e.g. first install, storage
        // cleared). Fall through to network check.
      }

      // ── 2. Network check (first load for this userId) ──────────────────
      try {
        const res = await getMyProfile();
        if (!alive || checkSeqRef.current !== seq) return;

        if (!res.ok || !res.data) {
          // Fail closed: unknown eligibility → block access until confirmed.
          setGateState('error');
          return;
        }

        // Only explicit false clears the gate — undefined/null/true all block (fail closed).
        const eligible = (res.data as any).ageGateRequired === false;
        if (eligible) {
          verifiedUserIdRef.current = userId;
          // Persist so future reloads skip the network call.
          AsyncStorage.setItem(ageVerifiedKey(userId), '1').catch(() => {});
        }
        setGateState(eligible ? 'clear' : 'blocked');
      } catch {
        if (!alive || checkSeqRef.current !== seq) return;
        // Fail closed on any unexpected error (network, parse, etc.).
        setGateState('error');
      }
    })();

    return () => { alive = false; };
  }, [sessionLoading, isAuthed, userId]);

  if (sessionLoading || gateState === 'loading') {
    return <GateWait />;
  }

  if (gateState === 'error') {
    return (
      <AgeGateErrorScreen onRetry={() => {
        setGateState('loading');
        const seq = ++checkSeqRef.current;
        (async () => {
          const res = await getMyProfile();
          if (checkSeqRef.current !== seq) return;
          if (!res.ok || !res.data) { setGateState('error'); return; }
          const eligible = (res.data as any).ageGateRequired === false;
          if (eligible) {
            verifiedUserIdRef.current = userId;
            AsyncStorage.setItem(ageVerifiedKey(userId!), '1').catch(() => {});
          }
          setGateState(eligible ? 'clear' : 'blocked');
        })();
      }} />
    );
  }

  if (gateState === 'blocked') {
    return (
      <AgeGateScreen
        onVerified={() => {
          // Mark this user as verified so any subsequent effect re-runs caused
          // by token refreshes or auth events don't re-block them, and so
          // future reloads skip the network check entirely.
          verifiedUserIdRef.current = userId;
          AsyncStorage.setItem(ageVerifiedKey(userId!), '1').catch(() => {});
          setGateState('clear');
        }}
      />
    );
  }

  return <>{children}</>;
}

// ── Error / retry screen ───────────────────────────────────────────────────────

function AgeGateErrorScreen({ onRetry }: { onRetry: () => void }) {
  const { signOut } = useSession();
  return (
    <GatePage
      title="Verification check failed"
      foot={<>
        <RoundButton title="Try again" onPress={onRetry} />
        <GateSecond><GateSecondButton title="Sign out" onPress={() => signOut()} /></GateSecond>
      </>}
    >
      <GateText>
        We could not verify your account eligibility. Please check your connection and try again.
      </GateText>
    </GatePage>
  );
}

// ── Blocking DOB collection screen ────────────────────────────────────────────

function AgeGateScreen({ onVerified }: { onVerified: () => void }) {
  const { signOut } = useSession();
  const [dob, setDob] = useState('');
  const [dobError, setDobError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  function validateDobClient(value: string): string | null {
    if (!value) return 'Please enter your date of birth.';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return 'Date must be in YYYY-MM-DD format.';
    const age = computeAge(value);
    if (age === null) return 'Please enter a valid date.';
    if (age < 18) return 'You must be at least 18 years old to use this app.';
    return null;
  }

  async function handleSave() {
    const clientError = validateDobClient(dob);
    if (clientError) {
      setDobError(clientError);
      return;
    }
    setSaving(true);
    setDobError(null);
    const res = await updateMyProfile({ dateOfBirth: dob });
    setSaving(false);
    if (!res.ok) {
      const msg =
        res.errorKind === 'forbidden'
          ? 'You must be at least 18 years old to use this app.'
          : errorCopy((res as any).message, 'Could not save your date of birth. Please try again.');
      setDobError(msg);
      return;
    }
    onVerified();
  }

  return (
    <GatePage
      title="Age verification required"
      hangs
      foot={<>
        <RoundButton title="Confirm and continue" busy={saving} disabled={saving} onPress={handleSave} />
        <GateSecond>
          <GateSecondButton
            title="Sign out"
            onPress={() => {
              Alert.alert(
                'Sign out?',
                'You must be 18 or older to use this app. Signing out will return you to the login screen.',
                [
                  { text: 'Cancel', style: 'cancel' },
                  { text: 'Sign out', style: 'destructive', onPress: () => signOut() },
                ],
              );
            }}
          />
        </GateSecond>
      </>}
    >
      <GateText>This app is for users 18 and older. Please provide your date of birth to continue.</GateText>
      <View style={st.birth}>
        <Text style={st.label}>Date of birth</Text>
        <DatePickerField
          value={dob} label="Date of birth"
          onChange={(v) => { setDob(v); setDobError(null); }}
          placeholder="Select your date of birth"
          style={dobError ? field.wrong : undefined}
        />
        {dobError ? <Text style={st.error} accessibilityRole="alert">{dobError}</Text> : null}
      </View>
      <View style={st.kept}>
        <View style={st.lock}><Lock size={18} color={brand.secondary} strokeWidth={2.3} /></View>
        <Text style={st.keptText}>Your date of birth is kept private and is never shown publicly.</Text>
      </View>
    </GatePage>
  );
}

const st = StyleSheet.create({
  birth: { gap: 10, marginTop: 4 },
  label: { ...voice.card, color: brand.ink },
  error: { ...field.error, fontSize: 16, lineHeight: 22 },
  kept: { flexDirection: 'row', gap: 10 },
  lock: { paddingTop: 2 },
  keptText: { flex: 1, fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.secondary },
});
