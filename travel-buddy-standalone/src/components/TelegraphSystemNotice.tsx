/**
 * TelegraphSystemNotice — a centred line of small words for system_notice messages.
 * Used for things like "You matched availability this weekend",
 * "Trip plan updated", or "Activity confirmed by host".
 *
 * Telegraph §30A.13 / census T430. This pill is the fallback every surface
 * reaches for a `msg_type:'system'` message it has no branch for, and each of
 * its three mounts passed `m.body ?? ''` straight through. Telegraph's
 * structured payloads live in `body` as a JSON string (census T157), so an
 * unrecognised subtype printed its own wire format at the reader. The
 * sanitisation lives HERE rather than at the mounts because all three mounts
 * had the same hole and a fix at one of them would have left the other two —
 * `GroupChatScreen` passes every system message through this pill, including
 * the card subtypes the conversation screen intercepts first.
 *
 * `safeUnknownBody` is deliberately conservative: real prose is passed
 * through unchanged, so "Trip plan updated" still reads as that sentence.
 */
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { say } from '../features/telegraph/ui/look.ts';
import { useTelegraphTheme, type TelegraphPalette } from '../features/telegraph/theme/telegraphTheme.ts';
import { safeUnknownBody } from '../features/telegraph/kinds/unsupportedPayload.ts';

interface Props {
  text: string;
}
export function TelegraphSystemNotice({ text }: Props) {
  const { styles } = useTelegraphTheme(makeStyles);
  return (
    <View style={styles.wrap}>
      <View style={styles.pill} testID="telegraph-system-notice">
        <Text style={styles.text}>{safeUnknownBody(text)}</Text>
      </View>
    </View>
  );
}

const makeStyles = (p: TelegraphPalette) => StyleSheet.create({
  wrap: { alignItems: 'center', paddingVertical: 8 },
  pill: { maxWidth: '84%', paddingHorizontal: 12, paddingVertical: 2 },
  text: { ...say.small, color: p.mute, textAlign: 'center' },
});
