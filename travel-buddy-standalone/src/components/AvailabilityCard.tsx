import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { ArrowRight } from 'lucide-react-native';
import type { AvailabilityStatus } from '../types/models.ts';
import { STATUS_LABEL } from '../lib/availability.ts';
import { space, avatar, dot } from '../theme/tokens.ts';
import { brand, corner, voice } from '../theme/brand.ts';
import { choice } from './ui/formKit.tsx';

/**
 * Compact availability status card. Display-only this pass.
 * Edit routes to a safe placeholder until the editor screen exists.
 */
export function AvailabilityCard({ status }: { status: AvailabilityStatus }) {
  const notSet = status === 'not_set';
  const live = status === 'open_tonight' || status === 'trip_active';
  return (
    <Pressable style={({ pressed }) => [styles.card, live && styles.cardLive, pressed && choice.pressed]} accessibilityRole="button" onPress={() => router.push('/availability')}>
      {live ? <View style={styles.dot} /> : null}
      <View style={{ flex: 1 }}>
        <Text style={[styles.label, live && styles.onInk]}>{STATUS_LABEL[status]}</Text>
        <Text style={[styles.cta, live && styles.quietOnInk]}>{notSet ? 'Set your availability' : 'Edit availability'}</Text>
      </View>
      <View style={[styles.go, live && styles.goLive]}><ArrowRight size={20} color={brand.ink} strokeWidth={2.4} /></View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 84,
    backgroundColor: brand.soft, borderRadius: corner.tile, paddingHorizontal: space.lg, paddingVertical: 14, marginTop: space.sm,
  },
  cardLive: { backgroundColor: brand.ink },
  dot: { width: dot.s12, height: dot.s12, borderRadius: dot.s12 / 2, backgroundColor: brand.orange },
  label: { ...voice.card, color: brand.ink },
  cta: { fontSize: 14, lineHeight: 19, color: brand.secondary, marginTop: 1 },
  onInk: { color: brand.paper },
  quietOnInk: { color: brand.onInk },
  go: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  goLive: { backgroundColor: brand.orange },
});
