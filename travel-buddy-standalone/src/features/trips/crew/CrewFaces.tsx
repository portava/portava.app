/**
 * The people of a trip, as faces on its boarding pass. Tapping them opens the list of members the trip's chat has.
 *
 * When the members cannot be read there is no number and no face, only the way to the list, which says what went wrong.
 */
import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Users } from 'lucide-react-native';
import { Avatar } from '../../../components/ui/Avatar.tsx';
import { useBlockedIds } from '../../../context/BlockedIdsContext.tsx';
import { primaryIdentityText } from '../../../lib/displayIdentity.ts';
import { getTripMembers, type FriendUser } from '../../../services/friends.ts';
import { brand } from '../../../theme/brand.ts';
import { avatar } from '../../../theme/tokens.ts';

const SHOWN = 4;
const nameOf = (user: FriendUser) => primaryIdentityText({ name: user.name, handle: user.handle }).replace(/^@/, '');

export function CrewFaces({ tripId, refreshKey, onOpen }: { tripId: string; /** Read again when it changes. */ refreshKey?: number; onOpen: () => void }) {
  const [crew, setCrew] = useState<FriendUser[] | null>(null);
  const [answered, setAnswered] = useState(false);
  const { blockedIds, blockerIds } = useBlockedIds();
  useEffect(() => {
    let current = true;
    getTripMembers(tripId)
      .then((result) => { if (current && result.ok && Array.isArray(result.data?.members)) setCrew(result.data.members); })
      .catch(() => {})
      .finally(() => { if (current) setAnswered(true); });
    return () => { current = false; };
  }, [tripId, refreshKey]);

  const people = (crew ?? []).filter((user) => user?.id && !blockedIds.has(user.id) && !blockerIds.has(user.id));
  if (people.length === 0) {
    return answered ? (
      <Pressable accessibilityRole="button" accessibilityLabel="Who is on this trip" onPress={onOpen} style={({ pressed }) => [s.row, pressed && s.pressed]} testID="trip-crew-faces">
        <Users size={22} strokeWidth={2.2} color={brand.paper} />
        <Text style={s.words}>Who is on this trip</Text>
      </Pressable>
    ) : null;
  }
  const more = people.length - SHOWN;
  // The reader is on it too, and the server leaves them out of the list. Counted as the list behind this counts.
  const words = `${(crew ?? []).length + 1} on this trip`;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Who is on this trip" accessibilityValue={{ text: people.map(nameOf).join(', ') }}
      onPress={onOpen} style={({ pressed }) => [s.row, pressed && s.pressed]} testID="trip-crew-faces">
      <View style={s.faces}>
        {people.slice(0, more === 1 ? SHOWN + 1 : SHOWN).map((user, at) => (
          <View key={user.id} style={[s.ring, at > 0 && s.over]}>
            <Avatar uri={user.avatarUrl} name={nameOf(user)} size={avatar.s40} />
          </View>
        ))}
        {more > 1 ? <View aria-hidden style={[s.ring, s.over, s.more]}><Text style={s.moreText} maxFontSizeMultiplier={1.2}>+{more}</Text></View> : null}
      </View>
      <Text style={s.words}>{words}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 6, minHeight: 48, flexShrink: 1 },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  faces: { flexDirection: 'row' },
  ring: { borderRadius: 24, borderWidth: 3, borderColor: brand.ink, backgroundColor: brand.ink },
  /** Far enough to read as a group, not so far that the letters of somebody without a picture are cut. */
  over: { marginLeft: -9 },
  more: { width: avatar.s46, height: avatar.s46, borderRadius: avatar.s46 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.inkLine },
  moreText: { fontSize: 14, fontWeight: '800', letterSpacing: -0.3, color: brand.paper },
  words: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.paper, flexShrink: 1, marginLeft: 3 },
});
