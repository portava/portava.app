/**
 * ClaimConfirmBar — independent agree / disagree / unsure on a live claim.
 *
 * This is the confirm half of the Structured Moment flow (POST /claims/:id/
 * confirm). It is NOT authoring: it lets a second traveler corroborate or
 * contest a claim someone else made, which is what turns a lone report into
 * consensus (or conflict). One tap per stance; the chosen stance stays
 * highlighted after it lands.
 */
import React from 'react';
import { View, Text, Pressable, ActivityIndicator, StyleSheet } from 'react-native';
import { ThumbsUp, ThumbsDown, Meh, type LucideIcon } from 'lucide-react-native';
import * as Haptics from 'expo-haptics';
import { space } from '../../theme/tokens.ts';
import { brand, corner } from '../../theme/brand.ts';
import { webState } from '../../lib/spokenOnWeb.ts';
import { CONFIRM_STANCES, type ConfirmStance } from '../../lib/intel/contracts.ts';

const META: Record<ConfirmStance, { label: string; Icon: LucideIcon }> = {
  agree: { label: 'Still true', Icon: ThumbsUp },
  disagree: { label: 'Not now', Icon: ThumbsDown },
  unsure: { label: 'Not sure', Icon: Meh },
};

export interface ClaimConfirmBarProps {
  onConfirm: (stance: ConfirmStance) => void;
  /** The stance whose write is in flight. */
  busy?: ConfirmStance | null;
  /** The stance already recorded this session (stays highlighted). */
  selected?: ConfirmStance | null;
  disabled?: boolean;
}

export function ClaimConfirmBar({ onConfirm, busy, selected, disabled }: ClaimConfirmBarProps) {
  const anyBusy = !!busy;
  return (
    <View style={styles.row}>
      {CONFIRM_STANCES.map((stance) => {
        const { label, Icon } = META[stance];
        const isBusy = busy === stance;
        const isSelected = selected === stance;
        const isDisabled = disabled || (anyBusy && !isBusy);
        return (
          <Pressable
            key={stance}
            testID={`intel-confirm-${stance}`}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ selected: isSelected, disabled: isDisabled, busy: isBusy }} {...webState({ selected: isSelected, disabled: isDisabled, busy: isBusy })}
            disabled={isDisabled}
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
              onConfirm(stance);
            }}
            style={({ pressed }) => [
              styles.btn,
              isSelected && styles.btnOn,
              pressed && !isDisabled && styles.btnPressed,
            ]}
          >
            {isBusy ? (
              <ActivityIndicator size="small" color={isSelected ? brand.paper : brand.ink} />
            ) : (
              <Icon size={26} strokeWidth={2.1} color={isSelected ? brand.paper : isDisabled ? brand.secondary : brand.ink} />
            )}
            <Text style={[styles.label, isDisabled && !isBusy && styles.labelOff, isSelected && styles.labelOn]}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: space.sm },
  btn: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.sm, minHeight: 104, paddingVertical: space.lg, paddingHorizontal: space.sm, borderRadius: corner.tile, backgroundColor: brand.soft },
  btnOn: { backgroundColor: brand.ink },
  btnPressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  label: { fontSize: 16, lineHeight: 21, fontWeight: '800', letterSpacing: -0.3, textAlign: 'center', color: brand.ink },
  labelOff: { color: brand.secondary },
  labelOn: { color: brand.paper },
});
