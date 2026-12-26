/** Where a link leads that names no page: an old address, or one typed wrong. */
import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Stack, router } from 'expo-router';
import { Compass } from 'lucide-react-native';
import { EmptyState } from '../src/components/ui/EmptyState.tsx';
import { color } from '../src/theme/tokens.ts';

export default function NotFoundScreen() {
  return (
    <View style={styles.page}>
      <Stack.Screen options={{ title: 'Page not found' }} />
      <EmptyState
        icon={Compass}
        title="Page not found"
        description="The link may be old or incomplete."
        primaryAction={{ label: 'Go to the start page', onPress: () => router.replace('/') }}
      />
    </View>
  );
}

const styles = StyleSheet.create({ page: { flex: 1, justifyContent: 'center', backgroundColor: color.paper } });
