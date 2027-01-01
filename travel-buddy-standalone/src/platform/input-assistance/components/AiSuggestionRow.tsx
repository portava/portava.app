/**
 * AiSuggestionRow — an OPT-IN, provenance-marked AI writing proposal
 * (spec §22, §8, §2).
 *
 * Renders one `ai_suggestion` (`source:'ai'`) row as a TAP-TO-INSERT proposal:
 * the whole row is a button that, on press, hands the suggestion to `onInsert`
 * so the CONSUMER places `replacementText` into an EDITABLE field. This row
 * NEVER inserts on its own and NEVER submits — it is a proposal the user accepts
 * with a tap and can then edit. It is clearly marked as AI (a "Wand" glyph + an
 * "AI" provenance pill + an "AI-suggested" reason) so it can never be mistaken
 * for a canonical suggestion, and it carries a dismiss control (§22 dismissible).
 *
 * Placement makes it SECONDARY (§2/§9): consumers render it BELOW canonical
 * suggestions. Accessible as a button whose hint states it inserts editable text.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { Wand2, CornerDownLeft, X } from 'lucide-react-native';
import type { InputSuggestion } from '../types/inputSuggestion.ts';
import { rowLook } from './rowLook.ts';
import { avatar, space, icon as iconToken } from '../../../theme/tokens.ts';
import { webName } from '../../../lib/spokenOnWeb.ts';
import { brand, corner } from '../../../theme/brand.ts';

export interface AiSuggestionRowProps {
  suggestion: InputSuggestion;
  /** User TAPPED to accept — the consumer inserts the text into the editable field (§22). */
  onInsert: (s: InputSuggestion) => void;
  /** User dismissed the proposal. Optional — when omitted, no dismiss control shows. */
  onDismiss?: (s: InputSuggestion) => void;
  active?: boolean;
  testID?: string;
}

const INSERTS = 'Inserts this editable text into the field. You can change it before sending; nothing is sent automatically.';

function AiSuggestionRowBase({ suggestion, onInsert, onDismiss, active, testID }: AiSuggestionRowProps) {
  const text = suggestion.label ?? suggestion.replacementText ?? '';
  const reason = suggestion.reason ?? 'AI-suggested draft';

  return (
    <View style={[styles.row, active && styles.rowActive]}>
      <Pressable
        onPress={() => onInsert(suggestion)}
        style={({ pressed }) => [styles.main, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel={`AI suggestion: ${text}`} accessibilityValue={{ text: reason }} {...webName(`AI suggestion: ${text}`, `${reason}. ${INSERTS}`)}
        accessibilityHint={INSERTS}
        accessibilityState={{ selected: !!active }}
        testID={testID ?? `ia-ai-row-${suggestion.id}`}
      >
        <View style={rowLook.body}>
          <View style={styles.tagLine}>
            <View style={styles.aiPill}>
              <Wand2 size={iconToken.s14} strokeWidth={2.4} color={brand.onInk} />
              <Text style={styles.aiPillText}>AI</Text>
            </View>
            <Text style={styles.reason} numberOfLines={1}>
              {reason}
            </Text>
          </View>
          <Text style={styles.text} numberOfLines={3}>
            {text}
          </Text>
          <View style={styles.insertHint}>
            <CornerDownLeft size={iconToken.s16} strokeWidth={2.4} color={brand.ink} />
            <Text style={styles.insertHintText}>Tap to insert, then edit</Text>
          </View>
        </View>
      </Pressable>

      {onDismiss ? (
        <Pressable
          onPress={() => onDismiss(suggestion)}
          style={styles.dismiss}
          accessibilityRole="button"
          accessibilityLabel="Dismiss AI suggestion"
          hitSlop={4}
          testID={`ia-ai-dismiss-${suggestion.id}`}
        >
          <X size={iconToken.s20} strokeWidth={2.3} color={brand.ink} />
        </Pressable>
      ) : null}
    </View>
  );
}

export const AiSuggestionRow = React.memo(AiSuggestionRowBase);

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', borderRadius: corner.tile, backgroundColor: brand.soft, borderWidth: 2, borderColor: brand.soft },
  rowActive: { borderColor: brand.ink },
  main: { flex: 1, padding: space.lg },
  pressed: { opacity: 0.7 },
  tagLine: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.sm },
  aiPill: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999, backgroundColor: brand.ink },
  aiPillText: { fontSize: 13, lineHeight: 17, fontWeight: '800', color: brand.paper },
  reason: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1, color: brand.secondary, flexShrink: 1 },
  text: { fontSize: 17, lineHeight: 24, letterSpacing: -0.3, color: brand.ink },
  insertHint: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: space.md },
  insertHintText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.2, color: brand.ink, flexShrink: 1 },
  dismiss: { width: avatar.s44, height: avatar.s44, alignItems: 'center', justifyContent: 'center' },
});
