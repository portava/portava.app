/**
 * TelegraphFeedbackMenu — feedback controls for recommendation cards.
 * "More like this", "Less like this", "Not for me", "Save", "Dismiss"
 *
 * Auth token is obtained internally by the intelligence service.
 */
import { useHideRows } from './compass/useHideRows.ts';
import type { HideableCard } from '../services/hiddenChoices.ts';
import React, { useState } from 'react';
import {
  View, Text, Pressable, Modal, StyleSheet,
} from 'react-native';
import { BellOff, MoreHorizontal, ThumbsUp, ThumbsDown, X, EyeOff } from 'lucide-react-native';
import { StampIcon } from './stamps/StampIcon.tsx';
import { color, space, radius, type as t } from '../theme/tokens.ts';
import { sendFeedback, type FeedbackSignal } from '../services/intelligence.ts';
import { closeThenRun } from '../lib/deferredNavigate.ts';
import { notDone } from '../lib/notDone.ts'; import { tr } from '../i18n/index.ts';

interface FeedbackMenuProps {
  recommendationId: string;
  category: string;
  /** Adds "Hide this category" and "Mute #topic". */
  hideable?: HideableCard;
  tripId?: string;
  onDismiss?: () => void;
  /** Keeps the advice where the person finds it again. Without it there is no "Save": the answer alone keeps nothing. */
  onSave?: () => void;
}

interface FeedbackOption {
  label: string;
  signal: FeedbackSignal;
  icon: React.ComponentType<any>;
  tint: string;
}

const OPTIONS: FeedbackOption[] = [
  { label: tr('telegraph.moreLikeThis'), signal: 'more_like_this', icon: ThumbsUp, tint: color.deep },
  { label: tr('telegraph.lessLikeThis'), signal: 'less_like_this', icon: ThumbsDown, tint: color.mute },
  { label: tr('telegraph.notForMe'), signal: 'not_for_me', icon: X, tint: color.signal },
  { label: tr('common.save'), signal: 'save', icon: StampIcon, tint: color.success ?? color.deep },
  { label: tr('common.dismiss'), signal: 'dismiss', icon: EyeOff, tint: color.mute },
];

export function TelegraphFeedbackMenu({
  recommendationId, category, hideable, tripId, onDismiss, onSave,
}: FeedbackMenuProps) {
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState<FeedbackSignal | null>(null);
  const { rows, choosing } = useHideRows(hideable ?? {}, open);

  async function handleSelect(option: FeedbackOption) {
    setSent(option.signal);
    if (option.signal === 'save') {
      closeThenRun(() => setOpen(false), onSave); // it opens a sheet of its own
      void sendFeedback(recommendationId, category, option.signal, tripId);
      return;
    }
    setOpen(false);
    const { ok } = await sendFeedback(recommendationId, category, option.signal, tripId);
    if (onDismiss && (option.signal === 'dismiss' || option.signal === 'not_for_me')) {
      setSent(null); // the list takes the advice away; where that fails, the menu is still here
      onDismiss();
    } else if (!ok) { setSent(null); notDone('save your answer'); }
  }

  if (sent && (sent === 'dismiss' || sent === 'not_for_me')) return null;

  return (
    <View>
      <Pressable style={s.trigger} onPress={() => setOpen(true)} hitSlop={8} testID={`feedback-menu-${recommendationId}`} accessibilityRole="button" accessibilityLabel={tr('telegraph.feedbackOptions')}>
        <MoreHorizontal size={16} color={sent ? color.signal : color.mute} />
      </Pressable>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable accessible={false} style={s.overlay} onPress={() => setOpen(false)}>
          <View style={s.sheet}>
            <Text style={s.sheetTitle}>{tr('telegraph.feedback')}</Text>
            {!choosing && OPTIONS.filter((opt) => opt.signal !== 'save' || onSave).map((opt) => {
              const Icon = opt.icon;
              return (
                <Pressable
                  key={opt.signal} accessibilityRole="button"
                  style={({ pressed }) => [s.row, pressed && { opacity: 0.7 }]}
                  onPress={() => handleSelect(opt)}
                >
                  <Icon size={15} color={opt.tint} />
                  <Text style={[s.rowLabel, { color: opt.tint }]}>{opt.label}</Text>
                </Pressable>
              );
            })}
            {rows.map((row) => (
              <Pressable key={row.key} accessibilityRole="button" style={({ pressed }) => [s.row, pressed && { opacity: 0.7 }]}
                onPress={() => { if (row.choose) { row.choose(); return; } setOpen(false); void row.hide!(); }}>
                {row.key === 'hide-category' ? <EyeOff size={15} color={color.deep} /> : <BellOff size={15} color={color.deep} />}
                <Text style={[s.rowLabel, { color: color.deep }]}>{row.label}</Text>
              </Pressable>
            ))}
            <Pressable accessibilityRole="button" style={s.cancelBtn} onPress={() => setOpen(false)}>
              <Text style={s.cancelText}>{tr('common.cancel')}</Text>
            </Pressable>
          </View>
        </Pressable>
      </Modal>
    </View>
  );
}

const s = StyleSheet.create({
  trigger: { padding: 4 },
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: color.paperRaised,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    padding: space.xl,
    paddingBottom: space.xxxl,
    gap: space.xs,
  },
  sheetTitle: { ...t.bodyStrong, color: color.ink, marginBottom: space.sm, fontSize: 14 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingVertical: space.md,
    borderBottomWidth: 1,
    borderBottomColor: color.haze,
  },
  rowLabel: { ...t.body, fontSize: 15, flexShrink: 1 },
  cancelBtn: { marginTop: space.md, alignItems: 'center', paddingVertical: space.md },
  cancelText: { ...t.body, color: color.mute },
});
