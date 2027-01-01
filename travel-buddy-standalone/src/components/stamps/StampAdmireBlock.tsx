/**
 * StampAdmireBlock — admire toggle + count for stamp detail surfaces.
 *
 * When getAdmirers returns null (feature flag off / unconfigured),
 * the block renders nothing — zero visual change for viewers on those paths.
 *
 * Owner view: count label only (no button). Count is pressable to open the
 *   admirers sheet when count > 0.
 * Viewer view: sparkle button + count. Tapping toggles optimistically and
 *   reverts on API failure.
 *
 * Reduced-motion: press-scale animation is skipped when useReducedMotion() is true.
 */
import React, { useEffect, useState, useRef, useCallback } from 'react';
import {
  View, Text, Pressable, Animated, StyleSheet, ActivityIndicator,
} from 'react-native';
import { notDone } from '../../lib/notDone.ts';
import { useReducedMotion } from 'react-native-reanimated';
import { ChevronRight, Sparkles } from 'lucide-react-native';
import { brand, voice } from '../../theme/brand.ts';
import {
  getAdmirers,
  admireStamp,
  unadmireStamp,
} from '../../services/stampAdmire.ts';
import type { StampAdmirer } from '../../services/stampAdmire.ts';
import { StampAdmirersSheet } from './StampAdmirersSheet.tsx';

interface Props {
  userStampId: string;
  isOwner: boolean;
}

interface AdmireState {
  count: number;
  admiredByMe: boolean;
  admirers: StampAdmirer[];
}

export function StampAdmireBlock({ userStampId, isOwner }: Props) {
  const [data, setData] = useState<AdmireState | null>(null);
  const [loading, setLoading] = useState(true);
  const [toggling, setToggling] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const reducedMotion = useReducedMotion();
  const scale = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    let alive = true;
    setLoading(true);
    getAdmirers(userStampId).then((res) => {
      if (!alive) return;
      setLoading(false);
      if (res === null) {
        setData(null);
      } else {
        setData({ count: res.count, admiredByMe: res.admiredByMe, admirers: res.admirers });
      }
    }).catch(() => {
      if (alive) { setLoading(false); setData(null); }
    });
    return () => { alive = false; };
  }, [userStampId]);

  const animatePress = useCallback(() => {
    if (reducedMotion) return;
    Animated.sequence([
      Animated.timing(scale, { toValue: 0.82, duration: 80, useNativeDriver: true }),
      Animated.spring(scale, { toValue: 1, useNativeDriver: true }),
    ]).start();
  }, [reducedMotion, scale]);

  const handleToggle = useCallback(async () => {
    if (!data || toggling) return;
    animatePress();
    const wasAdmired = data.admiredByMe;
    const prevCount = data.count;
    // Optimistic update
    setData((prev) =>
      prev
        ? { ...prev, admiredByMe: !wasAdmired, count: wasAdmired ? prev.count - 1 : prev.count + 1 }
        : prev,
    );
    setToggling(true);
    const ok = wasAdmired
      ? await unadmireStamp(userStampId)
      : await admireStamp(userStampId);
    setToggling(false);
    if (!ok) {
      // Revert
      notDone(wasAdmired ? 'take this back' : 'admire this stamp');
      setData((prev) =>
        prev
          ? { ...prev, admiredByMe: wasAdmired, count: prevCount }
          : prev,
      );
    }
  }, [data, toggling, userStampId, animatePress]);

  // Still loading or feature off
  if (loading) return null;
  if (!data) return null;

  const { count, admiredByMe, admirers } = data;

  // Owner: show count-only (pressable) when count > 0, nothing when 0
  if (isOwner) {
    if (count === 0) return null;
    return (
      <View style={styles.wrap}>
        <Pressable accessibilityRole="button"
          style={({ pressed }) => [styles.countOnlyBtn, pressed && styles.pressed]}
          onPress={() => setSheetOpen(true)}
          accessibilityLabel={`${count} admirer${count === 1 ? '' : 's'}`}
        >
          <Sparkles size={24} color={brand.strong} strokeWidth={2.2} />
          <Text style={styles.count}>{count}</Text>
          <Text style={styles.countWord}>{count === 1 ? 'admirer' : 'admirers'}</Text>
          <ChevronRight size={22} color={brand.secondary} strokeWidth={2.2} />
        </Pressable>
        <StampAdmirersSheet
          visible={sheetOpen}
          admirers={admirers}
          onClose={() => setSheetOpen(false)}
        />
      </View>
    );
  }

  // Non-owner view: admire button + count
  return (
    <View style={styles.wrap}>
      <View style={styles.row}>
        {/* Admire button */}
        <Animated.View style={{ transform: [{ scale }] }}>
          <Pressable accessibilityRole="button" accessibilityState={{ selected: admiredByMe, busy: toggling }} aria-pressed={admiredByMe}
            style={({ pressed }) => [styles.admireBtn, admiredByMe && styles.admireBtnActive, pressed && styles.pressed]}
            onPress={handleToggle}
            disabled={toggling}
            accessibilityLabel={admiredByMe ? 'Remove admire' : 'Admire this stamp'}
          >
            {toggling ? (
              <ActivityIndicator size="small" color={admiredByMe ? brand.accent : brand.ink} />
            ) : (
              <Sparkles
                size={20}
                strokeWidth={2.3}
                color={admiredByMe ? brand.accent : brand.ink}
              />
            )}
            <Text style={[styles.admireBtnText, admiredByMe && styles.admireBtnTextActive]}>
              {admiredByMe ? 'Admired' : 'Admire'}
            </Text>
          </Pressable>
        </Animated.View>

        {/* Count — pressable to open admirers sheet when > 0 */}
        {count > 0 && (
          <Pressable accessibilityRole="button"
            style={({ pressed }) => [styles.countBtn, pressed && styles.pressed]}
            onPress={() => setSheetOpen(true)}
            accessibilityLabel={`${count} admirer${count === 1 ? '' : 's'}`}
          >
            <Text style={styles.count}>{count}</Text>
            <Text style={styles.countWord}>{count === 1 ? 'admirer' : 'admirers'}</Text>
          </Pressable>
        )}
      </View>

      <StampAdmirersSheet
        visible={sheetOpen}
        admirers={admirers}
        onClose={() => setSheetOpen(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { width: '100%', alignItems: 'flex-start' },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 },
  admireBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 54, paddingVertical: 13, paddingHorizontal: 22,
    borderRadius: 27, backgroundColor: brand.soft,
  },
  admireBtnActive: { backgroundColor: brand.ink },
  admireBtnText: { ...voice.button, color: brand.ink },
  admireBtnTextActive: { color: brand.paper },
  countBtn: { flexDirection: 'row', alignItems: 'baseline', gap: 6, minHeight: 44, paddingHorizontal: 10, paddingVertical: 8 },
  /** One's own stamp: who admired it is a row to open. */
  countOnlyBtn: { alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 64 },
  count: { ...voice.section, color: brand.ink, fontVariant: ['tabular-nums'] },
  countWord: { flexShrink: 1, flexGrow: 1, fontSize: 18, lineHeight: 23, fontWeight: '700', letterSpacing: -0.45, color: brand.ink },
  pressed: { opacity: 0.86, transform: [{ scale: 0.975 }] },
});
