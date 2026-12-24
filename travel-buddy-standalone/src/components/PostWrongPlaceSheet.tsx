/**
 * PostWrongPlaceSheet — bottom sheet for reporting a bad place attachment on
 * a post. Presents three reason options; taps POST /api/posts/:id/wrong-place.
 * Shows a confirmation toast on success; dismisses on cancel.
 */
import React, { useState } from 'react';
import {
  View, Text, Pressable, Modal, StyleSheet, ActivityIndicator,
} from 'react-native';
import { X } from 'lucide-react-native';
import { color, space, radius, type as t, icon, dot} from '../theme/tokens.ts';
import { reportWrongPlace } from '../services/posts.ts'; import { errorCopy } from '../lib/errorCopy.ts'; import { tr } from '../i18n/index.ts';

// ── Reason options ─────────────────────────────────────────────────────────────

const REASONS: Array<{ value: string; label: string; sub: string }> = [
  {
    value: 'wrong_location',
    label: tr('discovery.wrongLocation'),
    sub: tr('discovery.thePlaceShownDifferentAreaThanPost'),
  },
  {
    value: 'not_the_same_place',
    label: tr('discovery.notTheSamePlace'),
    sub: tr('discovery.thisTagLinksDifferentVenueSimilarName'),
  },
  {
    value: 'duplicate',
    label: tr('discovery.duplicateEntry'),
    sub: tr('discovery.theSameRealPlaceAppearsTwiceDatabase'),
  },
];

// ── Props ─────────────────────────────────────────────────────────────────────

interface PostWrongPlaceSheetProps {
  postId: string;
  visible: boolean;
  onClose: () => void;
  onReported?: () => void;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function PostWrongPlaceSheet({
  postId,
  visible,
  onClose,
  onReported,
}: PostWrongPlaceSheetProps) {
  const [selected, setSelected] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  function reset() {
    setSelected(null);
    setSubmitting(false);
    setDone(false);
    setErrorMsg(null);
  }

  function handleClose() {
    onClose();
    // Defer reset so the modal exit animation isn't interrupted.
    setTimeout(reset, 400);
  }

  async function submit() {
    if (!selected || submitting) return;
    setSubmitting(true);
    setErrorMsg(null);

    const result = await reportWrongPlace(postId, selected);

    setSubmitting(false);
    if (result.ok) {
      setDone(true);
      onReported?.();
      setTimeout(handleClose, 2000);
    } else {
      setErrorMsg(errorCopy(result.message, tr('discovery.couldNotSubmitReportPleaseTryAgain')));
    }
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={handleClose}
      testID="post-wrong-place-modal"
    >
      <Pressable accessible={false} style={s.backdrop} onPress={handleClose} />
      <View style={s.sheet}>
        <View style={s.handle} />

        {/* Header */}
        <View style={s.header}>
          <Text style={s.title}>{tr('discovery.wrongPlace')}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={tr('discovery.closePlaceCorrection')} onPress={handleClose} hitSlop={8} testID="post-wrong-place-close">
            <X size={20} color={color.ink} />
          </Pressable>
        </View>
        <Text style={s.subtitle}>
          {tr('discovery.letUsKnowWhyLocationTagSeems')}
        </Text>

        {done ? (
          /* Success state */
          <View style={s.doneWrap} testID="post-wrong-place-done">
            <Text style={s.doneIcon}>✓</Text>
            <Text style={s.doneTitle}>{tr('discovery.reportSubmitted')}</Text>
            <Text style={s.doneSub}>{tr('discovery.thankWellLookInto')}</Text>
          </View>
        ) : (
          <>
            {/* Reason picker */}
            <View style={s.reasons}>
              {REASONS.map((r) => (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: Boolean(selected === r.value) }}
                  key={r.value}
                  style={[s.reasonRow, selected === r.value && s.reasonRowSelected]}
                  onPress={() => setSelected(r.value)}
                  testID={`wrong-place-reason-${r.value}`}
                >
                  <View style={[s.radio, selected === r.value && s.radioSelected]}>
                    {selected === r.value && <View style={s.radioDot} />}
                  </View>
                  <View style={s.reasonText}>
                    <Text style={s.reasonLabel}>{r.label}</Text>
                    <Text style={s.reasonSub}>{r.sub}</Text>
                  </View>
                </Pressable>
              ))}
            </View>

            {/* Error */}
            {errorMsg ? (
              <Text style={s.error} testID="post-wrong-place-error">{errorMsg}</Text>
            ) : null}

            {/* Submit */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr('discovery.submitReport')}
              accessibilityState={{ busy: Boolean(submitting) }}
              style={[s.submitBtn, (!selected || submitting) && s.submitBtnDisabled]}
              onPress={submit}
              disabled={!selected || submitting}
              testID="post-wrong-place-submit"
            >
              {submitting ? (
                <ActivityIndicator size="small" color={color.onInk} />
              ) : (
                <Text style={s.submitText}>{tr('discovery.submitReport')}</Text>
              )}
            </Pressable>
          </>
        )}
      </View>
    </Modal>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  sheet: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: color.paperRaised,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingBottom: space.xl,
    paddingHorizontal: space.lg,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: color.haze,
    alignSelf: 'center',
    marginTop: space.md,
    marginBottom: space.sm,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: space.xs,
  },
  title: {
    ...t.bodyStrong,
    fontSize: 17,
    color: color.ink,
  },
  subtitle: {
    ...t.body,
    color: color.mute,
    fontSize: 13,
    marginBottom: space.md,
  },
  reasons: {
    gap: space.sm,
    marginBottom: space.md,
  },
  reasonRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.sm,
    padding: space.sm,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: color.haze,
  },
  reasonRowSelected: {
    borderColor: color.signal,
    backgroundColor: color.signal + '10',
  },
  radio: {
    width: icon.s20, height: icon.s20,
    borderRadius: icon.s20 / 2,
    borderWidth: 2,
    borderColor: color.haze,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
    flexShrink: 0,
  },
  radioSelected: {
    borderColor: color.signal,
  },
  radioDot: {
    width: dot.s10,
    height: dot.s10,
    borderRadius: dot.s10 / 2,
    backgroundColor: color.signal,
  },
  reasonText: {
    flex: 1,
    gap: 2,
  },
  reasonLabel: {
    ...t.bodyStrong,
    fontSize: 14,
    color: color.ink,
  },
  reasonSub: {
    ...t.body,
    fontSize: 12,
    color: color.mute,
    lineHeight: 17,
  },
  error: {
    ...t.body,
    fontSize: 13,
    color: '#B91C1C',
    marginBottom: space.sm,
    textAlign: 'center',
  },
  submitBtn: {
    backgroundColor: color.signal,
    borderRadius: radius.md,
    paddingVertical: space.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  submitBtnDisabled: {
    opacity: 0.45,
  },
  submitText: {
    ...t.bodyStrong,
    color: color.onInk,
    fontSize: 15,
  },
  doneWrap: {
    alignItems: 'center',
    paddingVertical: space.xl,
    gap: space.sm,
  },
  doneIcon: {
    fontSize: 40,
    color: '#047857',
  },
  doneTitle: {
    ...t.bodyStrong,
    fontSize: 17,
    color: color.ink,
  },
  doneSub: {
    ...t.body,
    fontSize: 13,
    color: color.mute,
    textAlign: 'center',
  },
});
