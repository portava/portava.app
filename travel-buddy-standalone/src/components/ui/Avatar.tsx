/**
 * Avatar — user or group image with a fallback.
 *
 * Composed from the three hand-rolled versions, taking the best part of each:
 *
 *   ShareSheet.ThreadAvatar   distinguishes a trip / circle from a person with
 *                             a distinct ICON (Globe, Users) rather than a
 *                             colour swap. The only one that did, and the
 *                             reason the §23 "group vs person distinguishable
 *                             by more than colour" rule is satisfied by
 *                             construction here.
 *   TagPreviewSheet.UserCard  two-letter initials from the first two words,
 *                             instead of one letter. "Maya Chen" reads MC.
 *   TripInviteSheet.Avatar    a `size` prop, so one component serves the 38pt
 *                             row and the 56pt header.
 *
 * DiscoveryShareSheet's is a near-identical copy of ShareSheet's — finding the
 * two side by side is most of the argument for this file existing.
 *
 * `selected` is kept because the recipient pickers need it, and it deliberately
 * changes the border AND the fill, never colour alone.
 */
import React, { useMemo, useState } from 'react';
import { View, Text, StyleSheet, type ImageStyle, type StyleProp, type ViewStyle } from 'react-native';
import { Image as ExpoImage } from 'expo-image';
import { Globe, Users } from 'lucide-react-native';
import { color, type as t } from '../../theme/tokens.ts';
import { imageHydrationRef } from '../../lib/displayMedia.ts';
import { isPrivateMediaRefOf } from '../../services/playbackUri.ts';
import { useHydratedMedia } from '../../services/mediaUrl.ts'; import { avatarImageUri } from '../../lib/avatarImageUri.ts'; // PRIV-FIX-3 (census-telegraph §97): on this line so no cited line moves
import { hydratedMediaSource } from '../../services/mediaRequestSource.ts'; import { tr } from '../../i18n/index.ts'; import { letterOf, nameWords } from '../../lib/signNames.ts';

/** What the avatar stands for. Drives the fallback glyph, not just the tint. */
export type AvatarKind = 'person' | 'trip' | 'circle' | 'group';

export interface AvatarProps {
  uri?: string | null;
  /** Used for the initials fallback and, if no label is given, the a11y label. */
  name?: string | null;
  kind?: AvatarKind;
  size?: number;
  selected?: boolean;
  /**
   * LAYOUT ONLY — margins, `flexShrink`, absolute positioning, an extra ring.
   * Sizing comes from `size`, so that the image branch and the fallback branch
   * are always the same shape; passing width/height here would desynchronise
   * them. Applied to whichever branch renders.
   */
  style?: StyleProp<ViewStyle>;
  /** Overrides the derived label. Give one whenever the name is not the whole story. */
  accessibilityLabel?: string;
  testID?: string;
}

/** "Maya Chen" → "MC"; "maya" → "M"; nothing usable → "?". */
export function initialsFor(name: string | null | undefined): string {
  const words = nameWords(String(name ?? ''));
  if (words.length === 0) return '?';
  return words.slice(0, 2).map(letterOf).join('') || '?';
}

const KIND_NOUN: Record<AvatarKind, string> = {
  person: tr('ui.kindPerson'),
  trip: tr('ui.kindTrip'),
  circle: tr('ui.kindCircle'),
  group: tr('ui.kindGroup'),
};

export function Avatar({
  uri: rawUri,
  name,
  kind = 'person',
  size = 38,
  selected = false,
  style,
  accessibilityLabel,
  testID,
}: AvatarProps) {
  // Screen readers get the kind as words, so "Trip chat" and "Maya" are never
  // ambiguous even though sighted users tell them apart by the glyph.
  const uri = avatarImageUri(rawUri);
  const label = accessibilityLabel // PRIV-FIX-3 (census-telegraph §97): Portava storage or nothing — a host the person chose is never fetched by a viewer's device
    ?? (name ? tr('ui.nameAndKind', { name, kind: KIND_NOUN[kind] }) : KIND_NOUN[kind]);

  const box = { width: size, height: size, borderRadius: size / 2 };

  // Avatars live in profile-media, which is private: the stored value is a
  // bare `profile-media/…` reference (or a legacy public URL into the now
  // private bucket) and neither loads in an <Image>. Hydration turns either
  // form into a signed URL; a null result means "not viewable", which lands on
  // the glyph/initials fallback below rather than an empty circle.
  const ref = imageHydrationRef(uri);
  const isPrivate = !!ref && isPrivateMediaRefOf(ref);
  const { resolved: hydrated, sources } = useHydratedMedia(ref ? [ref] : []);
  // Derive directly from the current viewer's answer. Missing authorization,
  // including during an account switch, immediately shows the initials. Only
  // a public image paints before its answer arrives; an app relay source is
  // used only with the request headers that answer resolved for it.
  const answer = ref ? hydrated[ref] : null;
  const url = answer !== undefined ? answer : isPrivate ? null : ref;
  const source = useMemo(() => hydratedMediaSource(url, sources), [url, sources]);
  const [failed, setFailed] = useState<typeof source>(null);

  if (source && source !== failed) {
    return (
      <ExpoImage
        source={source}
        // Layout-only by contract (see AvatarProps.style), so the ViewStyle /
        // ImageStyle split — which is only about `overflow: 'scroll'` — cannot
        // bite here. One prop has to serve both branches.
        style={[box, selected && s.selectedRing, style as StyleProp<ImageStyle>]}
        contentFit="cover"
        // Private avatars and authenticated relay sources never reach the disk cache.
        cachePolicy={isPrivate || source.headers ? 'none' : 'memory-disk'}
        recyclingKey={ref ?? undefined}
        transition={150}
        onError={() => setFailed(source)}
        accessible
        accessibilityRole="image"
        accessibilityLabel={label}
        testID={testID}
      />
    );
  }

  const glyph = Math.round(size * 0.38);
  const tint = selected ? color.onInk : color.signal;

  return (
    <View
      style={[box, s.fallback, selected && s.fallbackSelected, selected && s.selectedRing, style]}
      accessible
      accessibilityRole="image"
      accessibilityLabel={label}
      testID={testID}
    >
      {kind === 'trip' ? (
        <Globe size={glyph} color={tint} />
      ) : kind === 'circle' || kind === 'group' ? (
        <Users size={glyph} color={tint} />
      ) : (
        <Text
          // Initials must not overflow the circle when the OS text size is
          // cranked up, so this one string opts out of scaling. Everything
          // else in the sheet still scales.
          allowFontScaling={false}
          style={[s.initial, { fontSize: Math.round(size * 0.4) }, selected && { color: color.onInk }]}
        >
          {initialsFor(name)}
        </Text>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  fallback: {
    backgroundColor: color.haze,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fallbackSelected: { backgroundColor: color.signalStrong },
  // Shape change, not only colour — visible without colour perception.
  selectedRing: { borderWidth: 2, borderColor: color.ink },
  initial: { ...t.small, fontWeight: '700', color: color.ink },
});

export default Avatar;
