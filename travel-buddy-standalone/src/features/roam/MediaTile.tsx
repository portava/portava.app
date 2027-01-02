import React from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { Image as ImageIcon, Play } from 'lucide-react-native';
import { brand, corner } from '../../theme/brand.ts';
import { choice } from '../../components/ui/formKit.tsx';

/** The server calls a photo an image. */
export const kindWord = (kind: string) => (kind === 'image' ? 'photo' : kind);

/** One picture or clip of a recap. The server hands it out only when it is opened, so the tile says what it is and shows no preview. */
export function MediaTile({ kind, label, disabled = false, onPress }: { kind: string; label: string; disabled?: boolean; onPress: () => void }) {
  const video = kind === 'video', Icon = video ? Play : ImageIcon, on = video ? brand.ink : brand.paper;
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [tiles.tile, video && tiles.video, disabled && tiles.off, pressed && choice.pressed]}>
      <Icon size={34} strokeWidth={2} color={on} />
      <Text style={[tiles.words, { color: on }]}>{label}</Text>
    </Pressable>
  );
}

export const tiles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  tile: { flexGrow: 1, flexBasis: 140, maxWidth: 344, minHeight: 148, justifyContent: 'space-between', gap: 16, borderRadius: corner.tile, padding: 16, backgroundColor: brand.ink },
  video: { backgroundColor: brand.orange },
  off: { opacity: 0.45 },
  words: { fontSize: 18, lineHeight: 22, fontWeight: '800', letterSpacing: -0.5 },
});
