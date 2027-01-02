/**
 * BestDaysBanner — shows up to 3 days where the most members are free.
 * Hidden when bestDays is empty or fewer than 2 members overlap.
 * Tapping a chip calls onDayPress(date) — the parent opens the day-summary modal.
 */
import React from 'react';
import { View, Text, ScrollView, Pressable, StyleSheet } from 'react-native';
import { space } from '../theme/tokens.ts';
import { brand, corner, voice } from '../theme/brand.ts';
import { choice } from './ui/formKit.tsx';

export interface BestDay { date: string; count: number; }

function partOf(date: string, options: Intl.DateTimeFormatOptions): string {
  return new Date(date + 'T12:00:00').toLocaleDateString(undefined, options);
}

interface BestDaysBannerProps {
  bestDays: BestDay[];
  totalMembers: number;
  onDayPress: (date: string) => void;
}

export function BestDaysBanner({ bestDays, totalMembers, onDayPress }: BestDaysBannerProps) {
  if (bestDays.length === 0) return null;

  return (
    <View style={b.wrap}>
      <Text accessibilityRole="header" style={b.heading}>Best days to meet</Text>
      <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={b.chips}>
        {bestDays.map((d, i) => (
          <Pressable accessibilityRole="button" key={d.date} style={({ pressed }) => [b.day, i === 0 && b.first, pressed && choice.pressed]} onPress={() => onDayPress(d.date)}>
            <Text style={[b.weekday, i === 0 && b.onOrange]}>{partOf(d.date, { weekday: 'short' })}</Text>
            <Text style={[b.date, i === 0 && b.onOrange]}>{partOf(d.date, { month: 'short', day: 'numeric' })}</Text>
            <Text style={[b.count, i === 0 && b.onOrange]}>{d.count > totalMembers ? d.count : `${d.count}/${totalMembers}`} free</Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

const b = StyleSheet.create({
  wrap: { backgroundColor: brand.ink, borderRadius: corner.tile, paddingTop: space.lg, paddingBottom: space.lg, gap: space.md, marginBottom: space.md },
  heading: { ...voice.card, color: brand.paper, paddingHorizontal: space.lg },
  chips: { flexDirection: 'row', gap: space.sm, paddingHorizontal: space.lg },
  day: { minWidth: 104, borderRadius: 18, backgroundColor: brand.inkLine, paddingHorizontal: 14, paddingVertical: space.md },
  // The day that suits the most people.
  first: { backgroundColor: brand.orange },
  weekday: { fontSize: 13, lineHeight: 17, fontWeight: '600', color: brand.onInk },
  date: { fontSize: 24, lineHeight: 28, fontWeight: '900', letterSpacing: -0.9, color: brand.paper },
  count: { fontSize: 13, lineHeight: 18, fontWeight: '600', color: brand.onInk, fontVariant: ['tabular-nums'] },
  onOrange: { color: brand.ink },
});
