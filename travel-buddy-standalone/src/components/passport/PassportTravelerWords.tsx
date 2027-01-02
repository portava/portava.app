/**
 * PassportTravelerWords: who this traveler is, in sentences set large on ink. The words are theirs (`travelerWords.ts`);
 * a new owner is asked for them, a visitor sees nothing in their place, and never with whom the traveler goes.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Pencil } from 'lucide-react-native';
import type { OwnProfile, PublicProfile } from '../../types/models.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { travelerSentences } from './travelerWords.ts';

interface Props {
  profile: OwnProfile | PublicProfile;
  /** Owner only: to the profile editor. Without it the page is read by somebody else. */
  onEdit?: () => void;
}

export function PassportTravelerWords({ profile, onEdit }: Props) {
  const { fontScale } = useWindowDimensions();
  const place = ('currentCity' in profile && profile.currentCity) || profile.homeCity;
  const sentences = travelerSentences(profile, place, !onEdit);
  if (sentences.length === 0 && !onEdit) return null;
  const size = fontScale > 1.3 ? s.smaller : null;
  return (
    <View style={s.panel} testID="passport-traveler-words">
      {sentences.length > 0 ? sentences.map(({ key, lead, words }) => (
        <Text key={key} style={[s.words, size]}><Text style={s.lead}>{lead} </Text>{words}.</Text>
      )) : <Text style={[s.words, size]}><Text style={s.lead}>Say</Text> how you travel, what you speak and who you hope to meet.</Text>}
      {onEdit ? (
        <Pressable accessibilityRole="button" accessibilityLabel={sentences.length > 0 ? 'Edit how you travel' : 'Add how you travel'} onPress={onEdit} style={({ pressed }) => [s.edit, pressed && s.pressed]}>
          <Pencil size={18} strokeWidth={2.4} color={brand.ink} />
          <Text style={s.editText}>{sentences.length > 0 ? 'Edit' : 'Add yours'}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  panel: { marginHorizontal: 16, marginTop: 14, borderRadius: corner.card, backgroundColor: brand.ink, paddingHorizontal: 22, paddingTop: 26, paddingBottom: 22, gap: 14 },
  words: { ...voice.section, fontSize: 26, lineHeight: 31, color: brand.paper },
  // The text is large already. At the largest setting it would leave two words on a line.
  smaller: { fontSize: 20, lineHeight: 25 },
  lead: { color: '#9A9AA3' },
  edit: { flexDirection: 'row', alignItems: 'center', gap: 9, alignSelf: 'flex-start', minHeight: 48, marginTop: 8, paddingHorizontal: 20, borderRadius: 24, backgroundColor: brand.paper },
  editText: { ...voice.button, color: brand.ink },
  pressed: { opacity: 0.92, transform: [{ scale: 0.975 }] },
});
