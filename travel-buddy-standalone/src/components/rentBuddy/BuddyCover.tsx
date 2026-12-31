import React, { useState } from 'react';
import { StyleSheet, View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { brand, fitDisplay } from '../../theme/brand.ts';
import { cityPhotoUri, type SceneName } from '../../lib/visuals/cityPhotos.ts';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { PhotoTop } from '../ui/DarkPage.tsx';
import { TiltHeading } from '../ui/TiltHeading.tsx';
import { widthOf } from './widthOf.ts';

interface BuddyCoverProps {
  /** Shows this city where there is a photograph of it, otherwise the scene. */
  city?: string | null;
  scene: SceneName;
  /** The headline: `lead` holds still and may break into lines, `accent` hangs. */
  lead: string;
  accent: string;
  /** The page's own buttons, over the top of the photograph. */
  top?: React.ReactNode;
  /** What stands under the headline: a sentence and one thing to do. */
  children?: React.ReactNode;
  /** The space under the last of them. */
  foot: number;
  style?: StyleProp<ViewStyle>;
}

/**
 * The photograph every Rent a Buddy front page opens with: the landing page, and the pages that stand in for it while it
 * is loading, switched off or out of reach. One cover for all of them, so that a failed connection still looks like Rumazi.
 */
export function BuddyCover({ city, scene, lead, accent, top, children, foot, style }: BuddyCoverProps) {
  const { width: windowWidth, fontScale } = useWindowDimensions();
  // The column is narrower than the window on a desktop, where the sidebar stands beside it.
  const [width, setWidth] = useState(Math.min(windowWidth, 720));
  const size = Math.round(fitDisplay([...lead.split('\n'), accent], width - 44, 108) / Math.max(1, fontScale)); // it fills the width already, so larger text of the phone does not break it
  const place = cityPhotoUri(city) ? { city } : { scene };
  return (
    <CityPhoto {...place} shade="hero" width={1000} height={1400} style={[s.cover, style]}>
      <PhotoTop />
      <View onLayout={widthOf(setWidth)}>{top}</View>
      <View style={[s.words, { paddingBottom: foot }]}>
        <WordShade />
        <TiltHeading key={accent + (city ?? '')} lead={lead} accent={accent} size={size} color={brand.paper}
          label={`${lead.replace('\n', ' ')} ${accent}`} />
        {children}
      </View>
    </CityPhoto>
  );
}

/** The shade of a photograph follows its height. This one lies behind a block of words and follows them, however tall they grow. */
export function WordShade() {
  return (
    <LinearGradient colors={['rgba(20,20,22,0)', 'rgba(20,20,22,0.42)', 'rgba(20,20,22,0.42)']} locations={[0, 0.4, 1]}
      style={s.under} pointerEvents="none" />
  );
}

const s = StyleSheet.create({
  cover: { justifyContent: 'space-between' },
  words: { paddingHorizontal: 22, paddingTop: 36, gap: 14 },
  under: { position: 'absolute', left: 0, right: 0, top: -84, bottom: 0 },
});
