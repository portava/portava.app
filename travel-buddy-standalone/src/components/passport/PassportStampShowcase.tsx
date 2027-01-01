/**
 * PassportStampShowcase: the stamps an owner puts first, on one strip of ink. The same items, presses and editor as
 * `stamps/StampShowcaseRow`, and for a visitor as `stamps/PublicStampShowcaseSection`, in the look of the passport;
 * and the invitation while nothing has been chosen.
 */
import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ArrowRight, Stamp } from 'lucide-react-native';
import type { ShowcaseStamp } from '../../services/stampShowcase.ts';
import { frontFields } from '../../services/passportStampMappers.ts';
import type { PassportStamp } from '../../types/models.ts';
import { normalizeRarity, RARITY_LABEL } from '../../lib/stampRarity.ts';
import { avatar } from '../../theme/tokens.ts';
import { brand, corner, TILT_DEG, voice } from '../../theme/brand.ts';
import { TicketShape } from '../ui/Ticket.tsx';
import { PassportStampFace } from './PassportStampFace.tsx';

const SIZE = 104;
const KIND: Record<string, PassportStamp['kind']> = { city: 'city', plan: 'plan', hidden_gem: 'gem', safe_return: 'safe', host: 'host' };

/** What the artwork needs of a showcase item. */
function drawn(item: ShowcaseStamp): PassportStamp {
  return {
    id: item.userStampId,
    ...(item.city ? frontFields(item) : {}),
    kind: KIND[item.definition?.stampType ?? ''] ?? 'city',
    label: item.titleOverride ?? item.definition?.name ?? 'Stamp',
    earnedAt: item.earnedAt,
    universalArtworkUrl: item.definition?.artworkUrl ?? undefined,
    city: item.city ?? null,
    country: item.country ?? null,
    rarity: normalizeRarity(item.definition?.rarity),
  };
}

interface Props {
  items: ShowcaseStamp[];
  onPress: (item: ShowcaseStamp) => void;
  /** Owner only: to the editor. */
  onEdit?: () => void;
  /** On somebody else's passport. */
  visitor?: boolean;
}

export function PassportStampShowcase({ items, onPress, onEdit, visitor = false }: Props) {
  if (items.length === 0) return null;
  return (
    <View style={[s.strip, visitor && s.spaced]} testID={visitor ? 'public-showcase-section' : undefined}>
      <View style={s.head}>
        <Text style={s.title} accessibilityRole="header">{visitor ? 'Featured stamps' : 'Showcase'}</Text>
        {onEdit ? (
          <Pressable onPress={onEdit} accessibilityRole="button" accessibilityLabel="Edit showcase" style={({ pressed }) => [s.edit, pressed && s.pressed]}>
            <Text style={s.editText}>Edit</Text>
          </Pressable>
        ) : null}
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.row}>
        {items.map(item => {
          const stamp = drawn(item);
          const rarity = normalizeRarity(item.definition?.rarity);
          return (
            <Pressable key={item.userStampId} onPress={() => onPress(item)} accessibilityRole="button" accessibilityLabel={stamp.label}
              accessibilityValue={{ text: `${RARITY_LABEL[rarity]} rarity` }} style={({ pressed }) => [s.item, pressed && s.pressed]}>
              <View style={s.stamp}>
                <PassportStampFace isOwner={!visitor} activeArtworkUrl={item.definition?.artworkUrl ?? null} stamp={stamp} size={SIZE} />
              </View>
              <Text style={s.name} numberOfLines={2}>{stamp.label}</Text>
              {rarity !== 'common' ? <Text style={s.rarity}>{RARITY_LABEL[rarity]}</Text> : null}
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

/** Nothing has been chosen yet. A press opens the editor. */
export function PassportStampShowcaseInvite({ onEdit }: { onEdit: () => void }) {
  return (
    <Pressable onPress={onEdit} accessibilityRole="button" accessibilityLabel="Feature your favorite stamps" accessibilityHint="Choose up to 8 stamps to showcase"
      style={({ pressed }) => [s.invite, pressed && s.pressed]}>
      <View style={s.mark}>
        <View style={StyleSheet.absoluteFill}><TicketShape width={66} height={48} tilted /></View>
        <View style={s.over}><Stamp size={26} strokeWidth={2.2} color={brand.ink} /></View>
      </View>
      <View style={s.inviteText}>
        <Text style={s.inviteTitle}>Feature your favorite stamps</Text>
        <Text style={s.inviteSub}>Choose up to 8.</Text>
      </View>
      <ArrowRight size={22} strokeWidth={2.3} color={brand.paper} />
    </Pressable>
  );
}

const s = StyleSheet.create({
  pressed: { opacity: 0.9, transform: [{ scale: 0.975 }] },
  strip: { marginHorizontal: 16, borderRadius: corner.card, backgroundColor: brand.ink, paddingTop: 14, paddingBottom: 20, overflow: 'hidden' },
  spaced: { marginTop: 28 },
  head: { flexDirection: 'row', minHeight: avatar.s44, alignItems: 'center', justifyContent: 'space-between', paddingLeft: 20, paddingRight: 12 },
  title: { ...voice.card, color: brand.paper },
  edit: { minHeight: avatar.s44, justifyContent: 'center', paddingHorizontal: 12 },
  editText: { ...voice.button, color: brand.accent },
  row: { paddingHorizontal: 20, gap: 14, paddingTop: 14 },
  item: { width: SIZE + 8, alignItems: 'center', gap: 12 },
  stamp: { width: SIZE, height: SIZE, transform: [{ rotate: TILT_DEG }] },
  name: { fontSize: 14, lineHeight: 18, fontWeight: '700', letterSpacing: -0.2, textAlign: 'center', color: brand.paper },
  rarity: { marginTop: -8, fontSize: 13, lineHeight: 17, fontWeight: '800', letterSpacing: -0.15, color: brand.accent },

  invite: { marginHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 16, borderRadius: corner.card, backgroundColor: brand.ink, paddingHorizontal: 20, paddingVertical: 20 },
  mark: { width: 66, height: 48, alignItems: 'center', justifyContent: 'center' },
  over: { zIndex: 1 },
  inviteText: { flex: 1, gap: 2 },
  inviteTitle: { ...voice.button, fontSize: 17, lineHeight: 21, color: brand.paper },
  inviteSub: { fontSize: 14.5, lineHeight: 20, letterSpacing: -0.2, color: brand.onInk },
});
