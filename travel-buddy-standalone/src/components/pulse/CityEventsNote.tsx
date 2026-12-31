import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { RefreshCw } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';

/** In the place of the city's list, while the line above already shows what Live Pulse knows: it is on its way, or it did not come. */
export function CityEventsNote({ onRetry }: { onRetry?: () => void }) {
  return (
    <View style={s.note}>
      <Text accessibilityRole="header" style={s.title}>{onRetry ? 'City events are not loading' : 'Loading city events…'}</Text>
      {onRetry && (
        <>
          <Text style={s.text}>Check your connection and try again.</Text>
          <Pressable accessibilityRole="button" onPress={onRetry} style={({ pressed }) => [s.button, pressed && s.pressed]}>
            <RefreshCw size={18} strokeWidth={2.3} color={brand.paper} />
            <Text style={s.buttonText}>Try again</Text>
          </Pressable>
        </>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  note: { marginHorizontal: 16, marginTop: 34, padding: 22, gap: 6, borderRadius: corner.card, backgroundColor: brand.tint, alignItems: 'flex-start' },
  title: { ...voice.card, color: brand.ink },
  text: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.ink },
  button: { minHeight: 50, flexDirection: 'row', alignItems: 'center', gap: 9, borderRadius: 25, paddingHorizontal: 20, paddingVertical: 12, marginTop: 8, backgroundColor: brand.ink },
  buttonText: { ...voice.button, color: brand.paper },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.9 },
});
