import React, { useEffect, useState } from 'react';
import { View, Animated, StyleSheet } from 'react-native';
import { brand, corner } from '../../theme/brand.ts';
import { space } from '../../theme/tokens.ts';
import { useReducedMotionSetting } from '../../features/wall/hooks/useReducedMotionSetting.ts';

/** The shape of a PlaceCard: the photograph, the name, two lines and the buttons. */
export function PlaceCardSkeleton() {
  const [opacity] = useState(() => new Animated.Value(1));
  const still = useReducedMotionSetting();

  useEffect(() => {
    if (still) { opacity.setValue(1); return; }
    const anim = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 0.55, duration: 800, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 1, duration: 800, useNativeDriver: true }),
      ]),
    );
    anim.start();
    return () => anim.stop();
  }, [opacity, still]);

  return (
    <Animated.View style={[styles.card, { opacity }]} aria-hidden>
      <View style={styles.photo} />
      <View style={[styles.line, styles.name]} />
      <View style={[styles.line, styles.long]} />
      <View style={[styles.line, styles.short]} />
      <View style={styles.buttons}><View style={[styles.button, styles.main]} /><View style={styles.button} /><View style={styles.button} /></View>
    </Animated.View>
  );
}

/** `top`: the height of what floats above the list, as for the list itself. */
export function PlaceSkeletonList({ count = 6, top = 0, strips }: { count?: number; top?: number; strips?: React.ReactNode }) {
  return (
    <View style={{ paddingTop: top + space.sm }}>
      {strips}
      <View style={styles.cards}>
        {Array.from({ length: count }).map((_, i) => (
          <PlaceCardSkeleton key={i} />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  cards: { paddingTop: 18 },
  card: { marginHorizontal: 16, marginBottom: 38 },
  photo: { height: 244, borderRadius: corner.card, backgroundColor: '#E6E7EB' },
  line: { height: 15, borderRadius: 8, marginTop: 9, marginLeft: 4, backgroundColor: '#E6E7EB' },
  name: { width: '62%', height: 24, borderRadius: 12, marginTop: 18 },
  long: { width: '84%' },
  short: { width: '48%' },
  buttons: { flexDirection: 'row', gap: 8, marginTop: 18, marginHorizontal: 4 },
  button: { flex: 1, height: 48, borderRadius: 24, backgroundColor: brand.soft },
  main: { backgroundColor: '#D9DADF' },
});
