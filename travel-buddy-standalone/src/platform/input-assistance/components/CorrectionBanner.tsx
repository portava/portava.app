/**
 * CorrectionBanner — "Did you mean …?" / validation notice (spec §23, §27
 * "Correction banner", §46).
 *
 * Non-blocking by contract: it never prevents submission, it only offers a
 * canonical correction the user can accept or dismiss (§2 preserve user
 * control). Used for §23 cases: "Did you mean Phu Quoc?", city/country mismatch,
 * username unavailable + alternatives.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { AlertCircle, X } from 'lucide-react-native';
import { DANGER, DANGER_GROUND, choice, people } from '../../../components/ui/formKit.tsx';
import { avatar, color, space, icon as iconToken } from '../../../theme/tokens.ts';
import { brand, corner } from '../../../theme/brand.ts';

export interface CorrectionBannerProps {
  /** The message, e.g. "Did you mean Phu Quoc?" or "Username unavailable". */
  message: string;
  /** Optional accept affordance (e.g. apply the corrected spelling). */
  onAccept?: () => void;
  /** Accept button label. Default "Use this". */
  acceptLabel?: string;
  /** Dismiss the banner (keep the user's original input). */
  onDismiss?: () => void;
  /** 'warning' (default) or 'error' — non-color-only cue via the leading icon + label. */
  tone?: 'warning' | 'error'; /** Optional colour for the dismiss icon (census-media §31.13), for a banner where `mute` is below 3:1. Absent: `mute`. */ dismissColor?: string;
  testID?: string;
}

function CorrectionBannerBase({
  message,
  onAccept,
  acceptLabel = 'Use this',
  onDismiss,
  tone = 'warning', dismissColor,
  testID,
}: CorrectionBannerProps) {
  const accent = tone === 'error' ? DANGER : brand.ink;
  return (
    <View
      style={[styles.banner, tone === 'error' && styles.wrong]}
      accessibilityRole="alert"
      accessibilityLabel={message}
      testID={testID ?? 'ia-correction-banner'}
    >
      <AlertCircle size={iconToken.s22} strokeWidth={2.3} color={accent} />
      <Text style={styles.message} numberOfLines={4}>
        {message}
      </Text>
      {onAccept ? (
        <Pressable
          onPress={onAccept}
          style={({ pressed }) => [people.act, styles.accept, pressed && choice.pressed]}
          accessibilityRole="button"
          accessibilityLabel={acceptLabel}
        >
          <Text style={people.actText}>{acceptLabel}</Text>
        </Pressable>
      ) : null}
      {onDismiss ? (
        <Pressable
          onPress={onDismiss}
          style={styles.dismiss}
          accessibilityRole="button"
          accessibilityLabel="Dismiss"
          hitSlop={4}
        >
          <X size={iconToken.s20} strokeWidth={2.3} color={dismissColor ?? color.mute} />
        </Pressable>
      ) : null}
    </View>
  );
}

export const CorrectionBanner = React.memo(CorrectionBannerBase);

const styles = StyleSheet.create({
  // Wraps: with large letters the button goes under the question instead of pressing it together.
  banner: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.md, padding: 14, borderRadius: corner.tile, backgroundColor: brand.soft },
  wrong: { backgroundColor: DANGER_GROUND },
  message: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.ink, flexGrow: 1, flexShrink: 1, flexBasis: 140 },
  accept: { minWidth: 0 },
  dismiss: { width: avatar.s44, height: avatar.s44, alignItems: 'center', justifyContent: 'center', marginLeft: -space.sm },
});
