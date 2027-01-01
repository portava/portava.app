/**
 * ReportSheet — unified 3-step report+block bottom sheet.
 *
 * Step 1: Category picker (8 options)
 * Step 2: Optional detail text input (500 char)
 * Step 3: Confirmation + optional "Also block" CTA
 *
 * For safety_concern: step 3 shows emergency-resource pointer.
 * "Block" is only available when subjectUserId is provided.
 * If the subject is already blocked (BlockedIdsContext), shows "Unblock".
 */
import React, { useState } from 'react';
import { useReportOpening } from '../hooks/useReportOpening.ts';
import {
  View, Text, Pressable, StyleSheet,
  ScrollView, Alert, Linking,
} from 'react-native'; import { Modal, DraftDismiss, DraftInput } from './ui/Modal.tsx';
import { Check, ShieldAlert } from 'lucide-react-native';
import { space } from '../theme/tokens.ts';
import { brand, corner } from '../theme/brand.ts';
import { fieldBox, RadioMark } from './settings/SettingsUI.tsx';
import { FormScrollView } from './ui/FormScrollView.tsx';
import { SHEET_PAD, SheetButton, SheetEnd, SheetFoot, SheetHandle, SheetHeader, SheetMessage, SheetRow, sheetLook } from './ui/SheetParts.tsx';
import { KeyboardSafeScrollView } from './ui/KeyboardSafeView.tsx';
import {
  submitModerationReport,
  MODERATION_CATEGORY_LABELS,
  type ModerationSubjectType,
  type ModerationCategory,
} from '../services/moderation.ts';
import { blockUser, unblockUser } from '../services/blocks.ts';
import { useBlockedIds } from '../context/BlockedIdsContext.tsx';
import { useMediaComposer } from '../hooks/useMediaComposer.ts';
import { MediaPickerButton } from './ui/MediaPickerButton.tsx';
import { MediaAttachmentTray } from './ui/MediaAttachmentTray.tsx';
import { errorCopy } from '../lib/errorCopy.ts';

// ── Constants ─────────────────────────────────────────────────────────────────

const CATEGORIES: ModerationCategory[] = [
  'impersonation',
  'harassment',
  'scam_fraud',
  'inappropriate_content',
  'safety_concern',
  'underage',
  'spam',
  'other',
];

// ── Props ─────────────────────────────────────────────────────────────────────

export interface ReportSheetProps {
  visible:        boolean;
  onClose:        () => void;
  subjectType:    ModerationSubjectType;
  subjectId:      string;
  subjectUserId?: string | null;
  subjectName?:   string | null;
  /** Only for message reports */
  threadId?:      string | null;
  onReported?:    () => void;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function ReportSheet({
  visible,
  onClose,
  subjectType,
  subjectId,
  subjectUserId,
  subjectName,
  threadId,
  onReported,
}: ReportSheetProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [category, setCategory] = useState<ModerationCategory | null>(null);
  const [details, setDetails] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [blockBusy, setBlockBusy] = useState(false);
  const { dismiss, begin } = useReportOpening(visible, JSON.stringify([subjectType, subjectId, subjectUserId, threadId]), reset);

  const { blockedIds, addBlock, removeBlock } = useBlockedIds();
  const isBlocked = subjectUserId ? blockedIds.has(subjectUserId) : false;

  // Optional photo evidence — only surfaced when the user picks 'safety_concern'.
  const safetyPhotoComposer = useMediaComposer('safetyReport');

  function reset() {
    setStep(1);
    setCategory(null);
    setDetails('');
    setSubmitting(false);
    setBlockBusy(false);
    safetyPhotoComposer.clearAll();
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

    // For safety concerns, ensure the attached photo URL is included even on retry
    // (uploadAll only uploads idle items; already-uploaded items carry uploadedUrl).
    let imageUrl: string | undefined;
    if (category === 'safety_concern' && safetyPhotoComposer.items.length > 0) {
      // Check for an already-uploaded item first (retry path).
      const doneItem = safetyPhotoComposer.items.find(
        (i) => i.uploadState === 'done' && i.uploadedUrl,
      );
      if (doneItem?.uploadedUrl) {
        imageUrl = doneItem.uploadedUrl;
      } else {
        const uploaded = await safetyPhotoComposer.uploadAll().catch(() => null);
        const result = uploaded?.get(safetyPhotoComposer.items[0].id);
        if (result?.ok && result.url) imageUrl = result.url;
      }
      if (!opening.active()) return;
      if (!imageUrl) {
        opening.finish();
        setSubmitting(false);
        Alert.alert('Photo not uploaded', 'Retry or remove the photo before submitting your report.');
        return;
      }
    }

    if (!opening.active()) return;
    const res = await submitModerationReport({
      subjectType,
      subjectId,
      category,
      details: details.trim() || undefined,
      threadId: threadId ?? undefined,
      imageUrl,
    }, opening.canSend).catch(() => ({ ok: false, error: 'Could not submit report' }));
    opening.finish();
    if (!opening.active()) {
      if (res.ok && opening.same()) onReported?.();
      return;
    }
    setSubmitting(false);
    if (res.ok) {
      setStep(3);
      onReported?.();
    } else {
      Alert.alert('There was a problem', errorCopy(res.error, 'Could not submit report'));
    }
  }

  async function handleBlock() {
    if (!subjectUserId || blockBusy) return;
    setBlockBusy(true);
    if (isBlocked) {
      const res = await unblockUser(subjectUserId);
      setBlockBusy(false);
      if (res.ok) {
        removeBlock(subjectUserId);
      } else {
        Alert.alert('There was a problem', errorCopy(res.error, 'Could not unblock user'));
      }
    } else {
      const res = await blockUser(subjectUserId);
      setBlockBusy(false);
      if (res.ok) {
        addBlock(subjectUserId);
      } else {
        Alert.alert('There was a problem', errorCopy(res.error, 'Could not block user'));
      }
    }
  }

  const charCount = details.length;
  const displayName = subjectName ?? 'this person';

  return (
    <Modal
      visible={visible} dirty={step !== 3 && !submitting && details !== ''} draftFor={`${subjectType}:${subjectId}`}
      transparent
      animationType="slide"
      onRequestClose={handleClose}
    >
      <KeyboardSafeScrollView style={sheetLook.scrimAround}>
        <DraftDismiss accessible={false} testID="report-sheet-backdrop" style={StyleSheet.absoluteFill} onPress={handleClose} />
        <View style={[sheetLook.page, rs.sheet]}>
          <SheetHandle />

          {/* Step 1 — Category picker */}
          {step === 1 && (
            <>
              <SheetHeader title="Report" subtitle="What's the issue?" onClose={handleClose} closeLabel="Close report" closeTestID="report-sheet-close" />
              <ScrollView style={rs.body} showsVerticalScrollIndicator={false}>
                {CATEGORIES.map((cat) => (
                  <SheetRow
                    key={cat}
                    testID={`report-cat-${cat}`}
                    label={MODERATION_CATEGORY_LABELS[cat]}
                    accessibilityLabel={MODERATION_CATEGORY_LABELS[cat]}
                    accessibilityState={{ selected: category === cat }}
                    onPress={() => setCategory(cat)}
                    trailing={<RadioMark on={category === cat} />}
                  />
                ))}
              </ScrollView>
              <SheetFoot>
                <SheetButton testID="report-sheet-next" label="Next" onPress={() => setStep(2)} disabled={!category} />
              </SheetFoot>
            </>
          )}

          {/* Step 2 — Optional details */}
          {step === 2 && (
            <>
              <SheetHeader
                title="Additional details" subtitle="Optional. Helps our team understand the issue."
                onBack={() => setStep(1)} backDisabled={submitting}
                onClose={handleClose} closeLabel="Close report" closeTestID="report-sheet-close-2"
              />
              <FormScrollView style={rs.body} contentContainerStyle={rs.form} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
                <DraftInput
                  testID="report-sheet-details"
                  accessibilityLabel="Additional report details (optional)"
                  editable={!submitting}
                  style={rs.detailInput}
                  placeholder="Describe what happened…"
                  placeholderTextColor={brand.secondary}
                  value={details}
                  onChangeText={setDetails}
                  multiline
                  maxLength={500}
                  textAlignVertical="top"
                />
                <Text style={rs.charCount}>{charCount}/500</Text>

                {/* Optional photo evidence — shown only for safety concerns */}
                {category === 'safety_concern' && (
                  <View style={rs.photoRow}>
                    <Text style={rs.photoLabel}>Photo evidence (optional)</Text>
                    <MediaPickerButton
                      disabled={submitting}
                      composer={safetyPhotoComposer}
                      label={safetyPhotoComposer.items.length > 0 ? 'Replace photo' : 'Add photo'}
                    />
                    <MediaAttachmentTray composer={safetyPhotoComposer} testID="safety-photo-tray" />
                  </View>
                )}
              </FormScrollView>

              <SheetFoot>
                <SheetButton
                  testID="report-sheet-submit"
                  label="Submit report"
                  onPress={handleSubmit}
                  busy={submitting}
                  disabled={submitting}
                />
              </SheetFoot>
            </>
          )}

          {/* Step 3 — Confirmation */}
          {step === 3 && (
            <>
              <SheetHeader title="Report submitted" onClose={handleClose} closeLabel="Close report" closeTestID="report-sheet-done-close" />
              <ScrollView style={rs.body} showsVerticalScrollIndicator={false}>
                <SheetMessage icon={Check} title="Thanks. Our team will review this." />

                {/* Safety concern: show emergency resource pointer */}
                {category === 'safety_concern' && (
                  <View style={rs.safetyBanner}>
                    <ShieldAlert size={24} color={brand.ink} strokeWidth={2.2} />
                    <View style={{ flex: 1 }}>
                      <Text style={rs.safetyTitle}>If you or someone is in immediate danger</Text>
                      <Text style={rs.safetySub}>
                        Contact local emergency services (911 / 999 / 112) or reach out via Safe Return in your settings.
                      </Text>
                      <Pressable accessibilityRole="link" style={rs.safetyLinkRow} onPress={() => Linking.openURL('https://www.travel.state.gov/content/travel/en/international-travel/emergencies.html')}>
                        <Text style={rs.safetyLink}>Emergency resources →</Text>
                      </Pressable>
                    </View>
                  </View>
                )}
              </ScrollView>

              <SheetFoot>
                <SheetButton tone="ink" label="Done" onPress={handleClose} />
                {/* Block / Unblock CTA — only when subject is a user */}
                {subjectUserId && (
                  <SheetButton
                    testID="report-sheet-block-cta"
                    tone={isBlocked ? 'quiet' : 'danger'}
                    label={isBlocked ? `Unblock ${displayName}` : `Also block ${displayName}`}
                    onPress={handleBlock}
                    busy={blockBusy}
                    disabled={blockBusy}
                  />
                )}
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

  photoRow: { marginTop: space.sm, gap: space.sm },
  photoLabel: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },

  safetyBanner: {
    flexDirection: 'row', gap: space.md, marginHorizontal: SHEET_PAD, marginBottom: space.sm,
    backgroundColor: brand.tint, borderRadius: corner.tile, padding: 18,
  },
  safetyTitle: { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.35, color: brand.ink, marginBottom: 4 },
  safetySub: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.ink },
  safetyLinkRow: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  safetyLink: { fontSize: 15, lineHeight: 21, fontWeight: '700', color: brand.ink, textDecorationLine: 'underline' },
});
