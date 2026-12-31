/**
 * StampsToCollect: the places still free in the traveler's collections, on the page of their stamps.
 *
 * Read from GET /stamps/me/collections, the same answer the Stamp collections page shows, and only what it says: a
 * collection that is not full yet, how many of it are earned, and the first of its stamps that is missing. Nothing
 * stands here while that is off, did not load, or when every collection is full: the page above keeps its own way there.
 */
import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { ArrowRight, Plus } from 'lucide-react-native';
import { getMyStampCollections, type StampCollectionProgress } from '../../services/stamps.ts';
import { brand, corner, TILT_DEG, voice } from '../../theme/brand.ts';
import { spokenValue } from '../../lib/spokenValue.ts';
import { StampArtwork } from '../StampArtwork.tsx';

const SIDE = 54, SHOWN = 5;
/** A few that are earned, then the free places: both are the point of the card. */
const sample = (items: NonNullable<StampCollectionProgress['items']>) => {
  const missing = items.filter(item => !item.earned);
  return [...items.filter(item => item.earned).slice(0, Math.max(2, SHOWN - missing.length)), ...missing].slice(0, SHOWN);
};

/** One stamp of a collection as it lies on an ink card: struck when it is earned, a free place when it is not. */
function Place({ item }: { item: NonNullable<StampCollectionProgress['items']>[number] }) {
  return item.earned ? (
    <View style={s.struck}>
      <StampArtwork plate size={SIDE} stamp={{ id: item.id, kind: item.city ? 'city' : 'plan', label: item.name, city: item.city, country: item.country, earnedAt: '' }} />
    </View>
  ) : <View style={[s.struck, s.free]}><Plus size={20} strokeWidth={2.4} color={brand.onInk} /></View>;
}

export function StampsToCollect() {
  const [open, setOpen] = useState<StampCollectionProgress[]>([]);
  useEffect(() => {
    let here = true;
    getMyStampCollections().then(answer => {
      if (here && answer.ok) setOpen(answer.data.filter(c => !c.complete && c.total > 0));
    }).catch(() => { /* this page does not depend on it */ });
    return () => { here = false; };
  }, []);
  if (!open.length) return null;
  const toCollections = () => router.push('/stamp-collections' as never);
  return (
    <View style={s.root}>
      <View style={s.head}>
        <Text accessibilityRole="header" style={s.title}>Still to collect</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="See all collections" onPress={toCollections} hitSlop={8} style={({ pressed }) => [s.all, pressed && s.pressed]}>
          <Text style={s.allText}>See all</Text>
          <ArrowRight size={18} strokeWidth={2.5} color={brand.ink} />
        </Pressable>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.rail}>
        {open.map(c => {
          const next = c.items?.find(item => !item.earned);
          return (
            <Pressable
              key={c.id} accessibilityRole="button" accessibilityLabel={c.name} testID={`stamps-to-collect-${c.id}`}
              accessibilityValue={spokenValue([`${c.earned} of ${c.total}`, next && `Next up, ${next.name}`].filter(Boolean).join(', '))}
              onPress={toCollections} style={({ pressed }) => [s.card, pressed && s.pressed]}
            >
              <Text style={s.name} numberOfLines={2}>{c.name}</Text>
              <View style={s.places}>
                {sample(c.items ?? []).map(item => <Place key={item.id} item={item} />)}
              </View>
              <View style={s.foot}>
                <Text style={s.count} maxFontSizeMultiplier={1.5}>{c.earned}<Text style={s.total}> of {c.total}</Text></Text>
                {next ? <Text style={s.next} numberOfLines={2}>Next up: {next.name}</Text> : null}
              </View>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  root: { marginTop: 40 },
  head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 12, paddingHorizontal: 20, marginBottom: 12 },
  title: { ...voice.section, color: brand.ink, flexShrink: 1 },
  all: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6 },
  allText: { ...voice.button, color: brand.ink },
  rail: { gap: 12, paddingHorizontal: 16 },
  card: { width: 284, borderRadius: corner.card, backgroundColor: brand.ink, padding: 20, gap: 18, justifyContent: 'space-between' },
  name: { ...voice.card, color: brand.paper },
  places: { flexDirection: 'row', paddingLeft: 4 },
  struck: { width: SIDE, height: SIDE, marginRight: -4, transform: [{ rotate: TILT_DEG }] },
  free: { borderRadius: 12, borderWidth: 2, borderStyle: 'dashed', borderColor: '#5A5A63', backgroundColor: brand.ink, alignItems: 'center', justifyContent: 'center' },
  foot: { gap: 2 },
  count: { ...voice.code, color: brand.accent, fontVariant: ['tabular-nums'] },
  total: { ...voice.card, color: brand.paper },
  next: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.onInk },
  pressed: { opacity: 0.9, transform: [{ scale: 0.975 }] },
});
