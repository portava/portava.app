import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { MapPin, Calendar, User as UserIcon } from 'lucide-react-native';
import type { OwnProfile, PublicProfile } from '../types/models.ts';
import { color, space, radius, type as t } from '../theme/tokens.ts';
import { TranslatedContent } from './TranslatedContent.tsx'; import { codeLabel, codeText, formatDate, placeWithCountry, tr } from '../i18n/index.ts';

const INTEREST_LABEL: Record<string, string> = {
  nightlife: codeLabel('nightlife'), food: codeLabel('food'), beach: codeLabel('beach'), luxury: codeLabel('luxury'),
  culture: codeLabel('culture'), adventure: codeLabel('adventure'), wellness: codeLabel('wellness'),
  photography: codeLabel('photography'), backpacking: codeLabel('backpacking'), shopping: codeLabel('shopping'),
  business: codeLabel('business'), dating: tr('ui.social'), events: codeLabel('events'),
};

const TRAVEL_STYLE_LABEL: Record<string, string> = {
  solo: tr('ui.soloTraveler'), couple: tr('ui.couple'), group: tr('ui.groupTraveler'), business: tr('ui.businessTraveler'),
};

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
    ? formatDate(profile.createdAt, { month: 'long', year: 'numeric' })
    : null;

  const bio = profile.bio;
  const homeCity = profile.homeCity;
  const homeCountry = profile.homeCountry;

  const hasContent = bio || homeCity || style || interests.length > 0 || joined;

  if (!hasContent) {
    return (
      <View style={ab.empty}>
        <Text style={ab.emptyTitle}>{tr('ui.nothingHereYet')}</Text>
        {isOwner && (
          <Pressable accessibilityRole="button" style={ab.editBtn} onPress={openSettings}>
            <Text style={ab.editBtnText}>{tr('ui.addProfileDetails')}</Text>
          </Pressable>
        )}
      </View>
    );
  }

  return (
    <View style={ab.wrap}>
      {bio ? (
        <View style={ab.section}>
          <Text style={ab.sectionLabel}>{tr('ui.bio')}</Text>
          <TranslatedContent entityType="bio" entityId={profile.id} field="bio" original={bio} style={ab.bio}><Text style={ab.bio}>{bio}</Text></TranslatedContent>
        </View>
      ) : null}

      {(homeCity || homeCountry) ? (
        <View style={ab.section}>
          <Text style={ab.sectionLabel}>{tr('ui.homeBase')}</Text>
          <View style={ab.row}>
            <MapPin size={14} color={color.deep} />
            <Text style={ab.value}>{placeWithCountry(homeCity, homeCountry)}</Text>
          </View>
        </View>
      ) : null}

      {style ? (
        <View style={ab.section}>
          <Text style={ab.sectionLabel}>{tr('ui.travelStyle')}</Text>
          <View style={ab.row}>
            <UserIcon size={14} color={color.ink} />
            <Text style={ab.value}>{TRAVEL_STYLE_LABEL[style] ?? codeText(style)}</Text>
          </View>
        </View>
      ) : null}

      {interests.length > 0 ? (
        <View style={ab.section}>
          <Text style={ab.sectionLabel}>{tr('ui.interests')}</Text>
          <View style={ab.chips}>
            {interests.map((i) => (
              <View key={i} style={ab.chip}>
                <Text style={ab.chipText}>{INTEREST_LABEL[i] ?? codeText(i)}</Text>
              </View>
            ))}
          </View>
        </View>
      ) : null}

      {joined ? (
        <View style={ab.section}>
          <Text style={ab.sectionLabel}>{tr('ui.memberSince')}</Text>
          <View style={ab.row}>
            <Calendar size={14} color={color.faint} />
            <Text style={ab.value}>{joined}</Text>
          </View>
        </View>
      ) : null}

      {isOwner && (
        <Pressable accessibilityRole="button" style={ab.editBtn} onPress={openSettings}>
          <Text style={ab.editBtnText}>{tr('ui.editInPassportSettings')}</Text>
        </Pressable>
      )}
    </View>
  );
}

const ab = StyleSheet.create({
  wrap: { paddingHorizontal: space.lg, paddingTop: space.md, gap: space.lg },
  section: { gap: space.sm },
  sectionLabel: { fontFamily: 'Courier', fontSize: 10, fontWeight: '700', letterSpacing: 1.5, color: color.mute },
  bio: { ...t.body, color: color.ink, lineHeight: 22 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  value: { ...t.bodyStrong, color: color.ink },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    backgroundColor: color.paperRaised, borderRadius: radius.pill,
    paddingHorizontal: 12, paddingVertical: 5,
    borderWidth: 1, borderColor: color.haze,
  },
  chipText: { ...t.small, color: color.ink, fontWeight: '600' },
  empty: { paddingTop: space.xxxl, alignItems: 'center', gap: space.md },
  emptyTitle: { ...t.body, color: color.mute },
  editBtn: {
    marginTop: space.md, borderWidth: 1, borderColor: color.haze,
    borderRadius: radius.pill, paddingHorizontal: space.xl, paddingVertical: space.md,
    alignSelf: 'center',
  },
  editBtnText: { ...t.bodyStrong, color: color.ink },
});
