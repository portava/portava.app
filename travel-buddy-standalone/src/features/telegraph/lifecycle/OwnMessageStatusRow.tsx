/**
 * The status line under one of the caller's own ACCEPTED messages — Sent,
 * Delivered, Seen / Seen by N, "they were offline", or "read status
 * unavailable" (§7.3, §30A.15). Both chat screens render it, so the two can no
 * longer say different things about the same message. Sending and the
 * tap-to-retry failure keep the rows each screen already draws.
 *
 * The words come from `ownMessageStatusLabel`; this only chooses the icon and
 * the emphasis. The two states that report something NOT known — "read status
 * unavailable" and "they were offline" — are drawn muted, so neither can be
 * mistaken for a confident tick.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native';
import { Check, CheckCheck, Moon } from 'lucide-react-native'; import { CircleHelp } from '../../../components/icons/directional.tsx';

import { useTelegraphPalette } from '../theme/telegraphTheme.ts';
import { ownMessageStatusLabel, type OwnMessageStatus } from './readState.ts'; import { formatTime as timeText, tr } from '../../../i18n/index.ts';

export function OwnMessageStatusRow({
  status,
  isGroup,
}: {
  status: OwnMessageStatus;
  isGroup: boolean;
}) {
  const palette = useTelegraphPalette();
  if (status.kind === 'sending' || status.kind === 'failed') return null;
  const label = ownMessageStatusLabel(status, { isGroup });
  const muted = status.kind === 'receipt_unavailable' || status.kind === 'recipient_offline';
  const tint = muted ? palette.mute : palette.operational; // census T124: a receipt is ordinary emphasis, not the attention colour
  const Icon =
    status.kind === 'seen' || status.kind === 'delivered' ? CheckCheck
      : status.kind === 'receipt_unavailable' ? CircleHelp
        : status.kind === 'recipient_offline' ? Moon
          : Check;
  return (
    <View style={s.row} testID={`telegraph-own-status-${status.kind}`} accessibilityLabel={label}>
      <Icon size={11} color={tint} />
      <Text style={[s.text, { color: tint }]}>{label}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 3, alignSelf: 'flex-end', marginTop: 2, paddingEnd: 2 },
  text: { fontSize: 10, fontFamily: 'Courier' },
});

/** Shared cards and media have the same confirmed metadata as text bubbles. */
export function MessageMetadata({ createdAt, editedAt, status, isGroup }: {
  createdAt: string; editedAt?: string | null; status?: OwnMessageStatus | null; isGroup: boolean;
}) {
  const palette = useTelegraphPalette();
  return <View testID="chat-message-metadata" style={{ alignSelf: 'flex-end', paddingTop: 4 }}>
    <Text style={[s.text, { color: palette.mute }]}>{formatTime(createdAt)}{editedAt ? ` · ${tr('telegraph.edited')}` : ''}</Text>
    {status ? <OwnMessageStatusRow status={status} isGroup={isGroup} /> : null}
  </View>;
}

function formatTime(iso: string): string {
  return timeText(iso, { hour: '2-digit', minute: '2-digit' });
}

/** Keep the text, links and translation controls reachable without giving up message actions. */
export function MessageTimeActions({ opener, onPress, createdAt, editedAt, showTime = true, textStyle }: {
  opener: React.RefObject<View | null>; onPress: () => void;
  createdAt: string; editedAt?: string | null; showTime?: boolean; textStyle: StyleProp<TextStyle>;
}) {
  const time = formatTime(createdAt);
  return (
    <Pressable ref={opener} onPress={onPress} hitSlop={8}
      style={{ alignSelf: 'flex-end', minWidth: 44, minHeight: 28, justifyContent: 'center' }}
      accessibilityRole="button" accessibilityLabel={editedAt ? tr('telegraph.messageActionsEdited', { time }) : tr('telegraph.messageActions', { time })}>
      <Text style={textStyle}>
        {showTime || editedAt ? time : ''}{editedAt ? `  ·  ${tr('telegraph.edited')}` : ''}  ···
      </Text>
    </Pressable>
  );
}
