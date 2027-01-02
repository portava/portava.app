import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { Pencil, UserRound } from 'lucide-react-native';
import type { OwnProfile, PublicProfile } from '../types/models.ts';
import { brand, voice } from '../theme/brand.ts';
import { AboutFact, AboutWords } from './profile/AboutFacts.tsx';
import { capital, interestWord } from './profile/interestLabels.ts';
import { TranslatedContent } from './TranslatedContent.tsx';
import { EmptyState } from './ui/EmptyState.tsx';

const TRAVEL_STYLE_LABEL: Record<string, string> = {
  solo: 'Solo Traveler', couple: 'Couple', group: 'Group Traveler', business: 'Business Traveler',
};

/** A person in their own words: the bio set large, and under it the facts. */
export function AboutTab({
  profile,
  isOwner,
}: {
  profile: OwnProfile | PublicProfile;
  isOwner: boolean;
}) {
  const openSettings = () => router.push('/profile/edit');
  const interests = profile.interests ?? [];
  const style = profile.travelStyle;
  const joined = profile.createdAt
    ? new Date(profile.createdAt).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
    : null;

  const bio = profile.bio;
  const homeCity = profile.homeCity;
  const homeCountry = profile.homeCountry;

  const hasContent = bio || homeCity || style || interests.length > 0 || joined;

  if (!hasContent) {
    return (
      <EmptyState icon={UserRound} title="Nothing here yet"
        primaryAction={isOwner ? { label: 'Add profile details', onPress: openSettings } : undefined} />
    );
  }

  return (
    <View style={ab.wrap}>
      {bio ? (
        <TranslatedContent entityType="bio" entityId={profile.id} field="bio" original={bio} style={ab.bio}><Text style={ab.bio}>{bio}</Text></TranslatedContent>
      ) : null}

      <View>
        {(homeCity || homeCountry) ? (
          <AboutFact label="Home base">{[homeCity, homeCountry].filter(Boolean).join(', ')}</AboutFact>
        ) : null}
        {style ? <AboutFact label="Travel style">{TRAVEL_STYLE_LABEL[style] ?? capital(style)}</AboutFact> : null}
        {interests.length > 0 ? (
          <AboutWords label="Interests" words={interests.map(interestWord)} />
        ) : null}
        {joined ? <AboutFact label="Member since">{joined}</AboutFact> : null}
      </View>

      {isOwner && (
        <Pressable accessibilityRole="button" style={({ pressed }) => [ab.edit, pressed && ab.pressed]} onPress={openSettings}>
          <Pencil size={18} strokeWidth={2.3} color={brand.ink} />
          <Text style={ab.editWords}>Edit in Passport Settings</Text>
        </Pressable>
      )}
    </View>
  );
}

const ab = StyleSheet.create({
  wrap: { paddingTop: 4, gap: 22 },
  bio: { ...voice.section, fontWeight: '700', letterSpacing: -0.8, color: brand.ink },
  edit: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, minHeight: 52, borderRadius: 26, paddingHorizontal: 22, paddingVertical: 12, backgroundColor: brand.soft, alignSelf: 'flex-start' },
  editWords: { ...voice.button, color: brand.ink, flexShrink: 1 },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
});
