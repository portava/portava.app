/** Says what a card's menu hid or muted, with Undo. At the root, because the card and its menu are gone by then. */
import React, { useEffect } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { color, radius, shadow, space, type as t } from '../../theme/tokens.ts';
import { dismissHiddenNotice, useHiddenChoices } from '../../services/hiddenChoices.ts'; import { titleThen, tr } from '../../i18n/index.ts';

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
        <Pressable accessibilityRole="button" accessibilityLabel={titleThen(tr('common.undo'), notice.text)} onPress={notice.undo} hitSlop={12}>
          <Text style={s.undo}>{tr('common.undo')}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  toast: {
    position: 'absolute', left: space.lg, right: space.lg, zIndex: 9999, ...shadow.float, elevation: 20,
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    backgroundColor: color.ink, borderWidth: 1, borderColor: 'rgba(255,255,255,0.3)', borderRadius: radius.md, // the line is for Watch and Gems, which are black as well
    paddingVertical: space.md, paddingHorizontal: space.lg,
  },
  text: { ...t.small, color: color.onInk, flex: 1 },
  undo: { ...t.small, color: color.onInk, fontWeight: '700', textDecorationLine: 'underline' },
});
