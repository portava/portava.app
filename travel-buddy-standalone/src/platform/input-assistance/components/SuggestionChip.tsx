/**
 * SuggestionChip — an inline chip for free-text completions and query
 * continuations (spec §27 "Inline chips", §56 compass continuation).
 *
 * Used for the light-touch suggestions that sit inline (e.g. "sky nightlife",
 * "Where should I go tonight?") rather than as full rows. Accessible button.
 */
import React from 'react';
import { Text, Pressable, View } from 'react-native';
import { choice } from '../../../components/ui/formKit.tsx';

export interface SuggestionChipProps {
  label: string;
  onPress: () => void;
  active?: boolean;
  /** Optional leading glyph node. */
  icon?: React.ReactNode;
  testID?: string;
}

function SuggestionChipBase({ label, onPress, active, icon, testID }: SuggestionChipProps) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [choice.chip, active && choice.on, pressed && choice.pressed]}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: !!active }}
      testID={testID}
    >
      {icon ? <View>{icon}</View> : null}
      <Text style={[choice.text, active && choice.textOn]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

export const SuggestionChip = React.memo(SuggestionChipBase);
