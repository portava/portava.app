/**
 * MediaWorldHeader — the controls above every lens of the World (spec §4.1): the way back, the view of the lens, search
 * and Compass (a primary intelligence control, §46), and under them the lenses.
 *
 * World-first framing: the place and the moment lead, not a creator. They are the headline of the page below, which is
 * why this names no city: a page says it once, large. Only where a page has no headline of its own (the map and the
 * timeline of a lens) does the "as of" line stand here, which honours §39 (never presented as continuously live).
 *
 * Over the lead picture of NOW it has no ground but a shade that comes down from the clock. Everywhere else it is ink.
 */
import React, { useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Compass, Search } from 'lucide-react-native';
import { color } from '../../../theme/tokens.ts';
import { COLUMN, RoundIcon, kit } from './worldKit.tsx';

export interface MediaWorldHeaderProps {
  /** The place these controls are about: spoken with the "as of" line. */
  cityName: string | null;
  /** "as of" freshness line, e.g. "Updated 2m ago" (§39). */
  asOfLabel?: string | null;
  onCompass?: () => void;
  onSearch?: () => void;
  /** The way back, first in the row. */
  back?: React.ReactNode;
  /** The view of the lens, beside it. */
  view?: React.ReactNode;
  /** Under the row: the lenses. */
  children?: React.ReactNode;
  /** Above the row, as wide as the page: the modes of the Media tab. As far below the clock as in the grid. */
  above?: React.ReactNode;
  /** The room of the clock. */
  top?: number;
  /** It lies over a picture. */
  onPhoto?: boolean;
}

/** How far the shade reaches below the last control, and how it ends there. No words stand on that part. */
const FADE = 80;

export function MediaWorldHeader({ cityName, asOfLabel, onCompass, onSearch, back, view, children, above, top = 0, onPhoto = false }: MediaWorldHeaderProps) {
  const [height, setHeight] = useState(170);
  const end = height / (height + FADE);
  return (
    <View onLayout={(event) => setHeight(event.nativeEvent.layout.height)} style={[{ paddingTop: above ? top + 8 : top }, !onPhoto && styles.solid]}>
      {onPhoto ? (
        <LinearGradient pointerEvents="none" style={[styles.shade, { height: height + FADE }]}
          colors={['rgba(20,20,22,0.88)', 'rgba(20,20,22,0.74)', 'rgba(20,20,22,0.30)', 'rgba(20,20,22,0)']}
          locations={[0, end, end + (1 - end) * 0.5, 1]} />
      ) : null}
      {above}
      <View style={styles.row}>
        {back}
        {view}
        <View style={styles.rest} />
        {onSearch ? <RoundIcon icon={Search} onPhoto={onPhoto} onPress={onSearch} accessibilityLabel="Search media" /> : null}
        {onCompass ? <RoundIcon icon={Compass} onPhoto={onPhoto} onPress={onCompass} accessibilityLabel="Ask Compass" /> : null}
      </View>
      {children}
      {asOfLabel ? <Text style={[kit.small, styles.asOf]} accessibilityLabel={cityName ? `${cityName}, ${asOfLabel}` : asOfLabel}>{asOfLabel}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  solid: { backgroundColor: color.ink },
  shade: { position: 'absolute', top: 0, left: 0, right: 0 },
  row: { width: '100%', maxWidth: COLUMN, alignSelf: 'center', flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingTop: 6, paddingBottom: 4 },
  rest: { flexGrow: 1 },
  asOf: { width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: 20, paddingBottom: 8 },
});
