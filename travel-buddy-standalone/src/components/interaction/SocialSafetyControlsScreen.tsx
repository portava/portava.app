import React, { useCallback, useEffect, useState } from 'react';
import { Alert, View, Text, FlatList, StyleSheet } from 'react-native';
import { PeopleSkeleton, PersonRow, RoundAction, peopleList } from '../profile/PersonRow.tsx';
import { returnToPreviousScreen } from '../ui/RouteBackButton.tsx';
import { AppHeader } from '../ui/AppHeader.tsx';
import { ErrorState } from '../ui/ErrorState.tsx';
import { getBlockList, unblockUser, type BlockedUser } from '../../services/blocks.ts';
import { useBlockedIds } from '../../context/BlockedIdsContext.tsx';
import { brand, voice } from '../../theme/brand.ts'; import { primaryIdentityText, handleUnderName } from '../../lib/displayIdentity.ts';
import { useNavBarScrollHandler } from '../../hooks/useNavBarCollapse.ts';
import { PlainBottomFiller } from '../../hooks/useBottomInset.ts';

export function SocialSafetyControlsScreen() {
  const { removeBlock } = useBlockedIds();
  const navBarScrollHandler = useNavBarScrollHandler();
  const [blocked, setBlocked] = useState<BlockedUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [unread, setUnread] = useState(false);
  const [unblocking, setUnblocking] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const res = await getBlockList();
    setLoading(false);
    setUnread(!res.ok);
    if (res.ok && res.data) setBlocked(res.data);
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function handleUnblock(userId: string) {
    setUnblocking(userId);
    const res = await unblockUser(userId);
    setUnblocking(null);
    if (res.ok) {
      removeBlock(userId);
      setBlocked((prev) => prev.filter((u) => u.id !== userId));
    } else {
      Alert.alert('Could not unblock', 'Try again in a moment.');
    }
  }

  return (
    <View style={{ flex: 1, backgroundColor: brand.paper }}>
      <AppHeader variant="detail" title="Safety & Privacy" onBack={() => returnToPreviousScreen('/settings')} />
      <Text accessibilityRole="header" style={s.sectionTitle}>Blocked accounts</Text>
      {loading ? (
        <PeopleSkeleton label="Loading blocked accounts" rows={3} action />
      ) : unread ? (
        <ErrorState message="Your blocked accounts could not be loaded." onRetry={() => { void load(); }} />
      ) : blocked.length === 0 ? (
        <Text style={s.empty}>No blocked accounts</Text>
      ) : (
        <FlatList
          data={blocked}
          keyExtractor={(item) => item.id}
          contentContainerStyle={peopleList.content}
          onScroll={navBarScrollHandler}
          scrollEventThrottle={16}
          ListFooterComponent={<PlainBottomFiller />}
          renderItem={({ item }) => (
            <PersonRow
              avatarUrl={item.avatarUrl}
              initialsOf={primaryIdentityText(item, '')}
              name={primaryIdentityText(item, 'Unknown')}
              handle={handleUnderName(item)}
              action={<RoundAction label="Unblock" busy={unblocking === item.id} onPress={() => { void handleUnblock(item.id); }} />}
            />
          )}
        />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  sectionTitle: { ...voice.section, color: brand.ink, paddingHorizontal: 20, paddingTop: 12, paddingBottom: 4 },
  empty: { fontSize: 17, lineHeight: 25, letterSpacing: -0.25, color: brand.secondary, paddingHorizontal: 20, paddingTop: 8 },
});
