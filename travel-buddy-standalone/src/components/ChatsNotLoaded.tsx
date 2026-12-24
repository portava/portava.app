import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { color, space, type as t } from '../theme/tokens.ts'; import { tr } from '../i18n/index.ts';

/** Above a list of chats that is not the whole list. The server names what it left out in `degraded`; "no chats" is then not a fact. */
export function ChatsNotLoaded({ onRetry, text = tr('telegraph.someChatsCouldNotLoaded') }: { onRetry: () => void; text?: string }) {
  return (
    <View style={s.row}>
      <Text accessibilityRole="alert" style={s.text}>{text}</Text>
      <Pressable onPress={onRetry} accessibilityRole="button" accessibilityLabel={tr('telegraph.retryLoadingChats')} style={s.retry}>
        <Text style={s.retryText}>{tr('common.tryAgain')}</Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', columnGap: space.sm },
  text: { ...t.small, color: color.mute, flexShrink: 1 },
  retry: { minHeight: 44, justifyContent: 'center', paddingHorizontal: space.sm },
  retryText: { ...t.small, fontWeight: '700', color: color.deep },
});
