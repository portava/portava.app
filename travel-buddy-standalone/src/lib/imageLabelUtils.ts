/**
 * imageLabelUtils — pure mapping functions for real-place image source labels.
 *
 * All user-facing strings are defined here as a single source of truth so
 * every card, detail, and accessibility surface stays consistent and this file
 * is the only change needed for localisation.
 *
 * Maps `imageSourceType` + `accuracyStatus` + `disclaimerRequired` from the
 * accuracy pipeline onto a `PlaceImageSourceLabel` enum, then resolves the
 * final display string and accessibility copy.
 */

// ── Label enum ────────────────────────────────────────────────────────────────

/**
 * Canonical label categories for place images.
 * Null means "no label should be shown" (unclassified or legacy sources).
 */
export type PlaceImageSourceLabel =
  | 'official_photo'   // official / trusted_provider / tourism_authority
  | 'venue_provided'   // verified_owner
  | 'traveler_photo'   // verified_user_photo
  | 'reference_ai'     // reference_grounded_ai
  | 'illustrative'     // generic_ai_illustration / category_fallback / map_fallback + disclaimerRequired
  | null;

// ── All user-facing strings (single localisation entry point) ─────────────────

export const IMAGE_LABEL_STRINGS = {
  /** Short badge text on compact cards. */
  official_photo:           tr('media.officialPhoto'),
  venue_provided:           tr('media.venueProvidedPhoto'),
  traveler_photo:           tr('media.travelerPhoto'),
  reference_ai_short:       tr('media.referenceGroundedPhoto'),
  illustrative_short:       tr('media.illustrativeImage'),

  /** Full disclosure text for info sheets and detail pages. */
  reference_ai_full:
    tr('media.createdUsingVerifiedImagesLocationSome'),
  illustrative_full:
    tr('media.illustrativeImageDoesNotShowActualLocation'),

  /** Info sheet */
  info_sheet_title:         tr('media.aboutThisImage'),

  /** Report flow */
  report_action_label:      tr('media.reportImage'),
  report_reason_label:      tr('media.thisImageDoesNotMatchPlace'),
  report_confirm_title:     tr('media.thanksWellReviewThis'),
  report_confirm_body:
    tr('media.wellLookIntoWhetherImageAccuratelyShows'),
  report_cancel:            tr('common.cancel'),
  report_submit:            tr('media.submitReport'),

  // What a screen reader says of an image with a disclaimer is one sentence, media.imageWithDisclaimer
  // (buildPlaceImageAccessibilityLabel below).
} as const;

// ── Source label derivation ───────────────────────────────────────────────────

/**
 * Map image provenance fields onto a `PlaceImageSourceLabel` category.
 *
 * @param imageSourceType   Nine-category source classification from the accuracy pipeline.
 * @param disclaimerRequired  When true, low-trust sources force the 'illustrative' label.
 */
export function derivePlaceImageSourceLabel(
  imageSourceType?: string | null,
  disclaimerRequired?: boolean | null,
): PlaceImageSourceLabel {
  switch (imageSourceType) {
    case 'official':
    case 'trusted_provider':
    case 'tourism_authority':
      return 'official_photo';
    case 'verified_owner':
      return 'venue_provided';
    case 'verified_user_photo':
      return 'traveler_photo';
    case 'reference_grounded_ai':
      return 'reference_ai';
    case 'generic_ai_illustration':
    case 'category_fallback':
    case 'map_fallback':
      return disclaimerRequired ? 'illustrative' : null;
    case null:
    case undefined:
      return null;
    default:
      // `imageSourceType` comes from backend/DB data, not a compile-time
      // guarantee — an unrecognized value here means the source was
      // misclassified (or the nine-type enum drifted) upstream. Warn rather
      // than silently rendering no badge, so a misclassification never goes
      // unnoticed.
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn(
          `[imageLabelUtils] Unrecognized imageSourceType "${imageSourceType}" — falling back to no badge.`,
        );
      }
      return null;
  }
}

// ── Short / compact label text ────────────────────────────────────────────────

/**
 * Short text shown in compact card badges.
 * Returns null when no badge should be rendered.
 */
export function shortLabelText(label: PlaceImageSourceLabel): string | null {
  switch (label) {
    case 'official_photo':  return IMAGE_LABEL_STRINGS.official_photo;
    case 'venue_provided':  return IMAGE_LABEL_STRINGS.venue_provided;
    case 'traveler_photo':  return IMAGE_LABEL_STRINGS.traveler_photo;
    case 'reference_ai':    return IMAGE_LABEL_STRINGS.reference_ai_short;
    case 'illustrative':    return IMAGE_LABEL_STRINGS.illustrative_short;
    default:                return null;
  }
}

// ── Full disclosure text for detail pages / info sheets ───────────────────────

/**
 * Full disclosure text for info sheets and detail-page labels.
 * Falls back to a supplied `disclaimerText` (from the backend accuracy pipeline)
 * when the label category doesn't carry its own copy.
 */
export function fullDisclaimerText(
  label: PlaceImageSourceLabel,
  backendDisclaimerText?: string | null,
): string | null {
  switch (label) {
    case 'reference_ai':  return IMAGE_LABEL_STRINGS.reference_ai_full;
    case 'illustrative':  return IMAGE_LABEL_STRINGS.illustrative_full;
    default:
      return backendDisclaimerText ?? null;
  }
}

// ── Accessibility label builder ───────────────────────────────────────────────

/**
 * Build an accessibility label that includes the disclaimer when required.
 *
 * @param altText           Base description of the image (e.g. the place name).
 * @param disclaimerRequired  Whether a disclaimer must be announced to screen readers.
 * @param disclaimer          The disclaimer copy to append.
 */
export function buildPlaceImageAccessibilityLabel(
  altText: string,
  disclaimerRequired: boolean,
  disclaimer: string | null,
): string {
  if (disclaimerRequired && disclaimer) {
    return tr('media.imageWithDisclaimer', { description: altText, disclaimer });
  }
  return altText;
}

import { tr } from '../i18n/index.ts';
