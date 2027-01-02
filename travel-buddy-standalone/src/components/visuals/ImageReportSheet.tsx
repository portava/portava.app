/**
 * ImageReportSheet — "Report image" flow for real-place images.
 *
 * Presents a single reason: "This image does not match the place."
 * On confirm, calls POST /api/places/:id/image-report.
 * Shows a brief confirmation and disables the action for the session.
 *
 * The action is disabled for the same (placeId + imageUrl) combination once
 * a report has been submitted successfully, so the user cannot double-report.
 */
import React, { useState, useRef } from 'react';
import {
  View, Text, Pressable, StyleSheet, ActivityIndicator,
} from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import { X, TriangleAlert, CircleCheckBig } from 'lucide-react-native';
import { space } from '../../theme/tokens.ts';
import { brand } from '../../theme/brand.ts';
import { choice, field, people, sheet } from '../ui/formKit.tsx';
import { IMAGE_LABEL_STRINGS } from '../../lib/imageLabelUtils.ts';
import { freshToken } from '../../services/apiToken.ts'; import { currentAccountKey } from '../../services/observedOwnerSnapshot.ts';

// ── Session-level dedup store ─────────────────────────────────────────────────

/** Tracks (account|placeId|imageUrl) combos that have already been reported this session. */
const _reported = new Set<string>();

function reportKey(placeId: string, imageUrl: string): string {
  return `${currentAccountKey()}|${placeId}|${imageUrl}`;
}

// ── API call ──────────────────────────────────────────────────────────────────

function apiBase(): string {
  return process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
}

async function submitImageReport(
  placeId: string,
  imageUrl: string,
  reason: string,
): Promise<{ ok: boolean; error?: string }> {
  const base = apiBase();
  if (!base) return { ok: false, error: 'not_configured' };

  let token: string | null = null;
  try { token = await freshToken(); } catch { /* no-op */ }

  try {
    const res = await fetch(`${base}/api/places/${encodeURIComponent(placeId)}/image-report`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ imageUrl, reason }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, error: (body as any)?.error ?? `http_${res.status}` };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

// ── Props ─────────────────────────────────────────────────────────────────────

export interface ImageReportSheetProps {
  visible: boolean;
  onClose: () => void;
  placeId: string;
  imageUrl: string;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function ImageReportSheet({
  visible,
  onClose,
  placeId,
  imageUrl,
}: ImageReportSheetProps) {
  'use no memo'; const [step, setStep]           = useState<'choose' | 'done'>('choose');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError]           = useState<string | null>(null);

  const key        = reportKey(placeId, imageUrl);
  const alreadyDone = _reported.has(key);

  function handleClose() {
    onClose();
    // Reset local state (but keep the session-level dedup intact)
    setTimeout(() => {
      setStep('choose');
      setError(null);
      setSubmitting(false);
    }, 300);
  }

  async function handleSubmit() {
    if (submitting || alreadyDone) return;
    setSubmitting(true);
    setError(null);

    const result = await submitImageReport(placeId, imageUrl, 'wrong_place');
    setSubmitting(false);

    if (result.ok) {
      _reported.add(key);
      setStep('done');
    } else {
      // Surface the error but keep the sheet open so the user can retry.
      setError('Could not submit. Please try again.');
    }
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={handleClose}
    >
      <Pressable accessible={false} style={rs.backdrop} onPress={handleClose} />
      <View style={[sheet.body, rs.sheet]} testID="image-report-sheet">

        {step === 'choose' ? (
          <>
            {/* Header */}
            <View style={sheet.head}>
              <Text accessibilityRole="header" style={sheet.title}>{IMAGE_LABEL_STRINGS.report_action_label}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Close image report" onPress={handleClose} style={({ pressed }) => [sheet.close, pressed && choice.pressed]} hitSlop={8} testID="image-report-close">
                <X size={21} strokeWidth={2.3} color={brand.ink} />
              </Pressable>
            </View>

            {/* Single reason option */}
            <Pressable accessibilityRole="button" accessibilityLabel={IMAGE_LABEL_STRINGS.report_reason_label} accessibilityState={{ busy: submitting, disabled: submitting || alreadyDone }}
              style={({ pressed }) => [choice.tile, rs.option, alreadyDone && rs.optionDone, pressed && choice.pressed]}
              onPress={handleSubmit}
              disabled={submitting || alreadyDone}
              testID="image-report-reason-btn"
            >
              {alreadyDone ? <CircleCheckBig size={24} strokeWidth={2.2} color={brand.secondary} /> : <TriangleAlert size={24} strokeWidth={2.2} color={brand.ink} />}
              <Text style={[rs.optionText, alreadyDone && rs.optionTextDone]}>{IMAGE_LABEL_STRINGS.report_reason_label}</Text>
              {submitting ? (
                <ActivityIndicator size="small" color={brand.ink} />
              ) : null}
            </Pressable>

            {alreadyDone ? <Text style={[field.hint, rs.error]}>You already reported this picture. Thank you.</Text> : null}
            {error ? (
              <Text style={[field.error, rs.error]}>{error}</Text>
            ) : null}

            <Pressable accessibilityRole="button" style={({ pressed }) => [sheet.second, rs.foot, pressed && choice.pressed]} onPress={handleClose} testID="image-report-cancel">
              <Text style={sheet.secondText}>{IMAGE_LABEL_STRINGS.report_cancel}</Text>
            </Pressable>
          </>
        ) : (
          /* Confirmation step */
          <>
            <View style={people.state} testID="image-report-confirmation">
              <CircleCheckBig size={52} strokeWidth={2} color={brand.orange} />
              <Text style={people.stateTitle}>{IMAGE_LABEL_STRINGS.report_confirm_title}</Text>
              <Text style={[people.stateText, rs.doneBody]}>{IMAGE_LABEL_STRINGS.report_confirm_body}</Text>
            </View>
            <Pressable accessibilityRole="button" style={({ pressed }) => [sheet.main, rs.foot, pressed && choice.pressed]} onPress={handleClose} testID="image-report-done">
              <Text style={sheet.mainText}>Done</Text>
            </Pressable>
          </>
        )}
      </View>
    </Modal>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const rs = StyleSheet.create({
  backdrop: { ...sheet.shade },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, marginHorizontal: 'auto', paddingBottom: 40 },
  option: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-start', gap: 14, marginHorizontal: 20 },
  optionText: { flex: 1, fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  /** Reported: no longer something to press, so without the ground of a button. */
  optionDone: { backgroundColor: 'transparent', borderWidth: 1.5, borderColor: brand.soft },
  optionTextDone: { color: brand.secondary },
  error: { marginHorizontal: 20, marginTop: space.md },
  foot: { marginHorizontal: 20, marginTop: space.md },
  doneBody: { paddingHorizontal: 20 },
});
