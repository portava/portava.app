/**
 * The lead of NOW when no changing place has a picture of its own: the best covered place of the city that does, or, when
 * the server sent no picture at all, a photograph of the city. The two are never mixed up. What is seen is named on the
 * picture: a perspective with its place and its age, or, for the photograph, that it only illustrates the city.
 */
import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { color } from '../../../theme/tokens.ts';
import { CachedImage } from '../../../components/CachedImage.tsx';
import { CityPhoto } from '../../../components/ui/CityPhoto.tsx';
import { cityPhotoUri } from '../../../lib/visuals/cityPhotos.ts';
import { WordsShade } from '../../../components/media/WordsShade.tsx';
import type { NowCover } from '../hooks/useNowCovers.ts';
import { relativeAgeLabel } from '../state/freshness.ts';
import { EDGE, PHOTO_WORDS, kit } from './worldKit.tsx';

export interface CityLeadProps {
  city: string | null;
  /** A place of this city that has a picture, and the picture. */
  seen?: { name: string; cover: NowCover } | null;
  /** The headline. */
  children: React.ReactNode;
  width: number;
  height: number;
  top?: number;
}

export function CityLead({ city, seen = null, children, width, height, top = 0 }: CityLeadProps) {
  const [words, setWords] = useState(0);
  const age = seen ? relativeAgeLabel(seen.cover.ageMinutes) : null;
  // A city without a photograph of its own lies on plain colours: there is nothing to explain then.
  const source = seen ? [seen.name, age && `picture taken ${age}`].filter(Boolean).join(', ') : cityPhotoUri(city) ? 'Illustrative photo of the city, not a live view' : null;
  return (
    <View style={[styles.lead, { height: Math.max(height, top + words + 90) }]}>
      <View style={StyleSheet.absoluteFill}>
        {seen ? <CachedImage source={{ uri: seen.cover.uri }} style={styles.photo} resizeMode="cover" fallbackBg={color.mute} />
          : <CityPhoto city={city} shade="none" width={Math.min(width, 900)} height={Math.min(height, 900)} style={styles.photo} />}
      </View>
      <View style={styles.words} onLayout={(event) => setWords(event.nativeEvent.layout.height)}>
        <WordsShade colors={PHOTO_WORDS} left={2000} right={2000} fade={200} />
        {children}
        {source ? <Text style={styles.source}>{source}</Text> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  lead: { width: '100%', overflow: 'hidden', justifyContent: 'flex-end', backgroundColor: color.ink },
  photo: { width: '100%', height: '100%' },
  words: { ...kit.column, gap: 8, paddingBottom: 24 },
  source: { ...kit.small, fontWeight: '600', paddingHorizontal: EDGE },
});
