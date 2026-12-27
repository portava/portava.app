/**
 * CompassWhySheet — "Why am I seeing this?" bottom sheet.
 *
 * Fetches the explanation from GET /api/compass/why/:recommendationId and
 * displays it with a dismiss button.
 */
import React, { useEffect, type RefObject } from 'react';
import {
  View, Text, Pressable, StyleSheet, ActivityIndicator,
} from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import { Sparkles, X } from 'lucide-react-native';
import { color, space, radius, type as t, dot} from '../../theme/tokens.ts';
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
      <Pressable style={styles.backdrop} onPress={dismiss} accessible={false} onAccessibilityEscape={dismiss}>
        <View style={styles.sheet}>
          <View style={styles.handle} />

          {/* Header */}
          <View style={styles.header}>
            <View style={styles.headerLeft}>
              <Sparkles size={18} color={color.signal} />
              <Text style={styles.title}>Why am I seeing this?</Text>
            </View>
            {/* 4 points of padding, taken back by the margin, bring the target
                to 44 without moving the X or the header. */}
            <Pressable style={styles.closeBtn} onPress={dismiss} hitSlop={8} accessibilityRole="button" accessibilityLabel="Close">
              <X size={20} color={color.mute} />
            </Pressable>
          </View>

          {/* Body */}
          {loading ? (
            <View style={styles.loadingWrap}>
              <ActivityIndicator size="small" color={color.signal} />
            </View>
          ) : (
            <View style={styles.body}>
              <Text style={styles.explanation}>
                {explanation ?? 'Based on your travel preferences and recent activity.'}
              </Text>

              {/* Phase 7 — two independent signals */}
              {(compassMatch != null || communityScore != null) && (
                <View style={styles.scoresRow}>
                  {compassMatch != null && (
                    <View style={styles.scorePill} testID="compass-match-pill">
                      <Text style={styles.scoreValue}>{compassMatch}</Text>
                      <Text style={styles.scoreLabel}>Compass Match</Text>
                    </View>
                  )}
                  {communityScore != null && (
                    <View style={styles.scorePill} testID="community-score-pill">
                      <Text style={styles.scoreValue}>{communityScore}</Text>
                      <Text style={styles.scoreLabel}>Community Score</Text>
                    </View>
                  )}
                </View>
              )}

              {/* Phase 7 — grounded ranking factors */}
              {factors.length > 0 && (
                <View style={styles.factorList}>
                  {factors.map((f) => (
                    <View key={f.key} style={styles.factorRow} testID={`why-factor-${f.key}`}>
                      <View style={styles.factorDot} />
                      <Text style={styles.factorText}>
                        {f.label}
                        {f.detail ? ` — ${f.detail}` : ''}
                      </Text>
                    </View>
                  ))}
                </View>
              )}

              <Text style={styles.sub}>
                Tap "Show more like this" or "Show less like this" from the ⋯ menu to
                teach Compass what you prefer.
              </Text>
            </View>
          )}

          <Pressable style={styles.dismissBtn} onPress={dismiss} accessibilityRole="button">
            <Text style={styles.dismissText}>Got it</Text>
          </Pressable>
        </View>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: color.paper,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: space.lg,
    paddingBottom: 36,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: color.haze,
    alignSelf: 'center',
    marginTop: space.md,
    marginBottom: space.lg,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: space.lg,
  },
  closeBtn: {
    padding: 4,
    margin: -4,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
  },
  title: {
    ...t.bodyStrong,
    color: color.ink,
    fontSize: 16,
  },
  loadingWrap: {
    paddingVertical: space.xxl,
    alignItems: 'center',
  },
  body: {
    gap: space.md,
    marginBottom: space.xl,
  },
  explanation: {
    ...t.body,
    color: color.ink,
    lineHeight: 22,
  },
  sub: {
    ...t.small,
    color: color.mute,
    lineHeight: 18,
  },
  scoresRow: {
    flexDirection: 'row',
    gap: space.sm,
  },
  scorePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: color.haze,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingVertical: 8,
  },
  scoreValue: {
    ...t.bodyStrong,
    color: color.signal,
    fontSize: 15,
  },
  scoreLabel: {
    ...t.small,
    color: color.ink,
  },
  factorList: {
    gap: 6,
  },
  factorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
  },
  factorDot: {
    width: dot.s5,
    height: dot.s5,
    borderRadius: dot.s5 / 2,
    backgroundColor: color.signal,
  },
  factorText: {
    ...t.small,
    color: color.ink,
    lineHeight: 18,
    flex: 1,
  },
  dismissBtn: {
    backgroundColor: color.signal,
    borderRadius: radius.md,
    paddingVertical: 14,
    alignItems: 'center',
  },
  dismissText: {
    ...t.bodyStrong,
    color: '#fff',
    fontSize: 15,
  },
});
