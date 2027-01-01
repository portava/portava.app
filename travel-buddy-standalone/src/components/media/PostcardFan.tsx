import React, { useEffect, useRef } from 'react';
import { Animated, Easing, Image, Platform, StyleSheet, View } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { useReducedMotionSetting } from '../../features/wall/hooks/useReducedMotionSetting.ts';
import type { SceneName } from '../../lib/visuals/cityPhotos.ts';
import { brand, TILT } from '../../theme/brand.ts';
import { CityPhoto } from '../ui/CityPhoto.tsx';

/** From left to right. Without a connection each shows the picture of its kind that came with the app. */
const CARDS: readonly { scene: SceneName; saved: number; side: -1 | 0 | 1 }[] = [
  { scene: 'coast', saved: require('../../../assets/fallbacks/landmark.webp'), side: -1 },
  { scene: 'nightlife', saved: require('../../../assets/fallbacks/nightclub.webp'), side: 1 },
  { scene: 'boat', saved: require('../../../assets/fallbacks/outdoor-adventure.webp'), side: 0 }, // last, so it lies on top
];

interface PostcardFanProps {
  /** Of the whole fan. The cards are three quarters as wide as they are tall. */
  height: number;
  /** Cards without a picture, for a page that did not arrive or has not yet. The front one carries `children`. */
  blank?: boolean;
  /** The colour behind the fan. */
  ground: 'ink' | 'paper';
  icon?: LucideIcon;
  children?: React.ReactNode;
}

/**
 * Three postcards in a hand: one straight, and one on either side at the angle of the brand. It is the only place where
 * anything leans to the left. The cards come up as one and spread, or lie spread from the start with reduced motion.
 */
export function PostcardFan({ height, blank, ground, icon: Icon, children }: PostcardFanProps) {
  const still = useReducedMotionSetting();
  const spread = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (still) { spread.setValue(1); return; }
    const deal = Animated.timing(spread, {
      toValue: 1, duration: 720, delay: 80, easing: Easing.out(Easing.back(1.4)),
      useNativeDriver: Platform.OS !== 'web', isInteraction: false,
    });
    deal.start();
    return () => deal.stop();
  }, [still, spread]);

  const tall = Math.round(height * 0.88), wide = Math.round(tall * 0.74);
  const bare = ground === 'ink' ? s.blankOnInk : s.blankOnPaper;
  return (
    <View style={[s.fan, { height }]} pointerEvents="none" aria-hidden={!children}>
      {CARDS.map(({ scene, saved, side }) => (
        <Animated.View key={scene} style={[
          s.card, blank ? bare : s.photo, blank && ground === 'paper' && side === 0 && s.frontOnPaper, { width: wide, height: tall, marginLeft: -wide / 2 },
          { transform: [
            { translateX: spread.interpolate({ inputRange: [0, 1], outputRange: [0, side * wide * 0.6] }) },
            { translateY: side ? height * 0.05 : 0 },
            { rotate: spread.interpolate({ inputRange: [0, 1], outputRange: ['0deg', `${side * TILT}deg`] }) },
          ] },
        ]}>
          {blank ? (side === 0 ? (Icon ? <Icon size={44} strokeWidth={2} color={brand.orange} /> : children) : null) : (
            <CityPhoto scene={scene} shade="none" width={wide} height={tall} style={s.picture}
              fallback={<Image source={saved} style={s.saved} resizeMode="cover" accessible={false} />} />
          )}
        </Animated.View>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  fan: { alignSelf: 'stretch' },
  card: { position: 'absolute', top: 0, left: '50%', borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  photo: {
    padding: 6, backgroundColor: brand.paper,
    shadowColor: brand.ink, shadowOpacity: 0.34, shadowRadius: 16, shadowOffset: { width: 0, height: 8 }, elevation: 8,
  },
  picture: { flex: 1, alignSelf: 'stretch', borderRadius: 15 },
  saved: { ...StyleSheet.absoluteFillObject, width: '100%', height: '100%' },
  // The edge is the ground, so that one card can be told from the next.
  blankOnInk: { backgroundColor: brand.inkLine, borderWidth: 3, borderColor: brand.ink },
  blankOnPaper: { backgroundColor: brand.line, borderWidth: 3, borderColor: brand.paper },
  frontOnPaper: { backgroundColor: brand.ink },
});
