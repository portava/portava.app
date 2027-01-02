import React, { useCallback, useRef, useState } from 'react';
import { StyleSheet, View, useWindowDimensions, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { brand, corner, fitDisplay, displayWidth } from '../../theme/brand.ts';
import type { SceneName } from '../../lib/visuals/cityPhotos.ts';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { TiltHeading } from '../ui/TiltHeading.tsx';

interface PageHeroProps {
  /** A city with a photograph, or else a scene. */
  city?: string | null;
  scene?: SceneName;
  lead: string;
  accent: string;
  /** What a screen reader says, where that is more than the two together. */
  label?: string;
  /** What lies over the top of the photograph: the page header, the tabs. */
  top?: React.ReactNode;
  /** The part of the window it takes, on a phone. */
  share?: number;
  /** Room at the foot for the tiles that lie over its lower edge. */
  overlap?: boolean;
  onLayout?: (event: LayoutChangeEvent) => void;
  /** Where the headline begins, for a page whose bar has to turn before the words reach it. */
  onWordsLayout?: (event: LayoutChangeEvent) => void;
  /** Under the headline. */
  children?: React.ReactNode;
}

/** The top of a page like the one of Pulse: a photograph under the clock, and a headline whose last word hangs. */
export function PageHero({ city, scene, lead, accent, label, top, share = 0.5, overlap, onLayout, onWordsLayout, children }: PageHeroProps) {
  const { width: windowWidth, height, fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(Math.min(windowWidth, 720));
  const size = Math.round(Math.min(fitDisplay([lead, accent], width - 56, 78) / Math.max(1, Math.min(fontScale, 1.35)), (width - 56) / displayWidth(accent) / Math.max(1, fontScale))); // with larger text the word that hangs stays on its line
  return (
    <CityPhoto city={city} scene={scene} shade="hero" width={1000} height={1100}
      style={[s.hero, { minHeight: Math.max(340, Math.min(500, height * share)) }]}>
      <View onLayout={event => { setWidth(event.nativeEvent.layout.width); onLayout?.(event); }} style={StyleSheet.absoluteFill} pointerEvents="none" />
      <View>{top}</View>
      <View onLayout={onWordsLayout} style={[s.words, overlap && s.overlap]}>
        <TiltHeading key={accent} lead={lead} accent={accent} size={size} color={brand.paper} label={label} />
        {children}
      </View>
    </CityPhoto>
  );
}

/**
 * The clock of the phone is light over the photograph and dark over the page that follows it. Hands every scroll on to
 * `next` first, which moves the bars of the app.
 */
export function useHeroClock(next: ((event: NativeSyntheticEvent<NativeScrollEvent>) => void) | undefined, clockHeight: number) {
  const height = useRef(0);
  const [past, setPast] = useState(false);
  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    next?.(event);
    setPast(height.current > 0 && event.nativeEvent.contentOffset.y > height.current - clockHeight);
  }, [next, clockHeight]);
  const onHeroLayout = useCallback((event: LayoutChangeEvent) => { height.current = event.nativeEvent.layout.height; }, []);
  return { onScroll, onHeroLayout, past };
}

const s = StyleSheet.create({
  hero: { borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8, justifyContent: 'space-between' },
  words: { paddingHorizontal: 24, paddingBottom: 26, paddingTop: 34, gap: 14, alignItems: 'flex-start' },
  overlap: { paddingBottom: 52 },
});
