/**
 * ReactionPicker — floating emoji picker for post reactions.
 *
 * Opens as a small modal row of emoji options above the trigger point.
 * Long-pressing the like/reaction area opens the picker; tapping an
 * emoji upserts the reaction (or removes it if it was already selected).
 */
import React, { useCallback } from 'react';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  useWindowDimensions,
} from 'react-native';
import { Modal } from './ui/Modal.tsx';
import { space } from '../theme/tokens.ts';
import { brand, corner } from '../theme/brand.ts';
import { useBottomInset } from '../hooks/useBottomInset.ts';

export const REACTION_EMOJIS = ['❤️', '😂', '😮', '😢', '😡', '👍', '🔥', '✈️'] as const;
export type ReactionEmoji = typeof REACTION_EMOJIS[number];

export interface ReactionCount {
  emoji: string;
  count: number;
}

interface Props {
  visible: boolean;
  myReaction: string | null;
  onSelect: (emoji: string) => void;
  onRemove: () => void;
  onClose: () => void;
}

export function ReactionPicker({ visible, myReaction, onSelect, onRemove, onClose }: Props) {
  // Pill clearance + breathing room: the picker can open over tab surfaces
  // where the floating nav pill sits, so anchor it safely above it.
  const bottomInset = useBottomInset();
  // All eight side by side, or two rows of four where the phone is too narrow for a thumb.
  const { width } = useWindowDimensions();
  const room = Math.min(width, 480) - space.lg * 2 - PICKER_PAD * 2;
  const cell = Math.min(54, Math.floor(room / (room / REACTION_EMOJIS.length < 40 ? 4 : REACTION_EMOJIS.length)));
  const handlePress = useCallback(
    (emoji: string) => {
      if (emoji === myReaction) {
        onRemove();
      } else {
        onSelect(emoji);
      }
      onClose();
    },
    [myReaction, onSelect, onRemove, onClose],
  );

  return (
    <Modal
      visible={visible}
      animationType="fade"
      transparent
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <Pressable accessibilityRole="button" accessibilityLabel="Close" style={s.backdrop} onPress={onClose} onAccessibilityTap={onClose} />
      <View style={[s.pickerWrap, { paddingBottom: bottomInset + space.xl }]} pointerEvents="box-none">
        <View style={[s.picker, room / REACTION_EMOJIS.length < 40 && { width: cell * 4 + PICKER_PAD * 2 }]}>
          {REACTION_EMOJIS.map((emoji) => (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: Boolean(myReaction === emoji) }}
              key={emoji}
              style={({ pressed }) => [s.emojiBtn, { width: cell, height: Math.max(44, cell) }, myReaction === emoji && s.emojiBtnSelected, pressed && s.pressed]}
              onPress={() => handlePress(emoji)}
              hitSlop={6}
            >
              <Text style={s.emoji} maxFontSizeMultiplier={1.2}>{emoji}</Text>
            </Pressable>
          ))}
        </View>
      </View>
    </Modal>
  );
}

/**
 * Compact row showing grouped reaction counts (e.g. "❤️ 3  👍 2").
 *
 * When `onChipPress` is provided, tapping a specific emoji chip calls it with that emoji
 * (e.g. to open the likers sheet filtered to that reaction).
 * Otherwise, tapping any chip falls back to `onPress` (e.g. opens the reaction picker).
 */
export function ReactionSummary({
  reactions,
  myReaction,
  onPress,
  onChipPress,
}: {
  reactions: ReactionCount[];
  myReaction: string | null;
  onPress: () => void;
  onChipPress?: (emoji: string) => void;
}) {
  if (reactions.length === 0) return null;
  const sorted = [...reactions].sort((a, b) => b.count - a.count).slice(0, 4);
  return (
    <View style={s.summary}>
      {sorted.map(({ emoji, count }) => (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: Boolean(myReaction === emoji) }}
          key={emoji}
          style={({ pressed }) => [s.reactionChip, myReaction === emoji && s.reactionChipActive, pressed && s.pressed]}
          hitSlop={4}
          onPress={() => (onChipPress ? onChipPress(emoji) : onPress())}
        >
          <Text style={s.reactionEmoji}>{emoji}</Text>
          {count > 1 && <Text style={s.reactionCount}>{count}</Text>}
        </Pressable>
      ))}
    </View>
  );
}

const PICKER_PAD = 8;

const s = StyleSheet.create({
  backdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  pickerWrap: {
    flex: 1,
    justifyContent: 'flex-end',
    paddingHorizontal: space.lg,
  },
  pressed: { opacity: 0.8, transform: [{ scale: 0.92 }] },
  picker: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignSelf: 'center',
    padding: PICKER_PAD,
    backgroundColor: brand.paper,
    borderRadius: corner.card,
    shadowColor: brand.ink, shadowOpacity: 0.24, shadowRadius: 26, shadowOffset: { width: 0, height: 10 }, elevation: 12,
  },
  emojiBtn: { alignItems: 'center', justifyContent: 'center', borderRadius: 20 },
  emojiBtnSelected: { backgroundColor: brand.tint },
  emoji: { fontSize: 28, lineHeight: 36 },

  summary: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  reactionChip: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 36, paddingHorizontal: 12, borderRadius: 18, backgroundColor: brand.soft },
  reactionChipActive: { backgroundColor: brand.tint },
  reactionEmoji: { fontSize: 16, lineHeight: 21 },
  reactionCount: { fontSize: 14, lineHeight: 18, fontWeight: '800', letterSpacing: -0.2, color: brand.ink, fontVariant: ['tabular-nums'] },
});
