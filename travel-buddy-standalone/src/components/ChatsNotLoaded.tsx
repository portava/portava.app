import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { brand } from '../theme/brand.ts';

/** Above a list of chats that is not the whole list. The server names what it left out in `degraded`; "no chats" is then not a fact. */
export function ChatsNotLoaded({ onRetry, text = 'Some chats could not be loaded.' }: { onRetry: () => void; text?: string }) {
  return (
    <View style={s.row}>
      <Text accessibilityRole="alert" style={s.text}>{text}</Text>
      <Pressable onPress={onRetry} accessibilityRole="button" accessibilityLabel="Retry loading chats" style={({ pressed }) => [s.retry, pressed && s.pressed]}>
        <Text style={s.retryText}>Try again</Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 12, rowGap: 6, marginHorizontal: 16, marginVertical: 6, borderRadius: 20, backgroundColor: brand.soft, paddingLeft: 16, paddingRight: 6, paddingVertical: 6 },
  text: { fontSize: 14, lineHeight: 19, fontWeight: '500', letterSpacing: -0.1, color: brand.ink, flexShrink: 1 },
  retry: { minHeight: 44, borderRadius: 22, justifyContent: 'center', paddingHorizontal: 16, backgroundColor: brand.paper },
  retryText: { fontSize: 14, lineHeight: 18, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },
  pressed: { opacity: 0.82, transform: [{ scale: 0.975 }] },
});
