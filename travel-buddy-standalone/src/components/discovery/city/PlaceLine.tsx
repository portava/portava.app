import React from 'react';
import { PixelRatio, StyleSheet, Text, View } from 'react-native';
import type { DiscoveryPlace } from '../../../services/discovery.ts';
import { isFoursquarePhotoUrl } from '../../../services/fsqPhotoLookup.ts';
import { getPlaceCategoryFallback } from '../../../utils/placeCategoryFallback.ts';
import { brand } from '../../../theme/brand.ts';
import { DisplayMediaImage } from '../../ui/DisplayMediaImage.tsx'; import { ImagePressable } from '../../ui/ImagePressable.tsx';
import { kindIcon } from '../PlaceCard.tsx';
import { VisibleRecommendation } from '../VisibleRecommendation.tsx';

const PICTURE = 72;

interface PlaceLineProps {
  place: DiscoveryPlace;
  onOpen: (place: DiscoveryPlace) => void;
  onInk?: boolean;
  /** Said behind its kind, for example the part of the city. */
  where?: string | null;
  /** False when another list of this page draws the same served card, and reports it there. */
  counted?: boolean;
}

/** A place in one line: its photograph, its name and its kind. Without a photograph, its kind as a picture. */
export function PlaceLine({ place, onOpen, onInk = false, where, counted = true }: PlaceLineProps) {
  const kind = getPlaceCategoryFallback(place.category, place.type).label;
  const Icon = kindIcon(kind);
  const type = (place.type ?? kind).replace(/_/g, ' '), kindWord = type.charAt(0).toUpperCase() + type.slice(1);
  // An illustration needs its own label, and a Foursquare photograph its credit. There is no room for either here.
  const photo = place.headerImageSource === 'ai_generated' || place.disclaimerRequired || isFoursquarePhotoUrl(place.headerImageUrl ?? '') ? null : place.headerImageUrl;
  const facts = [kindWord, where].filter(Boolean).join(' · ');
  return (
    <VisibleRecommendation item={place.id} token={counted ? place.recommendationId : undefined}>
      <ImagePressable accessibilityRole="button" accessibilityLabel={[place.name, kindWord, where].filter(Boolean).join(', ')}
        onPress={() => onOpen(place)} style={({ pressed }) => [s.line, pressed && s.pressed]}>
        <DisplayMediaImage uri={photo ?? null} width={PICTURE} height={PICTURE} style={s.picture} resizeMode="cover" alt=""
          thumbnailWidth={PixelRatio.getPixelSizeForLayoutSize(PICTURE)}
          fallback={<View style={[s.picture, s.kind, onInk && s.kindOnInk]}><Icon size={28} strokeWidth={2.1} color={brand.ink} /></View>} />
        <View style={s.words}>
          <Text style={[s.name, onInk && s.light]} numberOfLines={2}>{place.name}</Text>
          <Text style={[s.facts, onInk && s.quietOnInk]} numberOfLines={2}>{facts}</Text>
        </View>
      </ImagePressable>
    </VisibleRecommendation>
  );
}

const s = StyleSheet.create({
  line: { flexDirection: 'row', alignItems: 'center', gap: 15, minHeight: PICTURE, paddingVertical: 7 },
  picture: { width: PICTURE, height: PICTURE, borderRadius: 18, overflow: 'hidden' },
  kind: { alignItems: 'center', justifyContent: 'center', backgroundColor: brand.tint },
  kindOnInk: { backgroundColor: brand.orange },
  words: { flex: 1, minWidth: 0, gap: 2 },
  name: { fontSize: 19, lineHeight: 23, fontWeight: '800', letterSpacing: -0.5, color: brand.ink },
  light: { color: brand.paper },
  facts: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },
  quietOnInk: { color: brand.onInk },
  pressed: { transform: [{ scale: 0.985 }], opacity: 0.8 },
});
