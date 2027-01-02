/**
 * ImageSourceBadge — compact image-source label overlay for place image cards.
 *
 * Renders a small pill showing the source category. When `disclaimerRequired`
 * is true the pill uses a warning-style treatment with an info icon. Tapping
 * opens `ImageInfoSheet` which shows the full disclosure text and (for place
 * images) a "Report image" entry that leads to `ImageReportSheet`.
 *
 * Usage on compact cards:
 *   <ImageSourceBadge
 *     sourceLabel={placeImage.sourceLabel}
 *     disclaimerRequired={placeImage.disclaimerRequired}
 *     disclaimerText={placeImage.disclaimerText}
 *     placeId={place.id}
 *     imageUrl={placeImage.url}
 *     style={styles.badgePosition}
 *   />
 */
import React, { useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import { Info, CheckCircle, Camera, Sparkles, TriangleAlert, X } from 'lucide-react-native';
import { radius, space } from '../../theme/tokens.ts';
import { brand, corner } from '../../theme/brand.ts';
import { choice, sheet } from '../ui/formKit.tsx';
import { IMAGE_LABEL_STRINGS, shortLabelText, type PlaceImageSourceLabel } from '../../lib/imageLabelUtils.ts';
import { ImageReportSheet } from './ImageReportSheet.tsx';

// ── Props ─────────────────────────────────────────────────────────────────────

export interface ImageSourceBadgeProps {
  sourceLabel: PlaceImageSourceLabel;
  disclaimerRequired: boolean;
  disclaimerText: string | null;
  /** Place ID — required to enable the "Report image" action. Omit for non-place images. */
  placeId?: string | null;
  /** The image URL being shown — passed to the report flow. */
  imageUrl?: string | null;
  /** Extra style for positioning the badge (e.g. absolute placement). */
  style?: object;
  testID?: string;
}

// ── Icon per label category ───────────────────────────────────────────────────

function LabelIcon({ label, size, col }: { label: PlaceImageSourceLabel; size: number; col: string }) {
  switch (label) {
    case 'official_photo':
    case 'venue_provided':
      return <CheckCircle size={size} strokeWidth={2.3} color={col} />;
    case 'traveler_photo':
      return <Camera size={size} strokeWidth={2.3} color={col} />;
    case 'reference_ai':
      return <Sparkles size={size} strokeWidth={2.3} color={col} />;
    case 'illustrative':
      return <TriangleAlert size={size} strokeWidth={2.3} color={col} />;
    default:
      return <Info size={size} strokeWidth={2.3} color={col} />;
  }
}

// ── Component ─────────────────────────────────────────────────────────────────

export function ImageSourceBadge({
  sourceLabel,
  disclaimerRequired,
  disclaimerText,
  placeId,
  imageUrl,
  style,
  testID,
}: ImageSourceBadgeProps) {
  const [infoOpen, setInfoOpen]     = useState(false);
  const [reportOpen, setReportOpen] = useState(false);

  const labelText = shortLabelText(sourceLabel);

  // Render nothing when there's no label and no disclaimer to surface.
  if (!labelText && !disclaimerRequired) return null;

  const displayText = labelText ?? IMAGE_LABEL_STRINGS.illustrative_short;

  return (
    <>
      <Pressable
        onPress={() => setInfoOpen(true)}
        // One that has something to explain stands on the tint of the brand, with the mark beside it.
        style={[bs.pill, (disclaimerRequired || sourceLabel === 'illustrative') && bs.pillNote, style]}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={`Image source: ${displayText}. Tap for details.`}
        testID={testID ?? 'image-source-badge'}
      >
        <LabelIcon label={sourceLabel} size={14} col={brand.ink} />
        <Text style={bs.pillText} numberOfLines={1}>
          {displayText}
        </Text>
        {disclaimerRequired && (
          <Info size={14} strokeWidth={2.3} color={brand.ink} />
        )}
      </Pressable>

      {/* Info sheet */}
      <Modal
        visible={infoOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setInfoOpen(false)}
      >
        <Pressable accessible={false} style={bs.backdrop} onPress={() => setInfoOpen(false)} />
        <View style={bs.sheet} testID="image-info-sheet">
          {/* Header */}
          <View style={bs.sheetHead}>
            <Text accessibilityRole="header" style={sheet.title}>{IMAGE_LABEL_STRINGS.info_sheet_title}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Close image information" onPress={() => setInfoOpen(false)} style={({ pressed }) => [sheet.close, pressed && choice.pressed]} hitSlop={8} testID="image-info-close">
              <X size={21} strokeWidth={2.3} color={brand.ink} />
            </Pressable>
          </View>

          {/* Source label */}
          <View style={bs.sheetSource}>
            <LabelIcon label={sourceLabel} size={20} col={brand.ink} />
            <Text style={bs.sheetLabel}>{displayText}</Text>
          </View>

          {/* Full disclaimer text (when present) */}
          {disclaimerText ? (
            <Text style={bs.sheetBody}>{disclaimerText}</Text>
          ) : null}

          {/* Report action — only when a place ID is provided */}
          {placeId && imageUrl ? (
            <Pressable accessibilityRole="button"
              style={({ pressed }) => [sheet.second, pressed && choice.pressed]}
              onPress={() => {
                setInfoOpen(false);
                // Small delay so the info sheet closes first
                setTimeout(() => setReportOpen(true), 150);
              }}
              testID="image-info-report-btn"
            >
              <TriangleAlert size={19} strokeWidth={2.3} color={brand.ink} />
              <Text style={sheet.secondText}>{IMAGE_LABEL_STRINGS.report_action_label}</Text>
            </Pressable>
          ) : null}
        </View>
      </Modal>

      {/* Report sheet */}
      {placeId && imageUrl ? (
        <ImageReportSheet
          visible={reportOpen}
          onClose={() => setReportOpen(false)}
          placeId={placeId}
          imageUrl={imageUrl}
        />
      ) : null}
    </>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const bs = StyleSheet.create({
  pill: {
    flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start',
    backgroundColor: brand.paper, paddingHorizontal: 11, paddingVertical: 6, borderRadius: radius.pill,
  },
  pillNote: { backgroundColor: brand.tint },
  pillText: { fontSize: 13, lineHeight: 17, fontWeight: '700', letterSpacing: -0.15, color: brand.ink, flexShrink: 1 },

  // ── Info sheet ──────────────────────────────────────────────────────────────
  backdrop: { ...sheet.shade },
  sheet: {
    position: 'absolute', left: space.md, right: space.md, bottom: 40, maxWidth: 520, marginHorizontal: 'auto',
    backgroundColor: brand.paper, borderRadius: corner.card, padding: 20, gap: space.md,
  },
  sheetHead: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md },
  sheetSource: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  sheetLabel: { flexShrink: 1, fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.45, color: brand.ink },
  sheetBody: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.ink },
});
