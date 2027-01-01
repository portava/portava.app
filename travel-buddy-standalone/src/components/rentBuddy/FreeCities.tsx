import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { ArrowRight } from 'lucide-react-native';
import { brand, voice } from '../../theme/brand.ts';
import { avatar, dot } from '../../theme/tokens.ts';
import { getAvailableNow, type BuddyProfile } from '../../services/rentABuddy.ts';
import { BuddyPortrait, LIVE } from './BuddyPortrait.tsx';

/** The list of the server ends here, so a count from it is only the whole one below that. */
const LIST_ENDS_AT = 20;

interface FreeCitiesProps {
  title: string;
  /** The city that is on the page already. */
  except: string;
  /** Leaves out hidden and blocked people. */
  seen: (buddy: BuddyProfile) => boolean;
  onPick: (city: string) => void;
}

/** The cities where somebody is free now, for a radar without a city or without anybody. Nothing when it cannot be read. */
export function FreeCities({ title, except, seen, onPick }: FreeCitiesProps) {
  const [free, setFree] = useState<BuddyProfile[]>([]);
  useEffect(() => {
    let cancelled = false;
    getAvailableNow().then(res => { if (!cancelled && res.ok) setFree(res.data.buddies); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);
  const cities = useMemo(() => {
    const by = new Map<string, BuddyProfile[]>();
    for (const b of free) {
      const city = b.city?.trim();
      if (city && city.toLowerCase() !== except.trim().toLowerCase() && seen(b)) by.set(city, [...(by.get(city) ?? []), b]);
    }
    return [...by].sort((a, b) => b[1].length - a[1].length).slice(0, 6);
  }, [free, except, seen]);
  if (!cities.length) return null;
  return (
    <View style={s.box}>
      <Text accessibilityRole="header" style={s.title}>{title}</Text>
      {cities.map(([city, people]) => {
        const count = free.length < LIST_ENDS_AT ? `${people.length} free now` : 'Free now';
        return (
          <Pressable key={city} accessibilityRole="button" accessibilityLabel={`${city}, ${count}`} onPress={() => onPick(city)} style={({ pressed }) => [s.row, pressed && s.pressed]}>
            <View style={s.words}>
              <Text style={s.city} numberOfLines={2}>{city}</Text>
              <View style={s.count}><View style={s.dot} /><Text style={s.countText}>{count}</Text></View>
            </View>
            <View style={s.faces}>
              {people.slice(0, 3).map((b, i) => (
                <View key={b.id} style={[s.face, i > 0 && s.next]}><View style={s.clip}><BuddyPortrait buddy={b} letter={15} initials /></View></View>
              ))}
            </View>
            <ArrowRight size={22} strokeWidth={2.3} color={brand.accent} />
          </Pressable>
        );
      })}
    </View>
  );
}

const s = StyleSheet.create({
  box: { paddingHorizontal: 20, paddingTop: 30 },
  title: { ...voice.section, color: brand.paper, paddingBottom: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 78, paddingVertical: 12 },
  words: { flex: 1, minWidth: 0 },
  city: { ...voice.section, fontSize: 29, lineHeight: 33, fontWeight: '900', letterSpacing: -1.1, color: brand.paper },
  count: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2, backgroundColor: LIVE },
  countText: { fontSize: 15, lineHeight: 20, letterSpacing: -0.25, color: brand.onInk },
  faces: { flexDirection: 'row' },
  face: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, padding: 2.5, backgroundColor: brand.ink },
  next: { marginLeft: -14 },
  clip: { flex: 1, borderRadius: avatar.s44 / 2, overflow: 'hidden' },
  pressed: { transform: [{ scale: 0.985 }], opacity: 0.88 },
});
