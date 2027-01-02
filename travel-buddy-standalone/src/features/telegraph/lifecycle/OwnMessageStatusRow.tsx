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
import React, { useRef } from 'react';
import { Pressable, StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native';
import { Check, CheckCheck, CircleHelp, Moon, MoreHorizontal } from 'lucide-react-native';

import { useTelegraphPalette } from '../theme/telegraphTheme.ts';
import { pressedLook, say } from '../ui/look.ts';
import { ownMessageStatusLabel, type OwnMessageStatus } from './readState.ts';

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
      <Icon size={15} strokeWidth={2.3} color={tint} />
      <Text style={[s.text, { color: tint }]}>{label}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 1 },
  text: { ...say.tiny, flexShrink: 1 },
  foot: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 8, rowGap: 1 },
  time: { ...say.tiny, fontVariant: ['tabular-nums'] },
  actions: { width: 30, minHeight: 44, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
});

/** Shared cards and media have the same confirmed metadata as text bubbles: the time, and how far your own has got. */
export function MessageMetadata({ createdAt, editedAt, status, isGroup }: {
  createdAt: string; editedAt?: string | null; status?: OwnMessageStatus | null; isGroup: boolean;
}) {
  return <View testID="chat-message-metadata" style={s.foot}>
    <MessageTime createdAt={createdAt} editedAt={editedAt} />
    {status ? <OwnMessageStatusRow status={status} isGroup={isGroup} /> : null}
  </View>;
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

export function MessageTime({ createdAt, editedAt, style }: { createdAt: string; editedAt?: string | null; style?: StyleProp<TextStyle> }) {
  const palette = useTelegraphPalette();
  return <Text style={[s.time, { color: palette.mute }, style]}>{formatTime(createdAt)}{editedAt ? ' · edited' : ''}</Text>;
}

/**
 * What can be done with a message, beside it. Outside the bubble, so that the text, links and translation controls
 * in it stay reachable, and with a room of 44 points.
 */
export function MessageActions({ opener, onPress, createdAt, editedAt }: {
  opener: React.RefObject<View | null>; onPress: () => void;
  /** Said with the name of the button where the time is not drawn beside it. */ createdAt?: string; editedAt?: string | null;
}) {
  const palette = useTelegraphPalette();
  return (
    <Pressable ref={opener} onPress={onPress} hitSlop={7} style={({ pressed }) => [s.actions, pressed && pressedLook]}
      accessibilityRole="button" accessibilityLabel={createdAt ? `Message actions, ${formatTime(createdAt)}${editedAt ? ', edited' : ''}` : 'Message actions'}>
      <MoreHorizontal size={18} strokeWidth={2.3} color={palette.mute} />
    </Pressable>
  );
}

/** The same button under a picture, a video or a card, so that it can be answered, kept and reported like words, and taken back by whoever sent it. */
export function ReceivedActions({ onPress, createdAt }: { onPress: (opener: React.RefObject<View | null>) => void; createdAt: string }) {
  const opener = useRef<View | null>(null);
  return <MessageActions opener={opener} onPress={() => onPress(opener)} createdAt={createdAt} />;
}
