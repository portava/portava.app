/**
 * Above rows that stayed on the screen after a failed request. Without it a list
 * that is hours old looks like the current one.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { CloudOff } from 'lucide-react-native';
import { brand, voice } from '../../theme/brand.ts';
import { radius } from '../../theme/tokens.ts';
import { choice } from './formKit.tsx';

export function ListNotRefreshed({ onRetry }: { onRetry: () => void }) {
  return (
    <View style={styles.row}>
      <CloudOff size={22} color={brand.ink} strokeWidth={2.2} />
      <Text style={styles.text}>The last request failed. These rows were read before it.</Text>
      <Pressable onPress={onRetry} hitSlop={12} accessibilityRole="button" accessibilityLabel="Try again" style={({ pressed }) => [styles.button, pressed && choice.pressed]}>
        <Text style={styles.retry}>Try again</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 10, marginVertical: 8,
    borderRadius: 22, backgroundColor: brand.soft, paddingLeft: 16, paddingRight: 12, paddingVertical: 12,
  },
  text: { flex: 1, minWidth: 150, fontSize: 15, lineHeight: 20, fontWeight: '500', letterSpacing: -0.2, color: brand.ink },
  button: { minHeight: 44, justifyContent: 'center', borderRadius: radius.pill, backgroundColor: brand.ink, paddingHorizontal: 18, paddingVertical: 10 },
  retry: { ...voice.button, fontSize: 15, color: brand.paper },
});
