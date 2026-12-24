import React, { useState, useEffect } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { X } from 'lucide-react-native';
import type { OwnProfile } from '../types/models.ts';
import { color, space, radius, type as t } from '../theme/tokens.ts';
import { resolveProfileCompletionDismissedKey } from '../services/profileCompletionDismissal.ts'; import { tr } from '../i18n/index.ts';

interface CheckItem { label: string; done: boolean; }

function checks(profile: OwnProfile): CheckItem[] {
  return [
    { label: tr('profile.addProfilePhoto'), done: Boolean(profile.avatarUrl) },
    { label: tr('profile.chooseUsername'), done: Boolean(profile.username) },
    { label: tr('profile.addBio'), done: Boolean(profile.bio?.trim()) },
    { label: tr('profile.addHomeBase'), done: Boolean(profile.homeCity) },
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
      <View style={cc.top}>
        <View style={{ flex: 1 }}>
          <Text style={cc.title}>{tr('profile.completeYourPassport')}</Text>
          <Text style={cc.sub}>{tr('profile.done', { done, total })}</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('profile.dismissPassportCompletionReminder')} onPress={dismiss} hitSlop={8}><X size={16} color={color.mute} /></Pressable>
      </View>
      <View style={cc.track}>
        <View style={[cc.fill, { width: `${(done / total) * 100}%` }]} />
      </View>
      <View style={cc.items}>
        {items.filter((i) => !i.done).slice(0, 2).map((item) => (
          <Text key={item.label} style={cc.item}>· {item.label}</Text>
        ))}
      </View>
      <Pressable style={cc.btn} onPress={onOpenSettings}>
        <Text style={cc.btnText}>{tr('profile.finishSetup')}</Text>
      </Pressable>
    </View>
  );
}

const cc = StyleSheet.create({
  card: {
    marginHorizontal: space.lg, marginTop: space.md,
    backgroundColor: color.paperRaised, borderRadius: radius.lg,
    borderWidth: 1, borderColor: color.haze,
    padding: space.md, gap: space.sm,
  },
  top: { flexDirection: 'row', alignItems: 'flex-start' },
  title: { ...t.bodyStrong, color: color.ink },
  sub: { ...t.small, color: color.mute },
  track: { height: 4, backgroundColor: color.haze, borderRadius: 2, overflow: 'hidden' },
  fill: { height: 4, backgroundColor: color.signal, borderRadius: 2 },
  items: { gap: 2 },
  item: { ...t.small, color: color.mute },
  btn: {
    alignSelf: 'flex-start', backgroundColor: color.ink,
    borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 6,
  },
  btnText: { ...t.small, color: color.onInk, fontWeight: '700' },
});
