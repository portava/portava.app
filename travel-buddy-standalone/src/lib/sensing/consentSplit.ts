/**
 * consentSplit — the WORDS of OD-MAP-6's three separate passive-sensing
 * consents, keyed by the disclosure version the server records for each.
 *
 * OD-MAP-6 (docs/ops/owner-decisions-20261004.md): "Separate consent for
 * on-device capture, contribution upload, and each secondary use. Make it
 * revocable; don't bundle it with general app consent."
 *
 * Lead ruling on Q-L20 (2026-10-06): each consent says, in plain words, what is
 * captured, where it goes, who sees it, and how to turn it off. This is the
 * lane's draft, approved by the lead in review and PENDING LEGAL REVIEW
 * (docs/ops/lead-rulings-20261006.md; docs/contracts/sensing-consent-split-v1.md
 * carries the same text). The server's `sensing_consent_split_enabled` flag stays
 * off until that review signs off.
 *
 * The versions MUST equal the server's SENSING_CONSENT_DISCLOSURE_VERSIONS
 * (artifacts/api-server/src/lib/sensingConsentGrants.ts): both sides pin the same
 * literals in their tests. A version this build has no words for is shown as
 * "update the app", never as other words.
 *
 * PURE. No I/O.
 */

export type SensingConsentScope = 'capture' | 'upload' | 'surface';
export const SENSING_CONSENT_SCOPES: readonly SensingConsentScope[] = ['capture', 'upload', 'surface'];

export interface SensingConsentWords {
  version: string;
  title: string;
  /** What is captured or used. */
  what: string;
  /** Where it goes. */
  where: string;
  /** Who sees it. */
  who: string;
  /** How to turn it off, and what happens then. */
  off: string;
  /** When it has an effect only together with an earlier consent, say so. */
  needs?: string;
}

export const SENSING_CONSENT_WORDS: Readonly<Record<SensingConsentScope, SensingConsentWords>> = Object.freeze({
  capture: Object.freeze({
    version: 'sensing_capture_v1',
    title: tr('intel.senseAreaAroundMePhone'),
    what: tr('intel.yourPhoneWorksOutRoughSignalsFrom'),
    where: tr('intel.everythingStaysPhoneNothingSentAnywhere'),
    who: tr('intel.onlyInsideAppExampleSoCompassCan'),
    off: tr('intel.turnOffAnyTimeHereSensingStops'),
  }),
  upload: Object.freeze({
    version: 'sensing_upload_v1',
    title: tr('intel.sendMyAreaSignalsImproveLiveInformation'),
    what: tr('intel.theRoughSignalsFromSwitchAboveNever'),
    where: tr('intel.sentPortavaUnderShortLivedCodeDoes'),
    who: tr('intel.noOneSeesSignalsTheirOwnThey'),
    off: tr('intel.turnOffAnyTimeHerePhoneStops'),
    needs: tr('intel.hasEffectOnlyWhileSenseAreaAround'),
  }),
  surface: Object.freeze({
    version: 'sensing_surface_v1',
    title: tr('intel.letCombinedResultsIncludeMySignalsShown'),
    what: tr('intel.whetherAreaLooksBusyRightNowWorked'),
    where: tr('intel.shownPortavaOtherTravellersPeopleHere'),
    who: tr('intel.otherTravellersUsingPortavaOnlyEver'),
    off: tr('intel.turnOffAnyTimeHereSignalsSent'),
    needs: tr('intel.hasEffectOnlyWhileBothSwitchesAbove'),
  }),
});

/** The words for a scope if THIS build has the version the server says is in force, else null ("update the app"). */
export function wordsFor(scope: SensingConsentScope, serverVersion: string | null | undefined): SensingConsentWords | null {
  const w = SENSING_CONSENT_WORDS[scope];
  return serverVersion && w.version === serverVersion ? w : null;
}

/** The minimal shape of a consent read this decision needs (services/sensingConsent's SensingConsentRead). */
export type ConsentReadLike =
  | { status: 'ok'; state: { available: boolean; consents: Record<SensingConsentScope, { effective: boolean }> } }
  | { status: 'unreadable' };

/**
 * What the person's three consents allow the passive capture loop to do. A
 * consent that could not be read allows NOTHING. Upload needs capture.
 */
export function sensingCaptureDecision(read: ConsentReadLike | { status: string } | null | undefined): { capture: boolean; upload: boolean } {
  if (!read || read.status !== 'ok') return { capture: false, upload: false };
  const { available, consents: c } = (read as Extract<ConsentReadLike, { status: 'ok' }>).state;
  const capture = available === true && c.capture?.effective === true;
  return { capture, upload: capture && c.upload?.effective === true };
}

import { tr } from '../../i18n/index.ts';
