/** Recovery sessions are acknowledged by the root link handler. An ordinary
 * sign-in never enables this form, even when it predates this screen. */
import React, { useEffect, useState, useSyncExternalStore } from 'react';
import {
  View,
  Text,
  TextInput,
  Pressable,
  ActivityIndicator,
  StyleSheet,
  useWindowDimensions,
} from 'react-native';
import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { router } from 'expo-router';
import { useAuthAnnouncement } from '../../src/hooks/useAuthAnnouncement.ts';
import { ArrowRight, Check, Eye, EyeOff, Lock } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  dismissRecovery, endRecovery, recoverySnapshot, submitRecovery, subscribeRecovery,
} from '../../src/services/passwordRecovery.ts';
import type { SceneName } from '../../src/lib/visuals/cityPhotos.ts';
import { ARRIVAL_COLUMN, PhotoHero } from '../../src/components/auth/PhotoHero.tsx';
import { RoundButton } from '../../src/components/auth/RoundButton.tsx';
import { RoundField, roundField } from '../../src/components/auth/RoundField.tsx';
import { PageClock } from '../../src/components/ui/DarkPage.tsx';
import { useHeroClock } from '../../src/components/auth/useHeroClock.ts';
import { brand } from '../../src/theme/brand.ts';
import { avatar } from '../../src/theme/tokens.ts';

const MIN_PASSWORD_LENGTH = 8;
/** How long to wait for a recovery session before showing the expiry error. */
const SESSION_TIMEOUT_MS = 5000;

/** Each step of a reset is the same page: a photograph with the headline, and below it what there is to do. */
function RecoveryPage({ scene, title, tall, children }: { scene: SceneName; title: string; /** Little to do below, so more of the photograph. */ tall?: boolean; children: React.ReactNode }) {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const clock = useHeroClock();
  return (
    <View style={styles.list}>
    <PageClock past={clock.past} />
    <FormScrollView
      style={styles.list} onScroll={clock.onScroll} scrollEventThrottle={32}
      contentContainerStyle={{ flexGrow: 1, paddingBottom: insets.bottom + 28 }}
      keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets bounces={false}
    >
      <View onLayout={clock.onHero}>
        <PhotoHero scene={scene} title={title} top={insets.top} minHeight={Math.max(280, Math.min(height * (tall ? 0.6 : 0.42), 600))} />
      </View>
      <View style={styles.body}>{children}</View>
    </FormScrollView>
    </View>
  );
}

export default function UpdatePassword() {
  const state = useSyncExternalStore(subscribeRecovery, recoverySnapshot);
  const { phase, grant } = state;
  useEffect(() => {
    if (phase === 'waiting' || (phase === 'ready' && grant)) {
      const wait = grant ? Math.max(0, grant.expiresAt - Date.now()) : SESSION_TIMEOUT_MS;
      const timer = setTimeout(() => dismissRecovery(state), wait);
      return () => clearTimeout(timer);
    }
    if (phase === 'done') {
      const timer = setTimeout(() => {
        if (recoverySnapshot() === state) router.replace('/(auth)/sign-in');
      }, 2500);
      return () => clearTimeout(timer);
    }
  }, [phase, grant, state]);

  if (phase === 'ending' || phase === 'retrySignOut' || phase === 'done') {
    return (
      <RecoveryPage tall scene="wing" title="Password updated!">
        {phase === 'retrySignOut' && grant ? (
          <RoundButton title="Retry sign out" onPress={() => endRecovery(grant)} />
        ) : (
          <View style={styles.status}>
            {phase === 'done' ? <View style={styles.done}><Check size={22} strokeWidth={3} color={brand.ink} /></View>
              : <ActivityIndicator color={brand.ink} />}
            <Text style={styles.lead}>{phase === 'done' ? 'Redirecting you to sign in…' : 'Signing out…'}</Text>
          </View>
        )}
      </RecoveryPage>
    );
  }

  if (phase === 'waiting') {
    return (
      <RecoveryPage scene="sunset" title="Set a new password">
        <View style={styles.status}>
          <ActivityIndicator color={brand.ink} />
          <Text style={styles.lead}>Verifying your reset link…</Text>
        </View>
      </RecoveryPage>
    );
  }

  if (phase === 'expired' || !grant) {
    return (
      <RecoveryPage tall scene="road" title="Link expired">
        <Text style={styles.lead}>
          Your reset link has expired. Please request a new one.
        </Text>
        <RoundButton
          title="Request a new link" icon={ArrowRight}
          onPress={() => router.replace({ pathname: '/(auth)/sign-in', params: { mode: 'forgot-password' } })}
          accessibilityLabel="Go to forgot password"
        />
        <RoundButton title="Back to sign in" look="soft" accessibilityLabel="Back to sign in" onPress={() => router.replace('/(auth)/sign-in')} />
      </RecoveryPage>
    );
  }

  return <PasswordForm key={grant.sessionId} state={state} />;
}

function PasswordForm({ state }: { state: ReturnType<typeof recoverySnapshot> }) {
  const [active, setActive] = useState<'password' | 'confirm' | null>(null);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [validation, setValidation] = useState<string | null>(null);
  const busy = state.phase === 'submitting';
  const error = validation ?? state.error;
  const { attempt, beginAttempt } = useAuthAnnouncement(error);

  async function handleUpdate() {
    if (busy || !state.grant) return;
    beginAttempt();
    if (password.length < MIN_PASSWORD_LENGTH) {
      setValidation(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (password !== confirm) {
      setValidation('Passwords do not match.');
      return;
    }
    setValidation(null);
    await submitRecovery(state.grant, password);
  }

  return (
    <RecoveryPage scene="sunset" title="Set a new password">
      <Text style={styles.lead}>
        Choose a strong password of at least {MIN_PASSWORD_LENGTH} characters.
      </Text>

      {/* New password field */}
      <RoundField label="New password" named icon={Lock} focused={active === 'password'}>
        <TextInput
          style={roundField.input}
          placeholder="New password"
          placeholderTextColor={brand.secondary}
          value={password}
          onChangeText={setPassword}
          onFocus={() => setActive('password')} onBlur={() => setActive(null)}
          secureTextEntry={!showPw}
          autoCapitalize="none"
          autoCorrect={false}
          accessibilityLabel="New password"
        />
        <Pressable
          onPress={() => setShowPw(v => !v)}
          style={styles.visibilityBtn}
          accessibilityRole="button"
          accessibilityLabel={showPw ? 'Hide password' : 'Show password'}
        >
          {showPw
            ? <EyeOff size={20} strokeWidth={2.1} color={brand.secondary} />
            : <Eye    size={20} strokeWidth={2.1} color={brand.secondary} />}
        </Pressable>
      </RoundField>

      {/* Confirm password field */}
      <RoundField label="Confirm new password" named icon={Lock} focused={active === 'confirm'}>
        <TextInput
          style={roundField.input}
          placeholder="Confirm new password"
          placeholderTextColor={brand.secondary}
          value={confirm}
          onChangeText={setConfirm}
          onFocus={() => setActive('confirm')} onBlur={() => setActive(null)}
          secureTextEntry={!showConfirm}
          autoCapitalize="none"
          autoCorrect={false}
          accessibilityLabel="Confirm new password"
        />
        <Pressable
          onPress={() => setShowConfirm(v => !v)}
          style={styles.visibilityBtn}
          accessibilityRole="button"
          accessibilityLabel={showConfirm ? 'Hide confirm password' : 'Show confirm password'}
        >
          {showConfirm
            ? <EyeOff size={20} strokeWidth={2.1} color={brand.secondary} />
            : <Eye    size={20} strokeWidth={2.1} color={brand.secondary} />}
        </Pressable>
      </RoundField>

      {error && <Text key={attempt} style={styles.errorText}
        accessibilityRole="alert" accessibilityLiveRegion="assertive">{error}</Text>}

      <RoundButton
        title="Update password" busy={busy}
        onPress={handleUpdate}
        disabled={busy}
        accessibilityState={{ busy, disabled: busy }}
        accessibilityLabel="Update password"
      />

      <RoundButton
        title="Back to sign in" look="soft"
        disabled={busy}
        onPress={() => { dismissRecovery(state); router.replace('/(auth)/sign-in'); }}
        accessibilityLabel="Back to sign in"
      />
    </RecoveryPage>
  );
}

const styles = StyleSheet.create({
  list: { flex: 1, backgroundColor: brand.paper },
  body: { width: '100%', maxWidth: ARRIVAL_COLUMN, alignSelf: 'center', paddingHorizontal: 24, paddingTop: 26, gap: 16 },
  lead: { fontSize: 18, lineHeight: 25, letterSpacing: -0.35, fontWeight: '500', color: brand.ink, flexShrink: 1 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 56 },
  done: {
    width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.orange,
  },
  visibilityBtn: { width: avatar.s48, height: avatar.s48, alignItems: 'center', justifyContent: 'center', marginRight: -14 },
  errorText: {
    color: '#A33324', fontSize: 15, fontWeight: '600', lineHeight: 21, letterSpacing: -0.2,
    backgroundColor: brand.tint, borderRadius: 18, overflow: 'hidden', paddingHorizontal: 18, paddingVertical: 14,
  },
});
