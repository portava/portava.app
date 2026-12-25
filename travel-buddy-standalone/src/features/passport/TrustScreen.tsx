/**
 * TrustScreen — the Passport Trust & Credentials surface (spec §9/§10/§11,
 * TABLE 12/13/14).
 *
 * Renders the SERVER-projected trust summary: the qualitative label and the
 * evidence-aware confidence band always; the 0–100 numeric score ONLY where the
 * server chose to expose it (self / permitted view, §9). Below that: the
 * domain-specific trust categories (TABLE 12), the positive credentials list
 * (TABLE 13) and the positive capability chips (TABLE 14).
 *
 * HARD RULES honoured here:
 *   • Never render private report counts, moderation evidence or safety history
 *     (§10) — the screen only ever reads the whitelisted positive fields the
 *     projection carries.
 *   • The numeric score is shown only when `trust.score` is a number (self /
 *     permitted view); otherwise the qualitative label stands alone.
 *   • The client does NOT infer authorization from the score (§11): capability
 *     chips and domain applicability come from server-owned capability flags.
 *
 * Palette matches the light "paper" passport surfaces (MyWorldScreen /
 * passport/country): green (`color.success`) for verified/positive trust, teal
 * (`color.deep`) for accents, gold (`color.warn`) for earned reputation. Colour
 * is never the only status indicator — every state carries text + iconography
 * (§27).
 */
import React, { useEffect, useRef } from 'react';
import {
  View,
  Text,
  ScrollView,
  Pressable,
  ActivityIndicator,
  StyleSheet,
} from 'react-native';
import { router } from 'expo-router';
import { trackTrustSummaryViewed } from './passportTelemetry.ts';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ShieldCheck,
  ShieldHalf,
  Gauge,
  Plane,
  Users,
  Handshake,
  Sparkles,
  Compass,
  Fingerprint,
  CalendarCheck,
  Star,
  BadgeCheck,
  Info,
  TrendingUp,
} from 'lucide-react-native';
import { ArrowLeft } from '../../components/icons/directional.tsx';
import { color, space, radius, type as t, avatar, icon } from '../../theme/tokens.ts';
import {
  useTrustProjection,
  deriveTrustView,
  NOT_APPLICABLE,
  type TrustProjectionEnvelope,
  type TrustView,
  type TrustDomainRow,
  type CredentialProjection,
} from './useTrustProjection.ts';
import { useContributions } from './useContributions.ts';
import { ContributionCard } from './ContributionCard.tsx';
import {
  contributionsFromCredentials,
  hasContributionSignal,
  type ContributionProjection,
} from '../../services/passportContributions.ts'; import { formatDecimal, ltrText, tr, titleThen, labelled } from '../../i18n/index.ts'; import { inARow } from '../../lib/inARow.ts'; import { withNote } from '../../lib/inLine.ts';

// ── Icon helpers ─────────────────────────────────────────────────────────────

type IconCmp = typeof ShieldCheck;

/** Domain → glyph (TABLE 12). */
function domainIcon(key: string): IconCmp {
  switch (key) {
    case 'overall': return Gauge;
    case 'traveler': return Plane;
    case 'trip_guest': return Users;
    case 'trip_host': return Handshake;
    case 'contributor': return Sparkles;
    case 'buddy': return Compass;
    default: return ShieldCheck;
  }
}

/** Credential key → glyph (TABLE 13). */
function credentialIcon(cred: CredentialProjection): IconCmp {
  if (cred.key === 'identity') return Fingerprint;
  if (cred.key === 'established') return CalendarCheck;
  if (cred.key === 'trip_experience') return Plane;
  if (cred.key.startsWith('strength_')) return Star;
  return BadgeCheck;
}

// ── Score hero ───────────────────────────────────────────────────────────────

function ScoreHero({ view }: { view: TrustView }) {
  return (
    <View style={s.hero} accessibilityLabel={tr('intel.trustSummary')}>
      <View style={s.heroBadge}>
        <ShieldCheck size={icon.s22} color={color.success} />
      </View>

      {view.hasScore ? (
        <View style={s.scoreRow} accessibilityLabel={tr('intel.trustScoreOut100', { score: view.score ?? '' })}>
          <Text style={s.scoreValue}>{view.score}</Text>
          <Text style={s.scoreDenom}>/ 100</Text>
        </View>
      ) : null}

      <Text style={s.heroLabel} numberOfLines={2}>
        {view.label}
      </Text>

      {/* Confidence awareness (§10): the evidence level, not just the number. */}
      <View style={s.confidence} accessibilityLabel={tr('intel.confidence', { confidenceLabel: view.confidenceLabel })}>
        <Gauge size={icon.s14} color={color.deep} />
        <Text style={s.confidenceLabel}>{view.confidenceLabel}</Text>
      </View>
      <Text style={s.confidenceCopy}>{view.confidenceCopy}</Text>

      {/* Server-chosen strongest areas (§9/§10). Rendered verbatim; when the
          server sent none, nothing is rendered — no placeholder, no copy. */}
      {view.strengths.length > 0 ? (
        <View style={s.strengths} accessibilityLabel={tr('intel.strongestAreas', { strengths: inARow(view.strengths) })}>
          {view.strengths.map((strength) => (
            <View key={strength} style={s.strengthChip}>
              <Star size={icon.s14} color={color.deep} />
              <Text style={s.strengthText} numberOfLines={1}>{strength}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

// ── Domain trust (TABLE 12) ──────────────────────────────────────────────────

function DomainRow({ row }: { row: TrustDomainRow }) {
  const Glyph = domainIcon(row.key);
  // §10 / census-passport P45 — when the word is NOT a measurement, say so beside
  // the word. A substituted neutral 50 and a genuinely measured standing
  // otherwise print identically, which is the conflation that kept P45 open.
  const note = row.basisNote;
  return (
    <View style={s.domainBlock}>
      <View
        style={s.domainRow}
        accessibilityLabel={
          note ? titleThen(labelled(row.domain, row.standing), note) : labelled(row.domain, row.standing)
        }
      >
        <Glyph size={icon.s16} color={row.applicable ? color.deep : color.faint} />
        <Text style={[s.domainName, !row.applicable && s.domainNameMuted]} numberOfLines={1}>
          {row.domain}
        </Text>
        <View
          style={[s.standingPill, row.applicable ? s.standingPillOn : s.standingPillOff]}
        >
          <Text
            style={[s.standingText, row.applicable ? s.standingTextOn : s.standingTextOff]}
            numberOfLines={1}
          >
            {row.standing}
          </Text>
        </View>
      </View>
      {note ? <Text style={s.basisNote}>{note}</Text> : null}
    </View>
  );
}

// ── Credential (TABLE 13) ────────────────────────────────────────────────────

function CredentialRow({ cred }: { cred: CredentialProjection }) {
  const Glyph = credentialIcon(cred);
  const verified = cred.tier === 'verified';
  return (
    <View style={s.credRow} accessibilityLabel={withNote(cred.label, cred.detail)}>
      <View style={[s.credIcon, verified ? s.credIconVerified : s.credIconPositive]}>
        <Glyph size={icon.s16} color={verified ? color.success : color.deep} />
      </View>
      <View style={s.credText}>
        <Text style={s.credLabel} numberOfLines={1}>{cred.label}</Text>
        {cred.detail ? (
          <Text style={s.credDetail} numberOfLines={1}>{cred.detail}</Text>
        ) : null}
      </View>
      {verified ? (
        <BadgeCheck size={icon.s16} color={color.success} accessibilityLabel={tr('intel.verified')} />
      ) : null}
    </View>
  );
}

// ── Capability chips (TABLE 14) ──────────────────────────────────────────────

function CapabilityChips({ view }: { view: TrustView }) {
  return (
    <View style={s.chips}>
      {view.capabilityChips.map((chip) => (
        <View key={chip.key} style={s.chip} accessibilityLabel={chip.label}>
          <BadgeCheck size={icon.s14} color={color.success} />
          <Text style={s.chipText}>{chip.label}</Text>
        </View>
      ))}
    </View>
  );
}

// ── Recovery hints (owner-only) ──────────────────────────────────────────────

/**
 * Ordered, server-authored steps the OWNER can take to rebuild standing.
 *
 * Owner-only by construction: the server sends `trust.recoveryHints` ONLY on the
 * owner's own view (a non-self viewer's projection has no such key), so a
 * non-empty list here already means "this is the owner". The screen renders the
 * strings verbatim, in server order — it never composes, translates or tops up
 * advice of its own, and shows nothing at all when the server sent nothing.
 */
function RecoveryHintRow({ hint }: { hint: string }) {
  return (
    <View style={s.hintRow} accessibilityLabel={hint}>
      <TrendingUp size={icon.s16} color={color.deep} />
      <Text style={s.hintText}>{hint}</Text>
    </View>
  );
}

// ── Section header ───────────────────────────────────────────────────────────

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <Text style={s.sectionTitle}>{children}</Text>;
}

// ── State views ──────────────────────────────────────────────────────────────

function LoadingView() {
  return (
    <View style={s.center}>
      <ActivityIndicator color={color.signal} />
      <Text style={s.centerText}>{tr('intel.loadingYourTrustSummary')}</Text>
    </View>
  );
}

function ErrorView({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <View style={s.center}>
      <ShieldHalf size={icon.s26} color={color.faint} />
      <Text style={s.centerTitle}>{tr('intel.couldntLoadTrust')}</Text>
      <Text style={s.centerText}>{message}</Text>
      <Pressable style={s.retryBtn} onPress={onRetry} accessibilityRole="button">
        <Text style={s.retryText}>{tr('intel.tapToRetry')}</Text>
      </Pressable>
    </View>
  );
}

/**
 * The projection LOADED but the server could not read this person's trust
 * records. The rows below are the server's fallback shape, not measurements, so
 * this says so above them and offers the same retry the error view offers.
 *
 * Deliberately a BANNER rather than a replacement for the screen: blanking the
 * screen on a failed read is the other half of the same defect — the owner's
 * ruling is that unavailable information is labelled, not hidden and not
 * dressed up as a result.
 */
function DegradedBanner({ onRetry }: { onRetry: () => void }) {
  return (
    <View style={s.degradedBanner} accessibilityLabel={tr('intel.trustRecordsUnavailableRightNow2')}>
      <ShieldHalf size={icon.s16} color={color.faint} />
      <View style={s.degradedText}>
        <Text style={s.degradedTitle}>{tr('intel.trustRecordsUnavailableRightNow2')}</Text>
        <Text style={s.degradedCopy}>
          {tr('intel.nothingBelowMeasurementTravelerTryAgain')}
        </Text>
      </View>
      <Pressable style={s.degradedRetry} onPress={onRetry} accessibilityRole="button">
        <Text style={s.retryText}>{tr('common.retry')}</Text>
      </Pressable>
    </View>
  );
}

/** Shown when the projection loaded but the server did not include trust for
 *  this viewer (e.g. trust not permitted in this context). */
function UnavailableView() {
  return (
    <View style={s.center}>
      <ShieldHalf size={icon.s26} color={color.faint} />
      <Text style={s.centerTitle}>{tr('intel.trustSummaryIsntAvailable')}</Text>
      <Text style={s.centerText}>
        {tr('intel.thisTravelersTrustDetailsArentShown')}
      </Text>
    </View>
  );
}

// ── Screen ─────────────────────────────────────────────────────────────────────

export interface TrustScreenProps {
  /** Optional target user (UUID / @handle). Defaults to the signed-in user. */
  userId?: string;
  /** Test seam: inject a prebuilt projection to bypass the data hook. */
  projectionOverride?: TrustProjectionEnvelope;
  /** Test seam: inject prebuilt contribution reputation (bypasses the fetch). */
  contributionsOverride?: ContributionProjection | null;
}

export default function TrustScreen({
  userId,
  projectionOverride,
  contributionsOverride,
}: TrustScreenProps = {}) {
  const insets = useSafeAreaInsets();
  const hook = useTrustProjection(userId);

  const projection = projectionOverride ?? hook.projection;
  const loading = projectionOverride ? false : hook.loading;
  const error = projectionOverride ? null : hook.error;

  const view: TrustView | null = projection ? deriveTrustView(projection) : null;

  // §32 trust_summary_viewed — fire once the trust summary is actually shown.
  // Ids/enums only: the viewed user's id (when not self) and whether a numeric
  // score was exposed — never the score itself or any report/moderation data.
  const viewedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!projection || !view?.hasTrust || viewedRef.current === projection.userId) return;
    viewedRef.current = projection.userId;
    trackTrustSummaryViewed({
      ...(projection.viewerContext !== 'self' ? { subjectId: projection.userId } : {}),
      hasScore: view.hasScore,
    });
  }, [view, projection]);

  // §20 contribution reputation. Prefer the dedicated reputation route; fall
  // back to the contribution-relevant credentials the projection already
  // carries. The fetch is disabled whenever a test seam is supplied so
  // override-driven renders stay fully inert (no network, no async setState).
  const contribHook = useContributions(projection?.userId, {
    enabled: !!view?.hasTrust && !projectionOverride && contributionsOverride === undefined,
    projection,
  });
  const contributions: ContributionProjection | null =
    contributionsOverride !== undefined
      ? contributionsOverride
      : contribHook.contributions ?? contributionsFromCredentials(projection?.credentials);

  return (
    <View style={[s.root, { paddingTop: insets.top }]}>
      {/* Header */}
      <View style={s.header}>
        <Pressable
          style={s.backBtn}
          onPress={() => router.back()}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={tr('common.goBack')}
        >
          <ArrowLeft size={icon.s20} color={color.ink} />
        </Pressable>
        <View style={s.titleRow}>
          <ShieldCheck size={icon.s16} color={color.deep} />
          <Text style={s.title} numberOfLines={1}>
            {tr('intel.trustCredentials')}
          </Text>
        </View>
        <View style={s.backBtn} />
      </View>

      <ScrollView
        style={s.scroll}
        contentContainerStyle={[s.scrollContent, { paddingBottom: insets.bottom + space.xxl }]}
        showsVerticalScrollIndicator={false}
      >
        {loading ? (
          <LoadingView />
        ) : error || contribHook.restricted ? (
          <ErrorView message={error ?? tr('intel.accessChangedCheckPassportAgain')} onRetry={hook.reload} />
        ) : !view || !view.hasTrust ? (
          <UnavailableView />
        ) : (
          <>
            {view.degraded ? <DegradedBanner onRetry={hook.reload} /> : null}

            <ScoreHero view={view} />

            {/* Domain-specific trust (§9, TABLE 12) */}
            <SectionTitle>{tr('intel.trustByArea')}</SectionTitle>
            <View style={s.card}>
              {view.domains.map((row) => (
                <DomainRow key={row.key} row={row} />
              ))}
            </View>

            {/* Ways to strengthen (§10) — owner-only recovery advice the server
                projected for THIS viewer. Rendered only when the server sent
                hints; nothing is inferred or defaulted when it did not. */}
            {view.recoveryHints.length > 0 ? (
              <>
                <SectionTitle>{tr('intel.waysStrengthenStanding')}</SectionTitle>
                <View style={s.card}>
                  {view.recoveryHints.map((hint) => (
                    <RecoveryHintRow key={hint} hint={hint} />
                  ))}
                </View>
              </>
            ) : null}

            {/* Positive credentials (TABLE 13) */}
            {view.credentials.length > 0 ? (
              <>
                <SectionTitle>{tr('intel.credentials')}</SectionTitle>
                <View style={s.card}>
                  {view.credentials.map((cred) => (
                    <CredentialRow key={cred.key} cred={cred} />
                  ))}
                </View>
              </>
            ) : null}

            {/* Contribution reputation (§20, TABLE 21) — positive, organic only.
                Paid contributions and private moderation data are never part of
                the ContributionProjection shape, so they can't surface here. The
                card is self-contained (its own heading), so no SectionTitle. */}
            {hasContributionSignal(contributions) ? (
              <ContributionCard data={contributions} />
            ) : null}

            {contribHook.serviceReviews && <>
              <SectionTitle>{tr('intel.verifiedBuddyService')}</SectionTitle>
              <View style={s.card}>
                {([{role:tr('intel.asBuddy'),count:contribHook.serviceReviews.asBuddy,average:contribHook.serviceReviews.averageAsBuddy},
                  {role:tr('intel.asTraveler'),count:contribHook.serviceReviews.asTraveler,average:contribHook.serviceReviews.averageAsTraveler}]).map(row=>(
                    <Text key={row.role} style={s.noteText}>{row.role} · {!row.count ? tr('intel.insufficientReviewHistory') : row.average===null ? tr('intel.releasedReviews', { count: row.count }) : tr('intel.releasedReviewsRating', { count: row.count, rating: ltrText(formatDecimal(row.average)+'/5') })}</Text>
                  ))}
              </View>
            </>}
            {/* Positive capabilities (TABLE 14) */}
            {view.capabilityChips.length > 0 ? (
              <>
                <SectionTitle>{tr('intel.whatThisUnlocks')}</SectionTitle>
                <CapabilityChips view={view} />
              </>
            ) : null}

            {/* §11: server owns authorization — the client never infers it. */}
            <View style={s.note}>
              <Info size={icon.s14} color={color.mute} />
              <Text style={s.noteText}>
                {tr('intel.portavaDecidesWhatEachCapabilityUnlocks')
}
              </Text>
            </View>
          </>
        )}
      </ScrollView>
    </View>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: color.paper,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: color.haze,
    gap: space.sm,
  },
  backBtn: {
    width: avatar.s36,
    height: avatar.s36,
    borderRadius: avatar.s36 / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.xs,
  },
  title: {
    ...t.title,
    fontSize: 17,
    color: color.ink, flexShrink: 1,
  },
  scroll: { flex: 1 },
  scrollContent: { paddingTop: space.sm },

  // Hero
  hero: {
    alignItems: 'center',
    marginHorizontal: space.lg,
    marginTop: space.md,
    paddingVertical: space.xl,
    paddingHorizontal: space.lg,
    backgroundColor: color.paperRaised,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.haze,
    gap: space.xs,
  },
  heroBadge: {
    width: avatar.s44,
    height: avatar.s44,
    borderRadius: avatar.s44 / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(46,125,91,0.10)',
    marginBottom: space.xs,
  },
  scoreRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: space.xs,
  },
  scoreValue: {
    ...t.hero,
    fontSize: 44,
    lineHeight: 46,
    color: color.ink,
  },
  scoreDenom: {
    ...t.small,
    color: color.faint,
    fontFamily: 'Courier',
    marginBottom: 6,
  },
  heroLabel: {
    ...t.heading,
    color: color.deep,
    textAlign: 'center',
  },
  confidence: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    marginTop: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: 5,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(10,61,74,0.08)',
  },
  confidenceLabel: {
    ...t.small,
    color: color.deep,
    fontWeight: '700',
    fontSize: 12,
  },
  confidenceCopy: {
    ...t.small,
    color: color.mute,
    textAlign: 'center',
    marginTop: space.xs,
    paddingHorizontal: space.sm,
  },
  strengths: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: space.xs,
    marginTop: space.sm,
  },
  strengthChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    paddingHorizontal: space.sm,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: color.paper,
    borderWidth: 1,
    borderColor: color.haze,
  },
  strengthText: {
    ...t.small,
    color: color.deep,
    fontWeight: '600',
    fontSize: 12,
  },

  // Section
  sectionTitle: {
    ...t.small,
    color: color.mute,
    fontFamily: 'Courier',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    fontSize: 11,
    marginTop: space.xl,
    marginBottom: space.sm,
    marginHorizontal: space.lg,
  },
  degradedBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginHorizontal: space.lg,
    marginBottom: space.md,
    backgroundColor: color.paperRaised,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.haze,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  degradedText: {
    flex: 1,
  },
  degradedTitle: {
    ...t.bodyStrong,
    color: color.deep,
  },
  degradedCopy: {
    ...t.small,
    color: color.mute,
  },
  degradedRetry: {
    paddingHorizontal: space.md,
    paddingVertical: space.xs,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.haze,
  },

  card: {
    marginHorizontal: space.lg,
    backgroundColor: color.paperRaised,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.haze,
    paddingHorizontal: space.md,
    paddingVertical: space.xs,
  },

  // Domain rows
  domainBlock: {
    borderBottomWidth: 1,
    borderBottomColor: color.haze,
  },
  domainRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingVertical: space.md,
  },
  basisNote: {
    ...t.small,
    color: color.mute,
    paddingStart: space.lg,
    paddingBottom: space.sm,
  },
  domainName: {
    ...t.body,
    flex: 1,
    color: color.ink,
    fontSize: 15,
  },
  domainNameMuted: {
    color: color.faint,
  },
  standingPill: {
    paddingHorizontal: space.sm,
    paddingVertical: 3,
    borderRadius: radius.pill,
  },
  standingPillOn: {
    backgroundColor: 'rgba(46,125,91,0.10)',
  },
  standingPillOff: {
    backgroundColor: color.haze,
  },
  standingText: {
    ...t.small,
    fontSize: 12,
    fontWeight: '700',
  },
  standingTextOn: {
    color: color.success,
  },
  standingTextOff: {
    color: color.faint,
    fontWeight: '600',
  },

  // Recovery hints (owner-only)
  hintRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.sm,
    paddingVertical: space.md,
    borderBottomWidth: 1,
    borderBottomColor: color.haze,
  },
  hintText: {
    ...t.body,
    flex: 1,
    color: color.ink,
    fontSize: 14,
    lineHeight: 20,
  },

  // Credentials
  credRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingVertical: space.md,
    borderBottomWidth: 1,
    borderBottomColor: color.haze,
  },
  credIcon: {
    width: avatar.s36,
    height: avatar.s36,
    borderRadius: avatar.s36 / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  credIconVerified: {
    backgroundColor: 'rgba(46,125,91,0.10)',
  },
  credIconPositive: {
    backgroundColor: 'rgba(10,61,74,0.08)',
  },
  credText: {
    flex: 1,
    gap: 1,
  },
  credLabel: {
    ...t.bodyStrong,
    color: color.ink,
    fontSize: 15,
  },
  credDetail: {
    ...t.small,
    color: color.mute,
    fontSize: 12,
  },

  // Capability chips
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.sm,
    marginHorizontal: space.lg,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.pill,
    backgroundColor: color.paperRaised,
    borderWidth: 1,
    borderColor: color.haze,
  },
  chipText: {
    ...t.small,
    color: color.ink,
    fontWeight: '600',
    fontSize: 13,
  },

  // Footer note
  note: {
    flexDirection: 'row',
    gap: space.xs,
    marginHorizontal: space.lg,
    marginTop: space.xl,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
    borderRadius: radius.md,
    backgroundColor: color.paperRaised,
    borderWidth: 1,
    borderColor: color.haze,
  },
  noteText: {
    ...t.small,
    color: color.mute,
    flexShrink: 1,
    fontSize: 12,
    lineHeight: 17,
  },

  // States
  center: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: space.xxxl,
    paddingHorizontal: space.xl,
    gap: space.sm,
  },
  centerTitle: {
    ...t.bodyStrong,
    color: color.ink,
    marginTop: space.xs,
  },
  centerText: {
    ...t.small,
    color: color.mute,
    textAlign: 'center',
  },
  retryBtn: {
    marginTop: space.md,
    paddingHorizontal: space.xl,
    paddingVertical: space.sm,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.haze,
  },
  retryText: {
    ...t.bodyStrong,
    color: color.signal,
    fontSize: 14,
  },
});
