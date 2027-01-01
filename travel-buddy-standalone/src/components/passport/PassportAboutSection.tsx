/**
 * PassportAboutSection — About / Languages / Travel Style / Interests: what a person says of themselves, set large
 * on paper. Hidden entirely when no data exists.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import type { OwnProfile, PublicProfile } from '../../types/models.ts';
import { brand, voice } from '../../theme/brand.ts';

type AnyProfile = OwnProfile | PublicProfile;

const INTEREST_LABEL: Record<string, string> = {
  nightlife: 'Nightlife', food: 'Food', beach: 'Beach', luxury: 'Luxury',
  culture: 'Culture', adventure: 'Adventure', wellness: 'Wellness',
  photography: 'Photography', backpacking: 'Backpacking', shopping: 'Shopping',
  business: 'Business', dating: 'Social', events: 'Events',
};

interface FieldRowProps {
  label: string;
  value: string;
}

function DossierField({ label, value }: FieldRowProps) {
  return (
    <View style={f.row}>
      <Text style={f.label}>{label}</Text>
      <Text style={f.value}>{value.charAt(0).toUpperCase() + value.slice(1)}</Text>
    </View>
  );
}

const f = StyleSheet.create({
  row: { gap: 2, paddingVertical: 14, borderTopWidth: 1, borderTopColor: brand.line },
  label: { ...voice.print, fontSize: 13, color: brand.secondary },
  value: { fontSize: 18, lineHeight: 24, fontWeight: '700', letterSpacing: -0.4, color: brand.ink },
});

interface Props {
  profile: AnyProfile;
  isOwner?: boolean;
  onEdit?: () => void;
}

export function PassportAboutSection({ profile, isOwner, onEdit }: Props) {
  const bio = profile.bio;
  const interests = profile.interests ?? [];
  const travelStyle = profile.travelStyle;

  // Fields only available on OwnProfile
  const spokenLanguages = 'spokenLanguages' in profile
    ? (profile.spokenLanguages as string[] | null | undefined)
    : null;
  const travelStyles = 'travelStyles' in profile
    ? (profile.travelStyles as string[] | null | undefined)
    : null;
  const travelPace = 'travelPace' in profile
    ? (profile.travelPace as string | null | undefined)
    : null;

  const hasAnyData =
    !!bio ||
    interests.length > 0 ||
    !!travelStyle ||
    (spokenLanguages && spokenLanguages.length > 0) ||
    (travelStyles && travelStyles.length > 0) ||
    !!travelPace;

  if (!hasAnyData) return null;

  return (
    <View style={s.section}>
      <View style={s.heading}>
        <Text style={s.headingTitle} accessibilityRole="header">About</Text>
        {isOwner && onEdit ? (
          <Pressable accessibilityRole="button" onPress={onEdit} hitSlop={8} style={({ pressed }) => [s.edit, pressed && s.pressed]}>
            <Text style={s.editLink}>Edit</Text>
          </Pressable>
        ) : null}
      </View>
      {bio ? <Text style={s.bio}>{bio}</Text> : null}

      <View style={s.fields}>
        {spokenLanguages && spokenLanguages.length > 0 ? (
          <DossierField label="Languages" value={spokenLanguages.join(', ')} />
        ) : null}

        {(travelStyles && travelStyles.length > 0) ? (
          <DossierField label="Travel style" value={travelStyles.join(', ')} />
        ) : travelStyle ? (
          <DossierField label="Travel style" value={travelStyle} />
        ) : null}

        {travelPace ? (
          <DossierField label="Travel pace" value={travelPace} />
        ) : null}

        {interests.length > 0 ? (
          <DossierField label="Interests" value={interests.map((interest) => INTEREST_LABEL[interest] ?? interest).join(', ')} />
        ) : null}
      </View>

    </View>
  );
}

const s = StyleSheet.create({
  section: { marginHorizontal: 20, gap: 14 },
  heading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 44 },
  headingTitle: { ...voice.card, color: brand.ink },
  edit: { minHeight: 44, minWidth: 72, paddingHorizontal: 20, borderRadius: 22, backgroundColor: brand.soft, alignItems: 'center', justifyContent: 'center' },
  editLink: { ...voice.button, fontSize: 15, color: brand.ink },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
  bio: { fontSize: 22, lineHeight: 30, fontWeight: '600', letterSpacing: -0.6, color: brand.ink },
  fields: { gap: 0 },
});
