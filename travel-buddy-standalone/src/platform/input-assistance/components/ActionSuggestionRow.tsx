/**
 * ActionSuggestionRow — a suggestion that produces an ACTION, not text
 * (spec §21, §43, §54). e.g. "Share meeting point", "Add Bangkok to my trip".
 *
 * Every action routes through the canonical SuggestionAction contract; the
 * actual dispatch + authorization (§47 "same authorization gate as the target
 * action") is the consumer's responsibility — this row only presents the action
 * and invokes `onAction` with the suggestion. Accessible as a button.
 */
import React from 'react';
import { View, Text, Pressable } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import type { InputSuggestion } from '../types/inputSuggestion.ts';
import { AssistanceTypeIcon } from './entityIcon.tsx';
import { rowLook } from './rowLook.ts';
import { webName } from '../../../lib/spokenOnWeb.ts';
import { icon as iconToken } from '../../../theme/tokens.ts';
import { brand } from '../../../theme/brand.ts';

export interface ActionSuggestionRowProps {
  suggestion: InputSuggestion;
  onAction: (s: InputSuggestion) => void;
  active?: boolean;
  testID?: string;
}

function ActionSuggestionRowBase({ suggestion, onAction, active, testID }: ActionSuggestionRowProps) {
  return (
    <Pressable
      onPress={() => onAction(suggestion)}
      style={({ pressed }) => [rowLook.row, (active || pressed) && rowLook.rowActive]}
      accessibilityRole="button"
      accessibilityLabel={suggestion.label}
      accessibilityHint={suggestion.subtitle ?? suggestion.reason ?? undefined} {...webName(suggestion.label ?? undefined, suggestion.subtitle ?? suggestion.reason)}
      accessibilityState={{ selected: !!active }}
      testID={testID ?? `ia-action-row-${suggestion.id}`}
    >
      <View style={rowLook.leading}>
        <AssistanceTypeIcon assistanceType="action" tint={brand.orange} />
      </View>
      <View style={rowLook.body}>
        <Text style={rowLook.title} numberOfLines={1}>
          {suggestion.label}
        </Text>
        {suggestion.subtitle ? (
          <Text style={rowLook.subtitle} numberOfLines={1}>
            {suggestion.subtitle}
          </Text>
        ) : null}
      </View>
      <ChevronRight size={iconToken.s22} strokeWidth={2.3} color={brand.ink} />
    </Pressable>
  );
}

export const ActionSuggestionRow = React.memo(ActionSuggestionRowBase);
