import React, { useState, useRef } from 'react';
import { View, Text, TextInput, Pressable, Alert, Platform, StyleSheet, type TextInputProps } from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { Eye, EyeOff } from 'lucide-react-native';
import { SaveBar, SettingsScreen, SettingsSection, fieldBox } from '../../src/components/settings/SettingsUI.tsx';
import { changePassword } from '../../src/services/auth';
import { brand } from '../../src/theme/brand.ts';
import { space, avatar } from '../../src/theme/tokens'; import { errorCopy } from '../../src/lib/errorCopy';

export default function ChangePassword() {
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [saving, setSaving] = useState(false);

  const saveLockRef = useRef(false);

  const isValid =
    newPassword.length >= 8 &&
    confirmPassword.length >= 8 &&
    newPassword === confirmPassword;

  async function handleSave() {
    if (!isValid || saveLockRef.current) return;
    saveLockRef.current = true;
    setSaving(true);
    try {
      if (newPassword !== confirmPassword) {
        Alert.alert('Passwords do not match', 'Please make sure both passwords are identical.');
        return;
      }
      const result = await changePassword(newPassword);
      if (result.error) {
        Alert.alert('Could not update password', errorCopy(result.error, 'Your password was not changed. Please try again.'));
        return;
      }
      Alert.alert('Password updated', 'Your password has been changed successfully.', [
        { text: 'OK', onPress: () => router.back() },
      ]);
    } finally {
      saveLockRef.current = false;
      setSaving(false);
    }
  }

  return (
    <SettingsScreen
      title="Change Password"
      subtitle="Choose a new password with at least 8 characters."
      backLabel="Back"
      onBack={() => returnToPreviousScreen('/settings')}
    >
      <View style={styles.form}>
        <SettingsSection>
          <View style={styles.fields}>
            <View style={styles.fieldGroup}>
              <Text style={styles.label}>New password</Text>
              <PasswordInput
                accessibilityLabel="New password"
                value={newPassword}
                onChangeText={setNewPassword}
                placeholder="At least 8 characters"
                shown={showNew}
                onToggle={() => setShowNew((v) => !v)}
                toggleLabel={showNew ? 'Hide new password' : 'Show new password'}
                returnKeyType="next"
              />
            </View>

            <View style={styles.fieldGroup}>
              <Text style={styles.label}>Confirm new password</Text>
              <PasswordInput
                accessibilityLabel="Confirm new password"
                value={confirmPassword}
                onChangeText={setConfirmPassword}
                placeholder="Repeat your new password"
                shown={showConfirm}
                onToggle={() => setShowConfirm((v) => !v)}
                toggleLabel={showConfirm ? 'Hide password confirmation' : 'Show password confirmation'}
                returnKeyType="done"
                onSubmitEditing={handleSave}
              />
              {confirmPassword.length > 0 && newPassword !== confirmPassword && (
                <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.mismatch}>Passwords do not match</Text>
              )}
            </View>
          </View>
        </SettingsSection>
        <SaveBar state={saving ? 'saving' : 'idle'} label="Save password" onPress={handleSave} disabled={!isValid || saving} />
      </View>
    </SettingsScreen>
  );
}

function PasswordInput({ shown, onToggle, toggleLabel, ...input }: TextInputProps & {
  shown: boolean; onToggle: () => void; toggleLabel: string;
}) {
  const [focused, setFocused] = useState(false);
  const Sign = shown ? EyeOff : Eye;
  return (
    <View style={[styles.inputRow, focused && styles.inputRowOn]}>
      <TextInput
        {...input}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={[styles.input, OWN_RING]}
        placeholderTextColor={brand.secondary}
        secureTextEntry={!shown}
        autoCapitalize="none"
        autoCorrect={false}
      />
      <Pressable accessibilityRole="button" accessibilityLabel={toggleLabel} onPress={onToggle} style={styles.eyeBtn}>
        <Sign size={21} color={brand.ink} strokeWidth={2.2} />
      </Pressable>
    </View>
  );
}

/** The box around the field shows the focus; a browser would draw its own square ring inside it. */
const OWN_RING = Platform.OS === 'web' ? { outlineStyle: 'none' } as object : null;

/** Red words on the soft panel, 6:1. */
const DANGER = '#B3261E';

const styles = StyleSheet.create({
  form: { gap: space.lg },
  fields: { padding: space.lg, gap: space.xl },
  fieldGroup: { gap: space.sm },
  label: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  inputRow: { ...StyleSheet.flatten(fieldBox), flexDirection: 'row', alignItems: 'center', borderWidth: 2, paddingVertical: 0, paddingRight: 4 },
  inputRowOn: { borderColor: brand.ink },
  input: { flex: 1, minWidth: 0, minHeight: 48, fontSize: 16, color: brand.ink, paddingVertical: space.md },
  eyeBtn: { width: avatar.s44, height: avatar.s44, alignItems: 'center', justifyContent: 'center' },
  mismatch: { fontSize: 14, lineHeight: 19, fontWeight: '600', color: DANGER },
});
