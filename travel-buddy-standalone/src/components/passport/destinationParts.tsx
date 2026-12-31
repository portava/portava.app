/**
 * What the Destinations of a passport look like on the phone and on the web: one large photo per city with what is
 * kept from it, and the card of the city that was chosen on the map.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { ArrowRight, MapPin, X } from 'lucide-react-native';
import { CachedImage } from '../CachedImage.tsx';
import { encodeDestinationKey, type DestinationGroup } from '../../utils/destinationGrouping.ts';
import { avatar } from '../../theme/tokens.ts';
import { brand, corner, displayText, voice } from '../../theme/brand.ts';
import { cityPhotoUri } from '../../lib/visuals/cityPhotos.ts';
import { PhotoShade } from '../events/PhotoShade.tsx';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { InkFoot } from './InkFoot.tsx';
import { PassportEmpty } from './PassportEmpty.tsx';

export type ContentFilter = 'all' | 'memories' | 'stamps' | 'postcards' | 'trips';

const KEPT: readonly [Exclude<ContentFilter, 'all'>, one: string, many: string][] = [
  ['memories', 'memory', 'memories'], ['stamps', 'stamp', 'stamps'], ['postcards', 'postcard', 'postcards'], ['trips', 'trip', 'trips'],
];

/** "2 stamps · 1 trip": what is kept from a city, or only the kind that the filter shows. */
export function whatIsKept(group: DestinationGroup, filter: ContentFilter = 'all'): string {
  return KEPT.filter(([kind]) => (filter === 'all' || filter === kind) && group[kind].length > 0)
    .map(([kind, one, many]) => `${group[kind].length} ${group[kind].length === 1 ? one : many}`).join(' · ');
}

export function openDestination(group: DestinationGroup) {
  router.push({
    pathname: '/destinations/[city]' as any,
    params: { city: encodeDestinationKey(group.key) },
  });
}

export function DestinationCard({ group }: { group: DestinationGroup }) {
  const when = group.mostRecentAt > new Date(0).toISOString()
    ? new Date(group.mostRecentAt).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })
    : null;
  return (
    <Pressable accessibilityRole="button" style={({ pressed }) => [s.card, pressed && s.pressed]} onPress={() => openDestination(group)}>
      {/* The traveler's own photo of the place, else a photo of the city, else one of the way there: never a picture of another place */}
      <CityPhoto {...(cityPhotoUri(group.city) ? { city: group.city } : { scene: 'wing' as const })} width={1000} height={760} shade="none" style={s.photo}>
        {group.heroImageUrl ? <CachedImage source={{ uri: group.heroImageUrl }} thumbnailWidth={1000} style={StyleSheet.absoluteFill} resizeMode="cover" /> : null}
        <PhotoShade shade="foot" />
        <InkFoot />
        <Text style={s.city} numberOfLines={2}>{group.city}</Text>
        {group.country ? <Text style={s.country} numberOfLines={1}>{group.country}</Text> : null}
        <View style={s.kept}>
          <Text style={s.keptText}>{whatIsKept(group)}</Text>
          {when ? <Text style={s.keptText}>{when}</Text> : null}
        </View>
      </CityPhoto>
    </Pressable>
  );
}

export function DestinationCallout({ group, activeFilter, onClose, onOpen, closeLabel }: {
  group: DestinationGroup; activeFilter: ContentFilter; onClose: () => void; onOpen: () => void; closeLabel: string;
}) {
  return (
    <View style={s.callout}>
      <View style={s.calloutLeft}>
        <Text style={s.calloutCity}>{group.city}</Text>
        {group.country ? <Text style={s.calloutMeta}>{group.country}</Text> : null}
        <Text style={s.calloutMeta}>{whatIsKept(group, activeFilter)}</Text>
      </View>
      <Pressable accessibilityRole="button" onPress={onOpen} style={({ pressed }) => [s.calloutOpen, pressed && s.pressed]}>
        <Text style={s.calloutOpenText}>View</Text>
        <ArrowRight size={18} strokeWidth={2.4} color={brand.ink} />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={closeLabel} onPress={onClose} style={({ pressed }) => [s.calloutClose, pressed && s.pressed]}>
        <X size={22} strokeWidth={2.3} color={brand.ink} />
      </Pressable>
    </View>
  );
}

/** The name of a city on its map, as a ticket stub. */
export function DestinationMark({ label, selected }: { label: string; selected: boolean }) {
  return (
    <View style={[pin.wrap, selected && pin.selected]}>
      <MapPin size={16} strokeWidth={2.4} color={brand.ink} />
      <Text style={pin.label} numberOfLines={1} maxFontSizeMultiplier={1.3}>
        {label.length > 12 ? label.slice(0, 11) + '…' : label}
      </Text>
    </View>
  );
}

export function NoDestinations() {
  return <PassportEmpty icon={MapPin} scene="road" title="No destinations yet" body="Add memories, postcards, or trips to see your destinations here." />;
}

const pin = StyleSheet.create({
  wrap: {
    flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 34, maxWidth: 150, paddingHorizontal: 11, borderRadius: 17,
    backgroundColor: brand.orange, borderWidth: 2, borderColor: brand.ink,
    shadowColor: '#000', shadowOpacity: 0.28, shadowOffset: { width: 0, height: 3 }, shadowRadius: 5, elevation: 4,
  },
  selected: { backgroundColor: brand.paper, borderColor: brand.orange },
  label: { fontSize: 14, lineHeight: 18, fontWeight: '800', letterSpacing: -0.3, color: brand.ink, flexShrink: 1 },
});

const s = StyleSheet.create({
  pressed: { opacity: 0.92, transform: [{ scale: 0.975 }] },
  card: { borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.ink },
  photo: { minHeight: 268, justifyContent: 'flex-end', padding: 20, paddingTop: 80 },
  city: { ...displayText(38), color: brand.paper },
  country: { ...voice.button, color: brand.paper, marginTop: 2 },
  kept: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 14, marginTop: 8 },
  keptText: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.25, color: brand.paper },

  callout: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 6, rowGap: 10, marginTop: 12, paddingLeft: 20, paddingRight: 8, paddingVertical: 14, borderRadius: corner.tile, backgroundColor: brand.tint },
  calloutLeft: { flexGrow: 1, flexShrink: 1, flexBasis: 120 },
  calloutCity: { ...voice.section, color: brand.ink },
  calloutMeta: { fontSize: 15.5, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  calloutOpen: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 50, paddingHorizontal: 20, borderRadius: 25, backgroundColor: brand.orange },
  calloutOpenText: { ...voice.button, color: brand.ink },
  calloutClose: { width: avatar.s48, height: avatar.s48, alignItems: 'center', justifyContent: 'center' },
});
