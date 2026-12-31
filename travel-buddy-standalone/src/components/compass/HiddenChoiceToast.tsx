/** Says what a card's menu hid or muted, with Undo. At the root, because the card and its menu are gone by then. */
import React, { useEffect } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { shadow, space } from '../../theme/tokens.ts';
import { brand, voice } from '../../theme/brand.ts';
import { dismissHiddenNotice, useHiddenChoices } from '../../services/hiddenChoices.ts';

export const HIDDEN_NOTICE_MS = 6000;
/** Somebody who reads with a screen reader needs longer to reach Undo. */
const WITH_SCREEN_READER_MS = 20000;

export function HiddenChoiceToast() {
  const { notice } = useHiddenChoices();
  const insets = useSafeAreaInsets();
  const id = notice?.id;
  useEffect(() => {
    if (id === undefined) return;
    let timer = setTimeout(() => dismissHiddenNotice(id), HIDDEN_NOTICE_MS), live = true;
    void Promise.resolve(AccessibilityInfo.isScreenReaderEnabled?.()).then((on) => {
      if (!on || !live) return;
      clearTimeout(timer);
      timer = setTimeout(() => dismissHiddenNotice(id), WITH_SCREEN_READER_MS);
    }).catch(() => {});
    return () => { live = false; clearTimeout(timer); };
  }, [id]);
  if (!notice) return null;
  return (
    <View style={[s.toast, { bottom: insets.bottom + 72 }]} testID="hidden-choice-toast">
      <Text style={s.text} accessibilityLiveRegion="polite">{notice.text}</Text>
      {notice.undo ? (
        <Pressable accessibilityRole="button" accessibilityLabel={`Undo. ${notice.text}`} onPress={notice.undo} hitSlop={8} style={({ pressed }) => [s.undoBtn, pressed && s.pressed]}>
          <Text style={s.undo}>Undo</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  toast: {
    position: 'absolute', left: space.lg, right: space.lg, zIndex: 9999, ...shadow.float, elevation: 20,
    maxWidth: 560, marginHorizontal: 'auto',
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    backgroundColor: brand.ink, borderWidth: 1, borderColor: 'rgba(255,255,255,0.3)', borderRadius: 30, // the line is for Watch and Gems, which are black as well
    minHeight: 60, paddingVertical: space.sm, paddingLeft: 20, paddingRight: space.sm,
  },
  text: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.2, color: brand.paper, flex: 1 },
  undoBtn: { minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'center', borderRadius: 22, paddingHorizontal: 18, backgroundColor: brand.paper },
  undo: { ...voice.button, color: brand.ink },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
});
