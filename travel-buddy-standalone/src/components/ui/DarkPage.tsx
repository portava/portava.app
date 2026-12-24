import React, { useState } from 'react';
import { ScrollView, View, type ScrollViewProps } from 'react-native';
import { SafeAreaView, useSafeAreaInsets, type SafeAreaViewProps } from 'react-native-safe-area-context';
import { FrontStatusBar } from './FrontStatusBar.tsx';
import { color } from '../../theme/tokens.ts';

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
 * dark once the photo has scrolled away. */
export function PhotoScroll({ photoHeight, ...scroll }: ScrollViewProps & { photoHeight: number }) {
  const { top } = useSafeAreaInsets();
  const [gone, setGone] = useState(false);
  return (
    <>
      <FrontStatusBar style={gone ? 'dark' : 'light'} />
      <ScrollView {...scroll} scrollEventThrottle={100} onScroll={(e) => setGone(e.nativeEvent.contentOffset.y > photoHeight - top)} />
    </>
  );
}
