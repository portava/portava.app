/**
 * PlaceReportSheet — three-step report sheet for canonical place entities.
 *
 * Step 1: Category picker (7 place-specific reasons)
 * Step 2: Optional detail text input (500 char)
 * Step 3: Result. Keep the dismissal controls available even if the
 * place report could not be confirmed.
 */
import React, { useState } from 'react';
import { useReportOpening } from '../hooks/useReportOpening.ts';
import { View, Text, StyleSheet, ScrollView } from 'react-native'; import { Modal, DraftDismiss, DraftInput } from './ui/Modal.tsx';
import { Check, WifiOff } from 'lucide-react-native';
import { brand } from '../theme/brand.ts';
import { fieldBox, RadioMark } from './settings/SettingsUI.tsx';
import { SHEET_PAD, SheetButton, SheetEnd, SheetFoot, SheetHandle, SheetHeader, SheetMessage, SheetRow, sheetLook } from './ui/SheetParts.tsx';
import { KeyboardSafeScrollView } from './ui/KeyboardSafeView.tsx'; import { FormScrollView } from './ui/FormScrollView.tsx';
import {
  submitModerationReport,
  PLACE_REPORT_CATEGORY_LABELS,
} from '../services/moderation.ts';
import type { PlaceReportCategory } from '../types/canonicalPlace.ts';

// ── Category list ─────────────────────────────────────────────────────────────

const PLACE_CATEGORIES: PlaceReportCategory[] = [
  'wrong_place',
  'wrong_photo',
  'duplicate',
  'closed',
  'incorrect_address',
  'incorrect_category',
  'outdated_image',
];

// ── Props ─────────────────────────────────────────────────────────────────────

export interface PlaceReportSheetProps {
  visible:    boolean;
  onClose:    () => void;
  placeId:    string;
  placeName?: string | null;
  onReported?: () => void;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function PlaceReportSheet({
  visible,
  onClose,
  placeId,
  placeName,
  onReported,
}: PlaceReportSheetProps) {
  const [step, setStep]           = useState<1 | 2 | 3>(1);
  const [category, setCategory]   = useState<PlaceReportCategory | null>(null);
  const [details, setDetails]     = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [received, setReceived] = useState(false);
  const { dismiss, begin } = useReportOpening(visible, placeId, reset);

  function reset() {
    setStep(1);
    setCategory(null);
    setDetails('');
    setReceived(false);
    setSubmitting(false);
  }

  function handleClose() {
    dismiss();
    onClose();
  }

  async function handleSubmit() {
    if (!category || submitting) return;
    const opening = begin();
    if (!opening) return;
    setSubmitting(true);

    const result = await submitModerationReport({
      subjectType: 'place',
      subjectId: placeId,
      category,
      details: details.trim() || undefined,
    }, opening.canSend).catch(() => ({ ok: false }));

    opening.finish();
    if (opening.active()) {
      setSubmitting(false);
      setReceived(result.ok);
      setStep(3);
    }
    if (result.ok && opening.same()) onReported?.();
  }

  const charCount = details.length;

  return (
    <Modal
      visible={visible} dirty={step !== 3 && !submitting && details !== ''} draftFor={placeId}
      transparent
      animationType="slide"
      onRequestClose={handleClose}
    >
      <KeyboardSafeScrollView style={sheetLook.scrimAround}>
        <DraftDismiss accessible={false} testID="place-report-sheet-backdrop" style={StyleSheet.absoluteFill} onPress={handleClose} />
        <View style={[sheetLook.page, rs.sheet]}>
          <SheetHandle />

          {/* Step 1 — Category picker */}
          {step === 1 && (
            <>
              <SheetHeader title="Report place" subtitle={`What's the issue with ${placeName ?? 'this place'}?`} onClose={handleClose} closeLabel="Close report" closeTestID="place-report-sheet-close" />
              <ScrollView style={rs.body} showsVerticalScrollIndicator={false}>
                {PLACE_CATEGORIES.map((cat) => (
                  <SheetRow
                    key={cat}
                    testID={`place-report-cat-${cat}`}
                    label={PLACE_REPORT_CATEGORY_LABELS[cat]}
                    accessibilityLabel={PLACE_REPORT_CATEGORY_LABELS[cat]}
                    accessibilityState={{ selected: category === cat }}
                    onPress={() => setCategory(cat)}
                    trailing={<RadioMark on={category === cat} />}
                  />
                ))}
              </ScrollView>
              <SheetFoot>
                <SheetButton testID="place-report-sheet-next" label="Next" onPress={() => setStep(2)} disabled={!category} />
              </SheetFoot>
            </>
          )}

          {/* Step 2 — Optional details */}
          {step === 2 && (
            <>
              <SheetHeader
                title="Additional details" subtitle="Optional. Helps us fix the listing faster."
                onBack={() => setStep(1)} backDisabled={submitting}
                onClose={handleClose} closeLabel="Close report" closeTestID="place-report-sheet-close-2"
              />
              <FormScrollView style={rs.body} contentContainerStyle={rs.form} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
                <DraftInput
                  testID="place-report-sheet-details"
                  style={rs.detailInput}
                  placeholder="Describe the issue…"
                  placeholderTextColor={brand.secondary}
                  accessibilityLabel="Additional report details (optional)"
                  editable={!submitting}
                  value={details}
                  onChangeText={setDetails}
                  multiline
                  maxLength={500}
                  textAlignVertical="top"
                />
                <Text style={rs.charCount}>{charCount}/500</Text>
              </FormScrollView>
              <SheetFoot>
                <SheetButton testID="place-report-sheet-submit" label="Submit report" onPress={handleSubmit} busy={submitting} disabled={submitting} />
              </SheetFoot>
            </>
          )}

          {/* Step 3 — Result */}
          {step === 3 && (
            <>
              <SheetHeader title={received ? 'Report received' : 'Report not confirmed'} onClose={handleClose} closeLabel="Close report" closeTestID="place-report-sheet-done-close" />
              <View accessibilityRole="alert">
                <SheetMessage icon={received ? Check : WifiOff} failed={!received} title={received
                  ? 'Thanks. Our team will review this and update the listing if needed.'
                  : 'We couldn’t confirm your report. Check your connection and try again.'} />
              </View>
              <SheetFoot>
                <SheetButton tone="ink" label="Done" onPress={handleClose} testID="place-report-sheet-done-btn" />
              </SheetFoot>
            </>
          )}
          <SheetEnd />
        </View>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const rs = StyleSheet.create({
  sheet: { maxHeight: '88%' },
  body: { flexGrow: 0, flexShrink: 1 },
  form: { paddingHorizontal: SHEET_PAD },
  detailInput: { ...fieldBox, minHeight: 128, paddingTop: 14 },
  charCount: { fontSize: 13, lineHeight: 18, color: brand.secondary, textAlign: 'right', marginTop: 6, fontVariant: ['tabular-nums'] },
});
