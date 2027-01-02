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
  View, Text, Pressable, StyleSheet,
} from 'react-native'; import { Modal } from './ui/Modal.tsx';
import { BellOff, MoreHorizontal, ThumbsUp, ThumbsDown, X, EyeOff } from 'lucide-react-native';
import { StampIcon } from './stamps/StampIcon.tsx';
import { icon } from '../theme/tokens.ts';
import { brand, corner, voice } from '../theme/brand.ts';
import { sendFeedback, type FeedbackSignal } from '../services/intelligence.ts';
import { closeThenRun } from '../lib/deferredNavigate.ts';
import { notDone } from '../lib/notDone.ts';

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
}

const OPTIONS: FeedbackOption[] = [
  { label: 'More like this', signal: 'more_like_this', icon: ThumbsUp },
  { label: 'Less like this', signal: 'less_like_this', icon: ThumbsDown },
  { label: 'Not for me', signal: 'not_for_me', icon: X },
  { label: 'Save', signal: 'save', icon: StampIcon },
  { label: 'Dismiss', signal: 'dismiss', icon: EyeOff },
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
      <Pressable style={s.trigger} onPress={() => setOpen(true)} hitSlop={10} testID={`feedback-menu-${recommendationId}`} accessibilityRole="button" accessibilityLabel="Feedback options">
        <MoreHorizontal size={icon.s20} strokeWidth={2.2} color={sent ? brand.ink : brand.secondary} />
      </Pressable>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable accessible={false} style={s.overlay} onPress={() => setOpen(false)}>
          <View style={s.sheet}>
            <View style={s.handle} />
            <Text style={s.sheetTitle} accessibilityRole="header">Feedback</Text>
            {!choosing && OPTIONS.filter((opt) => opt.signal !== 'save' || onSave).map((opt) => {
              const Icon = opt.icon;
              return (
                <Pressable
                  key={opt.signal} accessibilityRole="button"
                  style={({ pressed }) => [s.row, pressed && s.rowPressed]}
                  onPress={() => handleSelect(opt)}
                >
                  <Icon size={icon.s22} strokeWidth={2} color={brand.ink} />
                  <Text style={s.rowLabel}>{opt.label}</Text>
                </Pressable>
              );
            })}
            {rows.map((row) => (
              <Pressable key={row.key} accessibilityRole="button" style={({ pressed }) => [s.row, pressed && s.rowPressed]}
                onPress={() => { if (row.choose) { row.choose(); return; } setOpen(false); void row.hide!(); }}>
                {row.key === 'hide-category' ? <EyeOff size={icon.s22} strokeWidth={2} color={brand.ink} /> : <BellOff size={icon.s22} strokeWidth={2} color={brand.ink} />}
                <Text style={s.rowLabel}>{row.label}</Text>
              </Pressable>
            ))}
            <Pressable accessibilityRole="button" style={({ pressed }) => [s.cancelBtn, pressed && s.rowPressed]} onPress={() => setOpen(false)}>
              <Text style={s.cancelText}>Cancel</Text>
            </Pressable>
          </View>
        </Pressable>
      </Modal>
    </View>
  );
}

const s = StyleSheet.create({
  trigger: { minWidth: 36, minHeight: 36, alignItems: 'center', justifyContent: 'center' },
  overlay: { flex: 1, backgroundColor: 'rgba(12,12,14,0.5)', justifyContent: 'flex-end' },
  sheet: {
    width: '100%', maxWidth: 560, alignSelf: 'center', backgroundColor: brand.paper,
    borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 34,
  },
  handle: { width: 40, height: 5, borderRadius: 3, backgroundColor: brand.line, alignSelf: 'center', marginBottom: 14 },
  sheetTitle: { ...voice.section, color: brand.ink, marginBottom: 8, paddingHorizontal: 10 },
  row: { minHeight: 54, flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 10, paddingVertical: 11, borderRadius: 16 },
  rowPressed: { backgroundColor: brand.soft },
  rowLabel: { fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, color: brand.ink, flexShrink: 1 },
  cancelBtn: { marginTop: 10, minHeight: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  cancelText: { fontSize: 16, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
});
