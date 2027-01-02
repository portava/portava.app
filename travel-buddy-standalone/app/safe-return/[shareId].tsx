/**
 * Safe Return live share — /safe-return/:shareId (TRUST-F10)
 *
 * Where a trusted contact lands from the `location.live_share_started`
 * notification (in-app row and push both carry actionUrl
 * `/safe-return/<shareId>`, api-server NotificationTemplateService) or a shared
 * link. Mounts LiveShareRecipientView, which reads
 * GET /api/safe-return/live-share/:shareId — recipient-only on the server
 * (requireSafeReturnRecipient), approximate area only, never exact GPS.
 */
import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppHeader } from '../../src/components/ui/AppHeader.tsx';
import { LiveShareRecipientView } from '../../src/components/safeReturn/LiveShareRecipientView.tsx';
import { safety } from '../../src/components/safeReturn/safetyKit.tsx';
import { brand } from '../../src/theme/brand.ts';

export default function SafeReturnLiveShareScreen() {
  const insets = useSafeAreaInsets();
  const { shareId } = useLocalSearchParams<{ shareId: string }>();
  const id = typeof shareId === 'string' ? shareId.trim() : '';

  return (
    <View style={[styles.container, { paddingBottom: insets.bottom }]}>
      <AppHeader variant="detail" quiet title="Live location" onBack={() => returnToPreviousScreen('/')} />
      {id ? (
        <LiveShareRecipientView shareId={id} onOpenShare={(next) => router.replace(`/safe-return/${next}`)} />
      ) : (
        <View style={styles.center} testID="live-share-bad-link">
          <Text style={safety.chapter}>This link is incomplete. Open the live share from your notification again.</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: brand.paper },
  center: { ...StyleSheet.flatten(safety.column), flex: 1, justifyContent: 'center', padding: 24 },
});
