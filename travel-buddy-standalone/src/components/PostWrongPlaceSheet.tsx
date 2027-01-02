/**
 * PostWrongPlaceSheet — bottom sheet for reporting a bad place attachment on
 * a post. Presents three reason options; taps POST /api/posts/:id/wrong-place.
 * Shows a confirmation toast on success; dismisses on cancel.
 */
import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Check } from 'lucide-react-native';
import { Modal } from './ui/Modal.tsx';
import { RadioMark } from './settings/SettingsUI.tsx';
import { SHEET_PAD, SheetButton, SheetEnd, SheetFoot, SheetHandle, SheetHeader, SheetMessage, SheetRow, sheetLook } from './ui/SheetParts.tsx';
import { brand } from '../theme/brand.ts';
import { space } from '../theme/tokens.ts';
import { reportWrongPlace } from '../services/posts.ts'; import { errorCopy } from '../lib/errorCopy.ts';

// ── Reason options ─────────────────────────────────────────────────────────────

const REASONS: Array<{ value: string; label: string; sub: string }> = [
  {
    value: 'wrong_location',
    label: 'Wrong location',
    sub: 'The place shown is in a different area than this post.',
  },
  {
    value: 'not_the_same_place',
    label: 'Not the same place',
    sub: 'This tag links to a different venue with a similar name.',
  },
  {
    value: 'duplicate',
    label: 'Duplicate entry',
    sub: 'The same real place appears twice in the database.',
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
      setErrorMsg(errorCopy(result.message, 'Could not submit report. Please try again.'));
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
      <Pressable accessible={false} tabIndex={-1} style={sheetLook.scrim} onPress={handleClose} />
      <View style={[sheetLook.page, sheetLook.pageAtFoot, s.sheet]}>
        <SheetHandle />
        <SheetHeader
          title="Wrong place?" subtitle="Let us know why this location tag seems incorrect. Our team will review it."
          onClose={handleClose} closeLabel="Close place correction" closeTestID="post-wrong-place-close"
        />

        {done ? (
          <SheetMessage icon={Check} title="Report submitted" text="Thank you. We'll look into this." testID="post-wrong-place-done" />
        ) : (
          <>
            <ScrollView style={s.body} showsVerticalScrollIndicator={false}>
              {REASONS.map((r) => (
                <SheetRow
                  key={r.value}
                  label={r.label} sub={r.sub}
                  trailing={<RadioMark on={selected === r.value} />}
                  accessibilityState={{ selected: Boolean(selected === r.value) }}
                  onPress={() => setSelected(r.value)}
                  testID={`wrong-place-reason-${r.value}`}
                />
              ))}
            </ScrollView>

            {errorMsg ? <Text accessibilityRole="alert" style={s.error} testID="post-wrong-place-error">{errorMsg}</Text> : null}

            <SheetFoot>
              <SheetButton
                label="Submit report"
                busy={submitting} disabled={!selected || submitting} onPress={submit} testID="post-wrong-place-submit"
              />
            </SheetFoot>
          </>
        )}
        <SheetEnd />
      </View>
    </Modal>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  sheet: { maxHeight: '90%' },
  body: { flexGrow: 0, flexShrink: 1 },
  error: { fontSize: 15, lineHeight: 21, fontWeight: '600', color: brand.strong, paddingHorizontal: SHEET_PAD, paddingTop: space.sm },
});
