/**
 * CompassWhySheet — "Why am I seeing this?" bottom sheet.
 *
 * Fetches the explanation from GET /api/compass/why/:recommendationId and
 * displays it with a dismiss button.
 */
import React, { useEffect, type RefObject } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Modal } from '../ui/Modal.tsx';
import { SHEET_PAD, SheetButton, SheetEnd, SheetFoot, SheetHandle, SheetHeader, sheetLook } from '../ui/SheetParts.tsx';
import { ShimmerBox } from '../ui/ShimmerBox.tsx';
import { brand, voice } from '../../theme/brand.ts';
import { space } from '../../theme/tokens.ts';
import { useMenuFocusReturn } from '../../hooks/useMenuFocusReturn.ts';
import { useCompassWhyExplanation } from '../../hooks/compass/useCompassWhyExplanation.ts';

interface Props {
  session?: import('../../services/messagingOwnerRequest.ts').MessagingOwnerRequest;
  visible:          boolean;
  recommendationId: string | null;
  onClose:          () => void;
  /** The control that opened the sheet. Keep the sheet mounted while it closes. */
  returnFocusRef?:  RefObject<View | null> | null;
}

export function CompassWhySheet({ visible, recommendationId, onClose, session, returnFocusRef }: Props) {
  const focus = useMenuFocusReturn(visible);
  const dismiss = () => { if (returnFocusRef) focus.request(returnFocusRef); onClose(); };
  const {
    explanation, factors, compassMatch, communityScore, loading, fetch, clear,
  } = useCompassWhyExplanation(session);

  useEffect(() => {
    if (visible && recommendationId) {
      fetch(recommendationId);
    } else if (!visible) {
      clear();
    }
    return clear;
  }, [visible, recommendationId, fetch, clear]);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={dismiss}
      onDismiss={focus.onDismiss}
    >
      {/* The tap-away layer keeps its touch, but is not one stop around the sheet:
          Close, the explanation and "Got it" are reached separately. The iOS
          escape gesture closes the sheet like system back does. */}
      <Pressable style={sheetLook.scrimAround} onPress={dismiss} accessible={false} onAccessibilityEscape={dismiss}>
        <View style={[sheetLook.page, styles.sheet]}>
          <SheetHandle />
          <SheetHeader title="Why am I seeing this?" onClose={dismiss} />

          {loading ? (
            <View accessible accessibilityLabel="Loading" accessibilityState={{ busy: true }} style={styles.loading}>
              <ShimmerBox width="94%" height={18} borderRadius={8} />
              <ShimmerBox width="70%" height={18} borderRadius={8} />
            </View>
          ) : (
            <ScrollView style={styles.body} contentContainerStyle={styles.words} showsVerticalScrollIndicator={false}>
              <Text style={styles.explanation}>
                {explanation ?? 'Based on your travel preferences and recent activity.'}
              </Text>

              {/* Phase 7 — two independent signals */}
              {(compassMatch != null || communityScore != null) && (
                <View style={styles.scores}>
                  {compassMatch != null && (
                    <View style={styles.score} testID="compass-match-pill">
                      <Text style={styles.scoreValue}>{compassMatch}</Text>
                      <Text style={styles.scoreLabel}>Compass Match</Text>
                    </View>
                  )}
                  {communityScore != null && (
                    <View style={styles.score} testID="community-score-pill">
                      <Text style={styles.scoreValue}>{communityScore}</Text>
                      <Text style={styles.scoreLabel}>Community Score</Text>
                    </View>
                  )}
                </View>
              )}

              {/* Phase 7 — grounded ranking factors */}
              {factors.length > 0 && (
                <View style={styles.factors}>
                  {factors.map((f) => (
                    <View key={f.key} testID={`why-factor-${f.key}`}>
                      <Text style={styles.factor}>{f.label}</Text>
                      {f.detail ? <Text style={styles.detail}>{f.detail}</Text> : null}
                    </View>
                  ))}
                </View>
              )}

              <Text style={styles.sub}>
                Tap "Show more like this" or "Show less like this" from the ⋯ menu to
                teach Compass what you prefer.
              </Text>
            </ScrollView>
          )}

          <SheetFoot><SheetButton tone="ink" label="Got it" accessibilityState={{}} onPress={dismiss} /></SheetFoot>
          <SheetEnd />
        </View>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  sheet: { maxHeight: '88%' },
  body: { flexGrow: 0, flexShrink: 1 },
  words: { paddingHorizontal: SHEET_PAD, gap: space.lg, paddingBottom: space.xs },
  loading: { paddingHorizontal: SHEET_PAD, gap: 10, paddingBottom: space.xl },
  explanation: { fontSize: 18, lineHeight: 26, letterSpacing: -0.35, color: brand.ink },
  scores: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xxl },
  score: { gap: 1 },
  scoreValue: { ...voice.code, color: brand.ink },
  scoreLabel: { fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.1, color: brand.secondary },
  factors: { gap: space.md },
  factor: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  detail: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },
  sub: { fontSize: 14, lineHeight: 20, letterSpacing: -0.1, color: brand.secondary },
});
