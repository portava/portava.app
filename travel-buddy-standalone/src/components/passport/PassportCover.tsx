/**
 * PassportCover: the ink cover of the Rumazi passport. It runs under the clock of the phone, carries the header of the
 * page and one hanging word, and the first page of the passport lies over its lower edge.
 */
import React, { useState } from 'react';
import { StyleSheet, View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';
import { brand, corner, fitDisplay, displayWidth } from '../../theme/brand.ts';
import { FrontStatusBar } from '../ui/FrontStatusBar.tsx';
import { TiltHeading } from '../ui/TiltHeading.tsx';
import { PassportSecurityPattern } from './PassportSecurityPattern.tsx';

/** What is on the cover of every passport, the traveler's own and another's. */
export const PASSPORT_COVER = { lead: 'Citizen of', accent: 'everywhere' } as const;
/** How far the first page of a passport lies over the lower edge of its cover. */
export const COVER_LAP = 74;

interface PassportCoverProps {
  lead: string;
  accent: string;
  /** The page header, laid over the ink. */
  header?: React.ReactNode;
  /** How far the page below lies over the cover. */
  overlap?: number;
  style?: StyleProp<ViewStyle>;
  children?: React.ReactNode;
}

export function PassportCover({ lead, accent, header, overlap = 0, style, children }: PassportCoverProps) {
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(Math.min(windowWidth, 720));
  const size = Math.round(Math.min(fitDisplay([lead, accent], width - 52, 74) / Math.max(1, Math.min(fontScale, 1.35)), (width - 52) / displayWidth(accent) / Math.max(1, fontScale))); // with larger text the word that hangs stays on its line
  return (
    <View style={[s.cover, { paddingBottom: overlap }, style]} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
      <FrontStatusBar style="light" />
      <PassportSecurityPattern color="#4A4A52" size={Math.min(520, width * 1.15)} style={s.rosette} />
      {header}
      <TiltHeading lead={lead} accent={accent} size={size} color={brand.paper} style={s.words} />
      {children}
    </View>
  );
}

const s = StyleSheet.create({
  cover: { backgroundColor: brand.ink, borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8, overflow: 'hidden' },
  rosette: { right: '-38%', bottom: undefined, top: -70 },
  words: { paddingHorizontal: 24, paddingTop: 18 },
});
