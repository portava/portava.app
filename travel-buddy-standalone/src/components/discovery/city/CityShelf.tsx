import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { ArrowUpRight } from 'lucide-react-native';
import { brand, corner, voice } from '../../../theme/brand.ts';
import { useWordGrowth } from '../../../theme/textRoom.ts';
import { avatar } from '../../../theme/tokens.ts';

interface ShelfTitleProps {
  title: string;
  /** One plain sentence under it. */
  note?: string;
  /** The page that holds all of it. */
  all?: { label: string; onPress: () => void };
  onInk?: boolean;
}

/** The head of a section of the city page. */
export function ShelfTitle({ title, note, all, onInk = false }: ShelfTitleProps) {
  const words = onInk ? brand.paper : brand.ink, most = useWordGrowth()(title, 32, all ? 104 : 44);
  return (
    <View style={s.head}>
      <View style={s.words}>
        <Text accessibilityRole="header" style={[s.title, { color: words }]} maxFontSizeMultiplier={most}>{title}</Text>
        {note ? <Text style={[s.note, onInk && s.noteOnInk]}>{note}</Text> : null}
      </View>
      {all ? (
        <Pressable accessibilityRole="link" accessibilityLabel={all.label} onPress={all.onPress} hitSlop={6}
          style={({ pressed }) => [s.all, onInk && s.allOnInk, pressed && s.pressed]}>
          <ArrowUpRight size={22} strokeWidth={2.3} color={onInk ? brand.ink : brand.paper} />
        </Pressable>
      ) : null}
    </View>
  );
}

/** One section did not load. It says so in its own place, and the rest of the page goes on. */
export function ShelfMissing({ text, onRetry, testID }: { text: string; onRetry: () => void; testID?: string }) {
  return (
    <View style={s.missing} testID={testID}>
      <Text style={s.missingText}>{text}</Text>
      <Pressable accessibilityRole="button" onPress={onRetry} style={({ pressed }) => [s.retry, pressed && s.pressed]}>
        <Text style={s.retryText}>Try again</Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingBottom: 16 },
  words: { flex: 1, minWidth: 0, gap: 4 },
  title: { ...voice.section, fontSize: 32, lineHeight: 35, letterSpacing: -1.2 },
  note: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },
  noteOnInk: { color: brand.onInk },
  all: { width: avatar.s52, height: avatar.s52, borderRadius: avatar.s52 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.ink },
  allOnInk: { backgroundColor: brand.orange },
  missing: { marginHorizontal: 16, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, paddingVertical: 14, paddingLeft: 18, paddingRight: 14, borderRadius: corner.ticket, backgroundColor: brand.tint },
  missingText: { flexGrow: 1, flexBasis: 170, flexShrink: 1, fontSize: 15, lineHeight: 21, letterSpacing: -0.2, color: '#5A3328' },
  retry: { minHeight: 44, borderRadius: 22, paddingHorizontal: 18, paddingVertical: 10, justifyContent: 'center', backgroundColor: brand.ink },
  retryText: { ...voice.button, fontSize: 15, color: brand.paper },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
});
