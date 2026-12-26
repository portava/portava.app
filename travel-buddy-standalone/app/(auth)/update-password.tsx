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
} from 'react-native';
import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { router } from 'expo-router';
import { useAuthAnnouncement } from '../../src/hooks/useAuthAnnouncement.ts';
import { Lock, Eye, EyeOff, CheckCircle } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  dismissRecovery, endRecovery, recoverySnapshot, submitRecovery, subscribeRecovery,
} from '../../src/services/passwordRecovery.ts';
import { color, space, radius, typography } from '../../src/theme/tokens';

const MIN_PASSWORD_LENGTH = 8;
/** How long to wait for a recovery session before showing the expiry error. */
const SESSION_TIMEOUT_MS = 5000;

export default function UpdatePassword() {
  const insets = useSafeAreaInsets();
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
      <View style={[styles.center, { paddingTop: insets.top }]}>
        <CheckCircle size={56} color={color.success} />
        <Text style={styles.successTitle}>Password updated!</Text>
        {phase === 'retrySignOut' && grant ? (
          <Pressable accessibilityRole="button" style={styles.btn} onPress={() => endRecovery(grant)}>
            <Text style={styles.btnText}>Retry sign out</Text>
          </Pressable>
        ) : (
          <Text style={styles.successSub}>{phase === 'done' ? 'Redirecting you to sign in…' : 'Signing out…'}</Text>
        )}
      </View>
    );
  }

  if (phase === 'waiting') {
    return (
      <View style={[styles.center, { paddingTop: insets.top }]}>
        <ActivityIndicator size="large" color={color.ink} />
        <Text style={styles.checkingText}>Verifying your reset link…</Text>
      </View>
    );
  }

  if (phase === 'expired' || !grant) {
    return (
      <View style={[styles.center, { paddingTop: insets.top, paddingHorizontal: space.xl }]}>
        <Text style={styles.expiredTitle}>Link expired</Text>
        <Text style={styles.expiredBody}>
          Your reset link has expired. Please request a new one.
        </Text>
        <Pressable
          style={styles.btn}
          onPress={() => router.replace({ pathname: '/(auth)/sign-in', params: { mode: 'forgot-password' } })}
          accessibilityRole="button"
          accessibilityLabel="Go to forgot password"
        >
          <Text style={styles.btnText}>Request a new link</Text>
        </Pressable>
        <Pressable
          style={styles.cancelBtn}
          onPress={() => router.replace('/(auth)/sign-in')}
          accessibilityRole="button"
          accessibilityLabel="Back to sign in"
        >
          <Text style={styles.cancelText}>Back to sign in</Text>
        </Pressable>
      </View>
    );
  }

  return <PasswordForm key={grant.sessionId} state={state} />;
}

function PasswordForm({ state }: { state: ReturnType<typeof recoverySnapshot> }) {
  const insets = useSafeAreaInsets();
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
    <FormScrollView
      contentContainerStyle={[
        styles.root,
        { paddingTop: insets.top + space.xxl, paddingBottom: insets.bottom + space.xl },
      ]}
      keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
    >
      <Text style={styles.title}>Set a new password</Text>
      <Text style={styles.subtitle}>
        Choose a strong password of at least {MIN_PASSWORD_LENGTH} characters.
      </Text>

      {/* New password field */}
      <View style={styles.field}>
        <Lock size={16} color={color.faint} />
        <TextInput
          style={styles.input}
          placeholder="New password"
          placeholderTextColor={color.faint}
          value={password}
          onChangeText={setPassword}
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
            ? <EyeOff size={16} color={color.faint} />
            : <Eye    size={16} color={color.faint} />}
        </Pressable>
      </View>

      {/* Confirm password field */}
      <View style={styles.field}>
        <Lock size={16} color={color.faint} />
        <TextInput
          style={styles.input}
          placeholder="Confirm new password"
          placeholderTextColor={color.faint}
          value={confirm}
          onChangeText={setConfirm}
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
            ? <EyeOff size={16} color={color.faint} />
            : <Eye    size={16} color={color.faint} />}
        </Pressable>
      </View>

      {error && <Text key={attempt} style={styles.errorText}
        accessibilityRole="alert" accessibilityLiveRegion="assertive">{error}</Text>}

      <Pressable
        style={[styles.btn, busy && { opacity: 0.7 }]}
        onPress={handleUpdate}
        disabled={busy}
        accessibilityRole="button"
        accessibilityState={{ busy, disabled: busy }}
        accessibilityLabel="Update password"
      >
        {busy
          ? <ActivityIndicator color={color.onInk} />
          : <Text style={styles.btnText}>Update password</Text>}
      </Pressable>

      <Pressable
        style={styles.cancelBtn}
        disabled={busy}
        onPress={() => { dismissRecovery(state); router.replace('/(auth)/sign-in'); }}
        accessibilityRole="button"
        accessibilityLabel="Back to sign in"
      >
        <Text style={styles.cancelText}>Back to sign in</Text>
      </Pressable>
    </FormScrollView>
  );
}

const styles = StyleSheet.create({
  root: {
    flexGrow: 1,
    paddingHorizontal: space.xl,
    backgroundColor: color.paper,
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.paper,
    gap: space.md,
  },
  title: {
    ...typography.pageTitle,
    color: color.ink,
    marginBottom: space.sm,
  },
  subtitle: {
    ...typography.body,
    color: color.mute,
    marginBottom: space.xl,
  },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: color.haze,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingVertical: 2,
    marginBottom: space.md,
    gap: space.sm,
    backgroundColor: color.paperRaised,
  },
  visibilityBtn: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center', marginRight: -space.sm },
  input: {
    flex: 1,
    ...typography.body, lineHeight: undefined, minHeight: 22,
    color: color.ink,
  },
  errorText: {
    ...typography.caption,
    color: color.signal,
    marginBottom: space.md,
  },
  btn: {
    backgroundColor: color.ink,
    borderRadius: radius.md,
    paddingVertical: space.lg,
    alignItems: 'center',
    marginTop: space.sm,
    marginBottom: space.md,
    width: '100%',
  },
  btnText: {
    ...typography.button,
    color: color.onInk,
  },
  cancelBtn: {
    alignItems: 'center',
    paddingVertical: space.md,
  },
  cancelText: {
    ...typography.body,
    color: color.mute,
  },
  successTitle: {
    ...typography.pageTitle,
    color: color.ink,
    marginTop: space.md,
  },
  successSub: {
    ...typography.body,
    color: color.mute,
  },
  checkingText: {
    ...typography.body,
    color: color.mute,
    marginTop: space.sm,
  },
  expiredTitle: {
    ...typography.pageTitle,
    color: color.ink,
    marginBottom: space.sm,
    textAlign: 'center',
  },
  expiredBody: {
    ...typography.body,
    color: color.mute,
    textAlign: 'center',
    marginBottom: space.xl,
  },
});
