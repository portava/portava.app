/**
 * TravelerPreviewCard — compact overlay card shown when a traveler marker is
 * tapped on the Discovery map.
 *
 * Shows ONLY privacy-allowed fields the server already vetted: avatar, name,
 * handle, verified badge, open-to-meet status, broad location ("In {city}")
 * and coarse freshness. Never coordinates, never distances.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { closeThenNavigate } from '../../lib/deferredNavigate.ts';
import { MapPin, X, ArrowRight, HandMetal } from 'lucide-react-native';
import { shadow, avatar, dot } from '../../theme/tokens.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { VerifiedStamp } from '../ui/VerifiedStamp.tsx';
import type { MapTraveler } from '../../services/mapTravelers.ts';
import { travelerInitials } from './TravelerMapLayer.tsx';
import { primaryIdentityText, secondaryIdentityText } from '../../lib/displayIdentity.ts';
import { AvatarImage } from '../ui/DisplayMediaImage.tsx';

export function TravelerPreviewCard({ traveler, onClose }: {
  traveler: MapTraveler;
  onClose: () => void;
}) {
  const nameText = primaryIdentityText({ displayName: traveler.displayName, handle: traveler.handle });
  const handleSubline = secondaryIdentityText({ displayName: traveler.displayName, handle: traveler.handle });
  const locationLabel = [traveler.city, traveler.country].filter(Boolean).join(', ');
  const freshLabel = traveler.freshness === 'live' ? 'Active now' : 'Recently active';
  const freshColor = traveler.freshness === 'live' ? '#22C55E' : '#F59E0B';

  const openPassport = () => {
    // BUG CC/CD fix: defer navigation until after the sheet close animation.
    closeThenNavigate(onClose, `/passport/${traveler.handle ?? traveler.id}`);
  };

  return (
    <View style={s.card}>
      <Pressable accessibilityRole="button" accessibilityLabel="Close traveler preview" style={s.closeBtn} onPress={onClose}>
        <X size={22} strokeWidth={2.3} color={brand.ink} />
      </Pressable>

      <View style={s.topRow}>
        <AvatarImage
          uri={traveler.avatarUrl}
          user={{ displayName: traveler.displayName, handle: traveler.handle }}
          size={avatar.s56}
          style={s.avatar}
        />
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={s.nameRow}>
            <Text style={s.name} numberOfLines={1}>{nameText}</Text>
            {traveler.verified ? <VerifiedStamp size="sm" /> : null}
          </View>
          {handleSubline ? (
            <Text style={s.handle} numberOfLines={1}>{handleSubline}</Text>
          ) : null}
        </View>
      </View>

      <View style={s.chipRow}>
        <View style={s.chip}>
          <View style={[s.freshDot, { backgroundColor: freshColor }]} />
          <Text style={s.chipText}>{freshLabel}</Text>
        </View>
        {locationLabel ? (
          <View style={s.chip}>
            <MapPin size={16} strokeWidth={2.2} color={brand.ink} />
            <Text style={s.chipText} numberOfLines={1}>In {locationLabel}</Text>
          </View>
        ) : null}
        {traveler.openToMeet && (
          <View style={s.chip}>
            <HandMetal size={16} strokeWidth={2.2} color={brand.strong} />
            <Text style={s.chipText}>Open to meet</Text>
          </View>
        )}
      </View>

      <Pressable accessibilityRole="button" style={s.passportBtn} onPress={openPassport}>
        <Text style={s.passportBtnText}>View Passport</Text>
        <ArrowRight size={20} strokeWidth={2.4} color={brand.ink} />
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  card: {
    position: 'absolute',
    left: 12,
    right: 12,
    bottom: 58,
    padding: 20,
    gap: 14,
    borderRadius: corner.card,
    backgroundColor: brand.paper,
    ...shadow.card,
    elevation: 8,
  },
  closeBtn: { position: 'absolute', top: 8, right: 8, zIndex: 2, width: avatar.s44, height: avatar.s44, alignItems: 'center', justifyContent: 'center' },
  topRow: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingRight: 36 },
  avatar: { width: avatar.s56, height: avatar.s56, borderRadius: avatar.s56 / 2, backgroundColor: brand.tint },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  name: { ...voice.card, color: brand.ink, flexShrink: 1 },
  handle: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 6 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%' },
  chipText: { flexShrink: 1, fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  freshDot: { width: dot.s10, height: dot.s10, borderRadius: dot.s10 / 2 },
  passportBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 52, borderRadius: 26, paddingVertical: 14, paddingHorizontal: 20, backgroundColor: brand.orange },
  passportBtnText: { ...voice.button, color: brand.ink },
});
