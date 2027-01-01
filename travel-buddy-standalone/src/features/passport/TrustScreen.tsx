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
 * A page of the passport (book.tsx): the standing on the ink of the cover, the
 * rest in strong rows on paper. Green (`color.success`) is only for what was
 * verified. Colour is never the only status indicator — every state carries
 * text + iconography (§27).
 */
import React, { useEffect, useRef } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { returnToPreviousScreen } from '../../components/ui/RouteBackButton.tsx';
import { trackTrustSummaryViewed } from './passportTelemetry.ts';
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
  Check,
  RotateCcw,
  Star,
  BadgeCheck,
} from 'lucide-react-native';
import { brand, corner, displayText, voice } from '../../theme/brand.ts';
import { color } from '../../theme/tokens.ts';
import { PassportEmpty } from '../../components/passport/PassportEmpty.tsx';
import { SettingsButton } from '../../components/settings/SettingsUI.tsx';
import { BOOK_PAD, BookPage, BookRow, BookSection, BookWaiting } from './book.tsx';
import {
  useTrustProjection,
  deriveTrustView,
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
} from '../../services/passportContributions.ts';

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

// ── The standing, on the cover ───────────────────────────────────────────────

function Standing({ view }: { view: TrustView }) {
  return (
    <View style={s.standing} accessibilityLabel="Trust summary">
      {view.hasScore ? (
        <View style={s.scoreRow} accessible accessibilityLabel={`Trust score ${view.score} out of 100`}>
          <Text style={s.score} maxFontSizeMultiplier={1.2}>{view.score}</Text>
          <Text style={s.outOf}>/ 100</Text>
        </View>
      ) : null}

      <Text style={s.label}>{view.label}</Text>

      {/* Confidence awareness (§10): the evidence level, not just the number. */}
      <View style={s.confidence} accessibilityLabel={`Confidence: ${view.confidenceLabel}`}>
        <Gauge size={19} color={brand.accent} strokeWidth={2.3} />
        <Text style={s.confidenceLabel}>{view.confidenceLabel}</Text>
      </View>
      <Text style={s.confidenceCopy}>{view.confidenceCopy}</Text>

      {/* Server-chosen strongest areas (§9/§10). Rendered verbatim; when the
          server sent none, nothing is rendered — no placeholder, no copy. */}
      {view.strengths.length > 0 ? (
        <View style={s.strengths} accessibilityLabel={`Strongest areas: ${view.strengths.join(', ')}`}>
          {view.strengths.map((strength) => (
            <View key={strength} style={s.strength}>
              <Star size={15} color={brand.accent} fill={brand.accent} />
              <Text style={s.strengthText}>{strength}</Text>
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
  // The strong pill is for a standing that was worked out. A word that stands in for one keeps the quiet pill.
  const rated = row.applicable && row.basis !== 'substituted' && row.basis !== 'unavailable';
  return (
    <View style={s.domain}>
      <View
        style={s.domainRow}
        accessibilityLabel={
          note ? `${row.domain}: ${row.standing}. ${note}` : `${row.domain}: ${row.standing}`
        }
      >
        <View style={s.glyph}><Glyph size={26} color={row.applicable ? brand.ink : brand.secondary} strokeWidth={2.1} /></View>
        {/* Where the word no longer fits beside the name it stands under it, and not under the icon. */}
        <View style={s.domainWords}>
          <Text style={[s.domainName, !row.applicable && s.quiet]}>{row.domain}</Text>
          <View style={[s.pill, rated && s.pillOn]}>
            <Text style={[s.pillText, rated && s.pillTextOn]}>{row.standing}</Text>
          </View>
        </View>
      </View>
      {note ? <Text style={s.basisNote}>{note}</Text> : null}
    </View>
  );
}

// ── Credential (TABLE 13) ────────────────────────────────────────────────────

function CredentialRow({ cred }: { cred: CredentialProjection }) {
  const verified = cred.tier === 'verified';
  return (
    <View accessibilityLabel={`${cred.label}${cred.detail ? `, ${cred.detail}` : ''}`}>
      <BookRow
        icon={credentialIcon(cred)} title={cred.label} sub={cred.detail}
        right={verified ? <BadgeCheck size={26} color={color.success} strokeWidth={2.2} accessible accessibilityLabel="Verified" /> : null}
      />
    </View>
  );
}

// ── Capabilities (TABLE 14) ──────────────────────────────────────────────────

function Capabilities({ view }: { view: TrustView }) {
  return (
    <View style={s.unlocks}>
      {view.capabilityChips.map((chip) => (
        <View key={chip.key} style={s.unlock} accessibilityLabel={chip.label}>
          <Check size={22} color={brand.strong} strokeWidth={3} />
          <Text style={s.unlockText}>{chip.label}</Text>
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
function RecoveryHintRow({ hint, place }: { hint: string; place: number }) {
  return (
    <View style={s.hint} accessibilityLabel={hint}>
      <Text style={s.hintPlace} aria-hidden maxFontSizeMultiplier={1.3}>{place}</Text>
      <Text style={s.hintText}>{hint}</Text>
    </View>
  );
}

// ── State views ──────────────────────────────────────────────────────────────

function ErrorView({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <View style={s.state}>
      <PassportEmpty icon={ShieldHalf} title="Couldn't load trust" body={message} action={{ label: 'Tap to retry', onPress: onRetry, icon: RotateCcw }} />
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
    <View style={s.degraded} accessibilityLabel="Trust records are unavailable right now">
      <Text style={s.degradedTitle}>Trust records are unavailable right now</Text>
      <Text style={s.degradedCopy}>
        Nothing below is a measurement of this traveler. Try again in a moment.
      </Text>
      <SettingsButton small tone="ink" icon={RotateCcw} label="Retry" onPress={onRetry} />
    </View>
  );
}

/** Shown when the projection loaded but the server did not include trust for
 *  this viewer (e.g. trust not permitted in this context). */
function UnavailableView() {
  return (
    <View style={s.state}>
      <PassportEmpty icon={ShieldHalf} title="Trust summary isn't available" body="This traveler's trust details aren't shown in this view." />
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

  const failed = error || contribHook.restricted;
  const shown = !loading && !failed && view?.hasTrust ? view : null;

  return (
    <BookPage
      name="Trust & Credentials" lead="Trust is" accent="earned"
      onBack={() => returnToPreviousScreen('/(tabs)/passport')}
      cover={shown && !shown.degraded ? <Standing view={shown} /> : null}
    >
      {loading ? (
        <BookWaiting label="Loading your trust summary" tall={0} rows={5} />
      ) : failed ? (
        <ErrorView message={error ?? 'Access changed. Check this Passport again.'} onRetry={hook.reload} />
      ) : !shown ? (
        <UnavailableView />
      ) : (
        <>
          {/* Above everything it speaks about: then the standing stands below it, and not on the cover. */}
          {shown.degraded ? (
            <>
              <DegradedBanner onRetry={hook.reload} />
              <View style={s.fallback}><Standing view={shown} /></View>
            </>
          ) : null}

          {/* Domain-specific trust (§9, TABLE 12) */}
          <BookSection title="Trust by area">
            {shown.domains.map((row) => (
              <DomainRow key={row.key} row={row} />
            ))}
          </BookSection>

          {/* Ways to strengthen (§10) — owner-only recovery advice the server
              projected for THIS viewer. Rendered only when the server sent
              hints; nothing is inferred or defaulted when it did not. */}
          {shown.recoveryHints.length > 0 ? (
            <BookSection title="Ways to strengthen your standing">
              <View style={s.hints}>
                {shown.recoveryHints.map((hint, i) => (
                  <RecoveryHintRow key={hint} hint={hint} place={i + 1} />
                ))}
              </View>
            </BookSection>
          ) : null}

          {/* Positive credentials (TABLE 13) */}
          {shown.credentials.length > 0 ? (
            <BookSection title="Credentials">
              {shown.credentials.map((cred) => (
                <CredentialRow key={cred.key} cred={cred} />
              ))}
            </BookSection>
          ) : null}

          {/* Contribution reputation (§20, TABLE 21) — positive, organic only.
              Paid contributions and private moderation data are never part of
              the ContributionProjection shape, so they can't surface here. The
              card is self-contained (its own heading), so no section title. */}
          {hasContributionSignal(contributions) ? (
            <ContributionCard data={contributions} />
          ) : null}

          {contribHook.serviceReviews && (
            <BookSection title="Verified Buddy service">
              {([{role:'As Buddy',count:contribHook.serviceReviews.asBuddy,average:contribHook.serviceReviews.averageAsBuddy},
                {role:'As traveler',count:contribHook.serviceReviews.asTraveler,average:contribHook.serviceReviews.averageAsTraveler}]).map(row=>(
                  <Text key={row.role} style={s.service}>{row.role} · {row.count ? row.count+' released '+(row.count===1?'review':'reviews')+(row.average===null?'':' · '+row.average+'/5') : 'Insufficient review history'}</Text>
                ))}
            </BookSection>
          )}

          {/* Positive capabilities (TABLE 14) */}
          {shown.capabilityChips.length > 0 ? (
            <BookSection title="What this unlocks">
              <Capabilities view={shown} />
            </BookSection>
          ) : null}

          {/* §11: server owns authorization — the client never infers it. */}
          <Text style={s.note}>
            Rumazi decides what each capability unlocks. These reflect your
            current standing. They aren&apos;t a score you can act on yourself.
          </Text>
        </>
      )}
    </BookPage>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  state: { paddingTop: 22 },
  quiet: { color: brand.secondary },

  // The standing
  standing: { paddingHorizontal: 24, paddingTop: 8 },
  scoreRow: { flexDirection: 'row', alignItems: 'baseline', gap: 10 },
  score: { ...displayText(132), color: brand.paper, marginLeft: -6, fontVariant: ['tabular-nums'] },
  outOf: { ...voice.section, color: brand.onInk, fontVariant: ['tabular-nums'] },
  label: { ...voice.section, fontSize: 30, lineHeight: 34, fontWeight: '900', color: brand.paper },
  confidence: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 14 },
  confidenceLabel: { ...voice.card, color: brand.paper, flexShrink: 1 },
  confidenceCopy: { fontSize: 16, lineHeight: 23, fontWeight: '500', letterSpacing: -0.25, color: '#E4E4E8', marginTop: 4, maxWidth: 480 },
  strengths: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 18 },
  strength: { flexDirection: 'row', alignItems: 'center', gap: 7, borderRadius: 19, paddingHorizontal: 14, paddingVertical: 8, backgroundColor: brand.inkLine },
  strengthText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.paper, flexShrink: 1 },
  fallback: { marginHorizontal: 12, marginTop: 12, borderRadius: corner.card, backgroundColor: brand.ink, paddingTop: 10, paddingBottom: 22 },

  degraded: { marginHorizontal: 12, marginTop: 18, borderRadius: corner.card, padding: 20, gap: 8, alignItems: 'flex-start', backgroundColor: brand.tint },
  degradedTitle: { ...voice.card, color: brand.ink },
  degradedCopy: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.ink, marginBottom: 6 },

  // By area
  domain: { paddingVertical: 11 },
  domainRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 14 },
  domainWords: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14, rowGap: 6 },
  glyph: { width: 28, height: 34, alignItems: 'center', justifyContent: 'center' },
  domainName: { ...voice.card, fontSize: 19, flexGrow: 1, flexShrink: 1, flexBasis: 110, color: brand.ink },
  pill: { borderRadius: 17, paddingHorizontal: 14, paddingVertical: 7, backgroundColor: brand.soft, maxWidth: '100%' },
  pillOn: { backgroundColor: brand.ink },
  pillText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.secondary },
  pillTextOn: { color: brand.paper },
  basisNote: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary, marginTop: 5, marginLeft: 42 },

  hints: { gap: 16 },
  hint: { flexDirection: 'row', alignItems: 'flex-start', gap: 14 },
  hintPlace: { ...voice.code, width: 34, color: brand.strong },
  hintText: { flex: 1, fontSize: 17, lineHeight: 24, fontWeight: '600', letterSpacing: -0.3, color: brand.ink, paddingTop: 7 },

  service: { fontSize: 17, lineHeight: 24, fontWeight: '600', letterSpacing: -0.3, color: brand.ink, marginBottom: 6 },
  unlocks: { gap: 14 },
  unlock: { flexDirection: 'row', alignItems: 'center', gap: 13 },
  unlockText: { ...voice.card, flex: 1, color: brand.ink },
  note: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary, paddingHorizontal: BOOK_PAD, marginTop: 34 },
});
