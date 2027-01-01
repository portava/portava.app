import React, { useState, useEffect } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ArrowRight, Check, Plus, X } from 'lucide-react-native';
import type { OwnProfile } from '../types/models.ts';
import { avatar } from '../theme/tokens.ts';
import { brand, corner, TILT_DEG, voice } from '../theme/brand.ts';
import { resolveProfileCompletionDismissedKey } from '../services/profileCompletionDismissal.ts';

interface CheckItem { label: string; done: boolean; }

function checks(profile: OwnProfile): CheckItem[] {
  return [
    { label: 'Add profile photo', done: Boolean(profile.avatarUrl) },
    { label: 'Choose username', done: Boolean(profile.username) },
    { label: 'Add bio', done: Boolean(profile.bio?.trim()) },
    { label: 'Add home base', done: Boolean(profile.homeCity) },
  ];
}

export function ProfileCompletionCard({
  profile,
  onOpenSettings,
}: {
  profile: OwnProfile;
  onOpenSettings: () => void;
}) {
  const [dismissed, setDismissed] = useState(true); // hidden until async check
  // Resolved lazily (may involve the account-scoping migration). null means
  // "no key available" (flag on, no account signed in yet) — dismiss() is a
  // no-op in that case rather than falling back to the legacy unscoped key.
  const dismissedKeyRef = React.useRef<string | null>(null);

  useEffect(() => {
    resolveProfileCompletionDismissedKey(AsyncStorage).then((key) => {
      dismissedKeyRef.current = key;
      if (key === null) return;
      AsyncStorage.getItem(key).then((val) => {
        if (!val) setDismissed(false);
      });
    });
  }, []);

  const items = checks(profile);
  const done = items.filter((i) => i.done).length;
  const total = items.length;

  const dismiss = async () => {
    setDismissed(true);
    const key = dismissedKeyRef.current;
    if (key !== null) await AsyncStorage.setItem(key, '1');
  };

  if (dismissed || done === total) return null;

  return (
    <View style={cc.card}>
      <Pressable accessibilityRole="button" accessibilityLabel="Dismiss Passport completion reminder" onPress={dismiss} style={({ pressed }) => [cc.close, pressed && cc.pressed]}>
        <X size={22} strokeWidth={2.3} color={brand.ink} />
      </Pressable>
      {/* A place on the page for every step, stamped once it is done */}
      <View style={cc.places} aria-hidden>
        {items.map((item) => (
          <View key={item.label} style={[cc.place, item.done && cc.placeDone]}>
            {item.done ? <Check size={22} strokeWidth={3} color={brand.ink} /> : null}
          </View>
        ))}
      </View>
      <Text style={cc.title}>Complete your Passport</Text>
      <Text style={cc.sub}>{done} of {total} done</Text>
      <View style={cc.items}>
        {items.filter((i) => !i.done).slice(0, 2).map((item) => (
          <View key={item.label} style={cc.item}>
            <Plus size={19} strokeWidth={2.5} color={brand.ink} />
            <Text style={cc.itemText}>{item.label}</Text>
          </View>
        ))}
      </View>
      <Pressable accessibilityRole="button" style={({ pressed }) => [cc.btn, pressed && cc.pressed]} onPress={onOpenSettings}>
        <Text style={cc.btnText}>Finish setup</Text>
        <ArrowRight size={19} strokeWidth={2.4} color={brand.paper} />
      </Pressable>
    </View>
  );
}

const cc = StyleSheet.create({
  pressed: { opacity: 0.92, transform: [{ scale: 0.975 }] },
  card: { marginHorizontal: 16, marginTop: 14, padding: 22, borderRadius: corner.card, backgroundColor: brand.tint },
  close: { position: 'absolute', top: 10, right: 10, width: avatar.s48, height: avatar.s48, alignItems: 'center', justifyContent: 'center', zIndex: 1 },
  places: { flexDirection: 'row', gap: 6, marginBottom: 20, marginLeft: 4 },
  place: { width: 44, height: 44, borderRadius: 11, borderWidth: 2, borderStyle: 'dashed', borderColor: brand.ink, alignItems: 'center', justifyContent: 'center', transform: [{ rotate: TILT_DEG }] },
  placeDone: { borderStyle: 'solid', borderColor: brand.orange, backgroundColor: brand.orange },
  title: { ...voice.section, color: brand.ink },
  sub: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.ink, marginTop: 2 },
  items: { marginTop: 14, gap: 8 },
  item: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  itemText: { ...voice.button, color: brand.ink, flexShrink: 1 },
  btn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', alignSelf: 'flex-start', gap: 8, minHeight: 50, marginTop: 20, paddingHorizontal: 22, paddingVertical: 12, borderRadius: 25, backgroundColor: brand.ink },
  btnText: { ...voice.button, color: brand.paper },
});
