import React, { useCallback } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { ArrowLeft } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { TelegraphInboxScreen } from '../../src/components/TelegraphInboxScreen';
import { AppHeader } from '../../src/components/ui/AppHeader';
import { postCompassFrontloadEvent } from '../../src/services/compass';
import { TelegraphClock } from '../../src/features/telegraph/ui/PageParts';
import { RoundButton } from '../../src/features/telegraph/ui/RoundButton';
import { useTelegraphPalette } from '../../src/features/telegraph/theme/telegraphTheme';

/** The app's own header is paper. On a phone in the dark scheme the inbox below it is dark, and the bar stood there like a lamp. */
function InboxBar({ onBack }: { onBack: () => void }) {
  const p = useTelegraphPalette();
  const { top } = useSafeAreaInsets();
  if (p.scheme !== 'dark') return <AppHeader variant="detail" quiet title="Messages" onBack={onBack} />;
  return (
    <View style={[s.bar, { backgroundColor: p.surface, paddingTop: Platform.OS === 'web' ? top + 12 : Math.max(top + 4, 54) }]}>
      <TelegraphClock />
      <RoundButton accessibilityLabel="Back" onPress={onBack}><ArrowLeft size={22} color={p.recvText} strokeWidth={2.3} /></RoundButton>
      <Text accessibilityRole="header" style={[s.name, { color: p.recvText }]} numberOfLines={1}>Messages</Text>
    </View>
  );
}

const s = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingBottom: 8 },
  name: { flex: 1, minWidth: 0, fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.35 },
});

export default function MessagesTab() {
  useFocusEffect(useCallback(() => {
    postCompassFrontloadEvent({ eventType: 'navigation', screen: 'messages' }).catch(() => {});
  }, []));

  return (
    <>
      <InboxBar onBack={() => returnToPreviousScreen('/')} />
      <TelegraphInboxScreen topInset={0} />
    </>
  );
}
