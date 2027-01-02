import React, { createContext, useContext, useState } from 'react';
import { ScrollView, StyleSheet, View, type LayoutChangeEvent, type ScrollViewProps } from 'react-native';
import { SafeAreaView, useSafeAreaInsets, type SafeAreaViewProps } from 'react-native-safe-area-context';
import { FrontStatusBar } from './FrontStatusBar.tsx';
import { color } from '../../theme/tokens.ts'; import { brand } from '../../theme/brand.ts';

/** A page on a dark ground: the space around its content, and a light clock above it while the page is in front. */
export function DarkPage({ children, ...area }: SafeAreaViewProps) {
  return <SafeAreaView {...area}><FrontStatusBar style="light" />{children}</SafeAreaView>;
}

/** For a page whose dark header scrolls away with the rest: under the clock the dark ground stays, and the clock light.
 * It goes after the scrolling part, so that it lies on top. */
export function DarkTop() {
  const { top } = useSafeAreaInsets();
  return (
    <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, height: top, backgroundColor: color.ink }}>
      <FrontStatusBar style="light" />
    </View>
  );
}

/** The scrolling part of a page that begins with a tall photo: the clock is light while the photo lies under it, and
 * dark once the photo has scrolled away. The photo says itself how tall it is (`PhotoTop`), or the page does. */
export function PhotoScroll({ photoHeight, onScroll, ...scroll }: ScrollViewProps & { photoHeight?: number }) {
  const { top } = useSafeAreaInsets();
  const [gone, setGone] = useState(false), [measured, setMeasured] = useState(0);
  const height = photoHeight ?? measured;
  return (
    <PhotoEnd.Provider value={setMeasured}>
      <PageClock past={gone} />
      <ScrollView scrollEventThrottle={32} {...scroll} onScroll={(e) => { onScroll?.(e); setGone(height > 0 && e.nativeEvent.contentOffset.y > height - top); }} />
    </PhotoEnd.Provider>
  );
}

const PhotoEnd = createContext<((height: number) => void) | null>(null);

/** Goes into the photo a page begins with: the light clock over it, or, inside a `PhotoScroll`, the place where the photo ends. */
export function PhotoTop() {
  const say = useContext(PhotoEnd);
  if (!say) return <FrontStatusBar style="light" />;
  return <View style={[StyleSheet.absoluteFill, { pointerEvents: 'none' }]} onLayout={(e: LayoutChangeEvent) => say(e.nativeEvent.layout.height)} />;
}

/**
 * The clock over a page that begins with a photograph: light on the photograph, dark once it has gone up. From then on
 * the page keeps its own ground behind the clock, so that no words run into it. It may stand before or after the
 * scrolling part, but beside it and not inside: there it would scroll away.
 */
export function PageClock({ past, over = 'light' }: { past: boolean; over?: 'light' | 'dark' }) {
  const { top } = useSafeAreaInsets();
  return (
    <>
      <FrontStatusBar style={past ? 'dark' : over} />
      {past ? <View testID="clock-ground" style={{ pointerEvents: 'none', position: 'absolute', top: 0, left: 0, right: 0, zIndex: 3, height: top, backgroundColor: brand.paper }} /> : null}
    </>
  );
}
