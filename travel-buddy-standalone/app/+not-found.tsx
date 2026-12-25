/** Where a link leads that names no page: an old address, or one typed wrong. */
import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Stack, router } from 'expo-router';
import { Compass } from 'lucide-react-native';
import { EmptyState } from '../src/components/ui/EmptyState.tsx';
import { color } from '../src/theme/tokens.ts'; import { tr } from '../src/i18n/index.ts';

export default function NotFoundScreen() {
  return (
    <View style={styles.page}>
      <Stack.Screen options={{ title: tr('ui.pageNotFound') }} />
      <EmptyState
        icon={Compass}
        title={tr('ui.pageNotFound')}
        description={tr('ui.linkMayBeOldOrIncomplete')}
        primaryAction={{ label: tr('ui.goToStartPage'), onPress: () => router.replace('/') }}
      />
    </View>
  );
}

const styles = StyleSheet.create({ page: { flex: 1, justifyContent: 'center', backgroundColor: color.paper } });
