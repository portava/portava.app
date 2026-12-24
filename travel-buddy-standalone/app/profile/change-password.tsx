import React, { useState, useRef } from 'react';
import {
  View, Text, TextInput, Pressable, ScrollView,
  ActivityIndicator, Alert, StyleSheet,
} from 'react-native';
import { KeyboardSafeScrollView } from '../../src/components/ui/KeyboardSafeView'; import { ltrInput } from '../../src/i18n/direction';
import { router } from 'expo-router';
import { Eye, EyeOff } from 'lucide-react-native'; import { ArrowLeft } from '../../src/components/icons/directional';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { changePassword } from '../../src/services/auth';
import { color, space, radius } from '../../src/theme/tokens'; import { errorCopy } from '../../src/lib/errorCopy'; import { tr } from '../../src/i18n/index.ts';

export default function ChangePassword() {
  const insets = useSafeAreaInsets();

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
        Alert.alert(tr('auth.passwordsDoNotMatch2'), tr('auth.pleaseMakeSureBothPasswordsIdentical'));
        return;
      }
      const result = await changePassword(newPassword);
      if (result.error) {
        Alert.alert(tr('auth.couldNotUpdatePassword'), errorCopy(result.error, tr('auth.yourPasswordNotChangedPleaseTryAgain')));
        return;
      }
      Alert.alert(tr('auth.passwordUpdated2'), tr('auth.yourPasswordHasBeenChangedSuccessfully'), [
        { text: tr('common.ok'), onPress: () => router.back() },
      ]);
    } finally {
      saveLockRef.current = false;
      setSaving(false);
    }
  }

  return (
    <KeyboardSafeScrollView style={{ backgroundColor: color.paper }}>
      <View style={[styles.header, { paddingTop: insets.top + space.sm }]}>
        <Pressable
          style={({ pressed }) => [styles.back, pressed && { opacity: 0.6 }]}
          accessibilityRole="button"
          accessibilityLabel={tr('common.back')}
          onPress={() => router.back()}
          hitSlop={12}
        >
          <ArrowLeft size={22} color={color.ink} />
        </Pressable>
        <Text style={styles.title}>{tr('auth.changePassword')}</Text>
        <Pressable
          style={[styles.saveBtn, (!isValid || saving) && styles.saveBtnDisabled]}
          accessibilityRole="button"
          accessibilityLabel={tr('auth.savePassword')}
          accessibilityState={{ busy: saving, disabled: !isValid || saving }}
          onPress={handleSave}
          disabled={!isValid || saving}
        >
          {saving ? (
            <ActivityIndicator size="small" color={color.onInk} />
          ) : (
            <Text style={[styles.saveText, (!isValid || saving) && styles.saveTextDisabled]}>{tr('common.save')}</Text>
          )}
        </Pressable>
      </View>

      <ScrollView
        contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + space.xxxl }]}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.hint}>
          {tr('auth.chooseNewPasswordLeast8Characters')}
        </Text>

        <View style={styles.fieldGroup}>
          <Text style={styles.label}>{tr('auth.newPassword')}</Text>
          <View style={styles.inputRow}>
            <TextInput
              style={[styles.input, ltrInput()]}
              accessibilityLabel={tr('auth.newPassword')}
              value={newPassword}
              onChangeText={setNewPassword}
              placeholder={tr('auth.atLeast8Characters')}
              placeholderTextColor={color.faint}
              secureTextEntry={!showNew}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="next"
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={showNew ? tr('auth.hideNewPassword') : tr('auth.showNewPassword')}
              onPress={() => setShowNew((v) => !v)}
              hitSlop={8}
              style={styles.eyeBtn}
            >
              {showNew ? (
                <EyeOff size={18} color={color.mute} />
              ) : (
                <Eye size={18} color={color.mute} />
              )}
            </Pressable>
          </View>
        </View>

        <View style={styles.fieldGroup}>
          <Text style={styles.label}>{tr('auth.confirmNewPassword')}</Text>
          <View style={styles.inputRow}>
            <TextInput
              style={[styles.input, ltrInput()]}
              accessibilityLabel={tr('auth.confirmNewPassword')}
              value={confirmPassword}
              onChangeText={setConfirmPassword}
              placeholder={tr('auth.repeatYourNewPassword')}
              placeholderTextColor={color.faint}
              secureTextEntry={!showConfirm}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="done"
              onSubmitEditing={handleSave}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={showConfirm ? tr('auth.hidePasswordConfirmation') : tr('auth.showPasswordConfirmation')}
              onPress={() => setShowConfirm((v) => !v)}
              hitSlop={8}
              style={styles.eyeBtn}
            >
              {showConfirm ? (
                <EyeOff size={18} color={color.mute} />
              ) : (
                <Eye size={18} color={color.mute} />
              )}
            </Pressable>
          </View>
          {confirmPassword.length > 0 && newPassword !== confirmPassword && (
            <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.mismatch}>{tr('auth.passwordsDoNotMatch2')}</Text>
          )}
        </View>
      </ScrollView>
    </KeyboardSafeScrollView>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.md,
    paddingBottom: space.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.haze,
    backgroundColor: color.paper,
  },
  back: {
    padding: space.xs,
    marginEnd: space.sm,
  },
  title: {
    flex: 1,
    fontSize: 18,
    fontWeight: '600',
    color: color.ink,
  },
  saveBtn: {
    paddingHorizontal: space.md,
    paddingVertical: space.xs,
    backgroundColor: color.signal,
    borderRadius: radius.pill,
    minWidth: 56,
    alignItems: 'center',
  },
  saveBtnDisabled: {
    backgroundColor: color.faint,
  },
  saveText: {
    fontSize: 14,
    fontWeight: '600',
    color: color.onInk,
  },
  saveTextDisabled: {
    color: color.mute,
  },
  body: {
    padding: space.lg,
    gap: space.xl,
  },
  hint: {
    fontSize: 13,
    color: color.mute,
    lineHeight: 20,
  },
  fieldGroup: {
    gap: space.xs,
  },
  label: {
    fontSize: 14,
    fontWeight: '500',
    color: color.ink,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: color.haze,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    backgroundColor: color.paperRaised,
  },
  input: {
    flex: 1,
    fontSize: 15,
    color: color.ink,
    paddingVertical: space.sm,
  },
  eyeBtn: {
    padding: space.xs,
  },
  mismatch: {
    fontSize: 12,
    color: color.signal,
  },
});
