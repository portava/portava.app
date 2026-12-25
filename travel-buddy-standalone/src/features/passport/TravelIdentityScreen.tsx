/**
 * TravelIdentityScreen — the Travel Identity / Travel DNA Passport surface
 * (spec §19 + TABLE 20).
 *
 * Reads the server's inferred travel identity (`getTravelIdentity()` →
 * `GET /api/passport/:userId/projection`, `.travelIdentity` slice) and presents
 * two kinds of reading, both EXPLAINABLE and USER-CONTROLLED (§19):
 *
 *   1. Travel DNA traits — named badges (Night Explorer, Hidden Gem Hunter,
 *      Food Driven, Globe Trotter…), each with the evidence it was inferred from.
 *   2. Travel-style dimensions (TABLE 20) — a spectrum/value reading per axis:
 *      interests, travel pace, planning, spend, social, discovery, energy,
 *      rhythm, group style, languages. The server supplies the readings + the
 *      evidence; this screen never re-derives a "travel style" (§30).
 *
 * USER CONTROL (§19): every trait and dimension carries Show / Hide / Not-Me
 * controls. Toggling one applies an OPTIMISTIC LOCAL update (seeded from each
 * item's server `state`) AND persists it server-side via
 * `PUT /api/passport/me/travel-dna` (owner-scoped). The write is isolated in one
 * seam (`applyState`): it reconciles to the server's stored state on success and
 * REVERTS the optimistic change on failure, so the control never lies about what
 * was saved.
 *
 * The full TABLE 20 axis set is always shown: axes the server has enough signal
 * to infer show their reading + evidence; axes it does not yet (e.g. energy)
 * show an honest "not enough signal yet" default rather than a fabricated value.
 */
import React, { useEffect, useState, useCallback } from 'react';
import {
  View,
  Text,
  ScrollView,
  Pressable,
  ActivityIndicator,
  StyleSheet,
} from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Sparkles,
  Info,
  Fingerprint,
} from 'lucide-react-native';
import { ArrowLeft } from '../../components/icons/directional.tsx';
import { color, space, radius, type as t, avatar, icon, dot } from '../../theme/tokens.ts';
import { useFeatureFlags } from '../../context/FeatureFlagsContext.tsx';
import {
  useTravelIdentity,
  type UseTravelIdentityResult,
} from './useTravelIdentity.ts';
import {
  putTravelDna,
  type TravelIdentityProjection,
  type TravelDimension,
  type TravelTrait,
  type TravelDnaState,
  type TravelDnaKind,
  type TravelDnaPrefInput,
  type TravelDnaPref,
  type ApiResult,
} from '../../services/passportProjection.ts'; import { tr as trText } from '../../i18n/index.ts';

// ── Canonical TABLE 20 axes ──────────────────────────────────────────────────
// The full spec axis set, in canonical order. Server readings are overlaid by
// key; any axis the server does not (yet) infer renders an honest neutral
// default so the whole TABLE 20 is always represented.

interface AxisSpec {
  key: string;
  label: string;
  poles: { low: string; high: string } | null;
  /** Neutral reading shown when the server has no inference for this axis. */
  neutral: string;
}

const CANONICAL_AXES: AxisSpec[] = [
  { key: 'interests', label: trText('passport.interests'), poles: null, neutral: trText('common.notSet') },
  { key: 'travel_pace', label: trText('passport.travelPace2'), poles: { low: trText('passport.poleRelaxed'), high: trText('passport.polePacked') }, neutral: trText('passport.poleBalanced') },
  { key: 'planning', label: trText('passport.planning'), poles: { low: trText('passport.poleSpontaneous'), high: trText('passport.polePlanner') }, neutral: trText('passport.poleBalanced') },
  { key: 'spend_style', label: trText('passport.spendStyle'), poles: { low: trText('passport.poleBudget'), high: trText('passport.poleLuxury') }, neutral: trText('passport.poleBalanced') },
  { key: 'social', label: trText('passport.social'), poles: { low: trText('passport.poleSolo'), high: trText('passport.poleSocial') }, neutral: trText('passport.poleBalanced') },
  { key: 'discovery', label: trText('passport.discovery'), poles: { low: trText('passport.famousSpots'), high: trText('passport.hiddenGems') }, neutral: trText('passport.poleBalanced') },
  { key: 'energy', label: trText('passport.energy'), poles: { low: trText('passport.poleLow'), high: trText('passport.poleHigh') }, neutral: trText('passport.poleBalanced') },
  { key: 'rhythm', label: trText('passport.rhythm'), poles: { low: trText('passport.earlyRiser'), high: trText('passport.nightOwl') }, neutral: trText('passport.poleBalanced') },
  { key: 'group_style', label: trText('passport.groupStyle'), poles: null, neutral: trText('common.notSet') },
  { key: 'languages', label: trText('passport.languages'), poles: null, neutral: trText('common.notSet') },
];

/** Merge server dimensions onto the canonical axis set (canonical order). */
function mergeDimensions(serverDims: TravelDimension[]): TravelDimension[] {
  const byKey = new Map(serverDims.map((d) => [d.key, d]));
  return CANONICAL_AXES.map((axis) => {
    const found = byKey.get(axis.key);
    if (found) return found;
    // Synthesize an honest neutral default — no evidence, marked not-inferred.
    return {
      key: axis.key,
      label: axis.label,
      poles: axis.poles,
      position: null,
      value: axis.neutral,
      evidence: [],
      state: 'shown' as TravelDnaState,
      inferred: true,
    };
  });
}

// ── Show / Hide / Not-Me control ─────────────────────────────────────────────

const STATE_OPTIONS: Array<{ value: TravelDnaState; label: string }> = [
  { value: 'shown', label: trText('passport.show2') },
  { value: 'hidden', label: trText('passport.hide2') },
  { value: 'not_me', label: trText('passport.notMe') },
];

function StateControl({
  label,
  state,
  onChange,
}: {
  label: string;
  state: TravelDnaState;
  onChange: (next: TravelDnaState) => void;
}) {
  return (
    <View style={s.control} accessibilityLabel={trText('passport.visibilityControlFor', { label })}>
      {STATE_OPTIONS.map((opt) => {
        const active = state === opt.value;
        return (
          <Pressable
            key={opt.value}
            style={[s.controlBtn, active && s.controlBtnActive]}
            onPress={() => onChange(opt.value)}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            accessibilityLabel={active ? trText('passport.selectedOption', { label: opt.label }) : opt.label}
          >
            <Text style={[s.controlBtnText, active && s.controlBtnTextActive]}>
              {opt.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** A short banner describing the current visibility state (paired with control). */
function StateNote({ state }: { state: TravelDnaState }) {
  if (state === 'hidden') {
    return <Text style={s.stateNoteHidden}>{trText('passport.hiddenFromYourPassport')}</Text>;
  }
  if (state === 'not_me') {
    return <Text style={s.stateNoteNotMe}>{trText('passport.markedNotMeWontInferredAgain')}</Text>;
  }
  return null;
}

// ── Explainability block ─────────────────────────────────────────────────────

function Evidence({ evidence }: { evidence: string[] }) {
  return (
    <View style={s.evidence}>
      <View style={s.evidenceHead}>
        <Info size={icon.s14} color={color.faint} />
        <Text style={s.evidenceLabel}>{trText('passport.whyWeInferredThis')}</Text>
      </View>
      {evidence.length > 0 ? (
        evidence.map((e, i) => (
          <Text key={i} style={s.evidenceItem}>• {e}</Text>
        ))
      ) : (
        <Text style={s.evidenceItem}>
          {trText('passport.notEnoughSignalYetAddDetailsProfile')}
        </Text>
      )}
    </View>
  );
}

// ── Spectrum bar ─────────────────────────────────────────────────────────────

function SpectrumBar({ position, poles }: { position: number | null; poles: { low: string; high: string } }) {
  const pct = position == null ? 50 : Math.max(0, Math.min(1, position)) * 100;
  return (
    <View style={s.spectrum}>
      <View style={s.spectrumLabels}>
        <Text style={s.spectrumPole}>{poles.low}</Text>
        <Text style={s.spectrumPole}>{poles.high}</Text>
      </View>
      <View style={s.spectrumTrack} accessibilityLabel={trText('passport.to', { low: poles.low, high: poles.high })}>
        <View style={[s.spectrumDot, { start: `${pct}%` }]} />
      </View>
    </View>
  );
}

// ── Trait card (Travel DNA badge) ────────────────────────────────────────────

function TraitCard({
  trait,
  state,
  onChange,
  editable,
}: {
  trait: TravelTrait;
  state: TravelDnaState;
  onChange: (next: TravelDnaState) => void;
  /** Owner-only: the Show/Hide/Not-Me control + private-state note (§19/§30). */
  editable: boolean;
}) {
  const dimmed = editable && state !== 'shown';
  return (
    <View style={[s.card, dimmed && s.cardDimmed]}>
      <View style={s.traitHead}>
        <View style={s.traitBadge}>
          <Sparkles size={icon.s16} color={color.warn} />
        </View>
        <View style={s.traitTitleWrap}>
          <Text style={s.traitLabel}>{trait.label}</Text>
          <Text style={s.traitDesc}>{trait.description}</Text>
        </View>
      </View>
      <Evidence evidence={trait.evidence} />
      {editable ? (
        <>
          <StateNote state={state} />
          <StateControl label={trait.label} state={state} onChange={onChange} />
        </>
      ) : null}
    </View>
  );
}

// ── Dimension card (TABLE 20 axis) ───────────────────────────────────────────

function DimensionCard({
  dim,
  state,
  onChange,
  editable,
}: {
  dim: TravelDimension;
  state: TravelDnaState;
  onChange: (next: TravelDnaState) => void;
  /** Owner-only: the Show/Hide/Not-Me control + private-state note (§19/§30). */
  editable: boolean;
}) {
  const dimmed = editable && state !== 'shown';
  return (
    <View style={[s.card, dimmed && s.cardDimmed]}>
      <View style={s.dimHead}>
        <Text style={s.dimLabel}>{dim.label}</Text>
        <Text style={s.dimValue} numberOfLines={2}>{dim.value}</Text>
      </View>
      {dim.poles ? <SpectrumBar position={dim.position} poles={dim.poles} /> : null}
      <Evidence evidence={dim.evidence} />
      {editable ? (
        <>
          <StateNote state={state} />
          <StateControl label={dim.label} state={state} onChange={onChange} />
        </>
      ) : null}
    </View>
  );
}

// ── State views ──────────────────────────────────────────────────────────────

function LoadingView() {
  return (
    <View style={s.center}>
      <ActivityIndicator color={color.signal} />
      <Text style={s.centerText}>{trText('passport.readingYourTravelDna')}</Text>
    </View>
  );
}

function ErrorView({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <View style={s.center}>
      <Fingerprint size={icon.s26} color={color.faint} />
      <Text style={s.centerTitle}>{trText('passport.couldntLoadTravelIdentity')}</Text>
      <Text style={s.centerText}>{message}</Text>
      <Pressable style={s.retryBtn} onPress={onRetry} accessibilityRole="button">
        <Text style={s.retryText}>{trText('passport.tapToRetry')}</Text>
      </Pressable>
    </View>
  );
}

// ── Screen ─────────────────────────────────────────────────────────────────────

export interface TravelIdentityScreenProps {
  /**
   * The traveler whose Travel Identity to show (a UUID or @handle). Omitted →
   * the signed-in owner's own, editable view. When present the surface is a
   * VIEWER projection: the Show/Hide/Not-Me controls are hidden (a viewer may
   * not rewrite another traveler's DNA prefs — §19/§30).
   */
  targetUserId?: string | null;
  /** Test seam: inject a prebuilt projection to bypass the data hook. */
  identityOverride?: TravelIdentityProjection;
  /** Test seam: inject the Travel-DNA writer (defaults to putTravelDna). */
  persistTravelDna?: (input: TravelDnaPrefInput) => Promise<ApiResult<TravelDnaPref>>;
}

/** Split a scoped key ("dim:rhythm" / "trait:night_explorer") into kind + key. */
function splitScopedKey(scopedKey: string): { kind: TravelDnaKind; key: string } {
  const idx = scopedKey.indexOf(':');
  const prefix = idx >= 0 ? scopedKey.slice(0, idx) : '';
  const key = idx >= 0 ? scopedKey.slice(idx + 1) : scopedKey;
  return { kind: prefix === 'trait' ? 'trait' : 'dimension', key };
}

export default function TravelIdentityScreen({
  targetUserId,
  identityOverride,
  persistTravelDna,
}: TravelIdentityScreenProps = {}) {
  const insets = useSafeAreaInsets();
  const hook: UseTravelIdentityResult = useTravelIdentity(targetUserId);
  const persist = persistTravelDna ?? putTravelDna;
  // Owner's own view (no target) is editable; a viewer projection is read-only.
  const isOwner = !(typeof targetUserId === 'string' && targetUserId.trim().length > 0);
  // The server stores a Show/Hide/Not-Me choice only while
  // passport_travel_dna_enabled is on (off in production, 2026-10-22): the
  // controls were drawn anyway and every tap reverted with "Couldn't save that
  // change". Without the flag the owner sees the readings, read-only.
  const dnaWritesOn = useFeatureFlags().isEnabled('passport_travel_dna_enabled');
  const editable = isOwner && dnaWritesOn;

  const identity = identityOverride ?? hook.identity;
  const loading = identityOverride ? false : hook.loading;
  const error = identityOverride ? null : hook.error;

  // Optimistic local Show/Hide/Not-Me state, seeded from the server projection.
  const [states, setStates] = useState<Record<string, TravelDnaState>>({});
  // Mirrors `states` so the async writer reads the pre-press value without a
  // stale closure (used to REVERT on a failed persist).
  const statesRef = React.useRef<Record<string, TravelDnaState>>({});
  // Per-key monotonic write token. Rapid presses on the SAME dimension (e.g.
  // Hide then Not-Me) fire concurrent PUTs whose responses can land out of
  // order; only the LATEST write for a key may apply its outcome (success
  // reconcile OR failure revert). A stale in-flight write whose response
  // resolves after a newer one is ignored, so the control can never be left
  // showing an older server value than the user's most recent press (§19).
  const writeSeqRef = React.useRef<Record<string, number>>({});
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (!identity) return;
    const seed: Record<string, TravelDnaState> = {};
    for (const d of mergeDimensions(identity.dimensions)) seed[`dim:${d.key}`] = d.state;
    for (const tr of identity.traits) seed[`trait:${tr.key}`] = tr.state;
    statesRef.current = seed;
    setStates(seed);
  }, [identity]);

  const applyState = useCallback(
    (scopedKey: string, next: TravelDnaState) => {
      const prev = statesRef.current[scopedKey] ?? 'shown';
      if (prev === next) return;

      // 1. Optimistic local update.
      const optimistic = { ...statesRef.current, [scopedKey]: next };
      statesRef.current = optimistic;
      setStates(optimistic);
      setSaveError(null);

      // 2. Claim the latest write token for this key. Only a response that is
      //    still the newest write may touch state below.
      const myGen = (writeSeqRef.current[scopedKey] ?? 0) + 1;
      writeSeqRef.current[scopedKey] = myGen;
      const isLatest = () => writeSeqRef.current[scopedKey] === myGen;

      // 3. Persist server-side (§19). Reconcile on success; revert on failure —
      //    but ONLY while this is still the latest write for the key, so an
      //    older PUT whose response arrives last can't clobber a newer press
      //    (and its revert can't restore a now-stale `prev`).
      const { kind, key } = splitScopedKey(scopedKey);
      void persist({ key, kind, state: next })
        .then((res) => {
          if (!isLatest()) return;
          if (res.ok) {
            const reconciled = { ...statesRef.current, [scopedKey]: res.data.state };
            statesRef.current = reconciled;
            setStates(reconciled);
          } else {
            const reverted = { ...statesRef.current, [scopedKey]: prev };
            statesRef.current = reverted;
            setStates(reverted);
            setSaveError(trText('passport.couldntSaveChangeTapAgainRetry'));
          }
        })
        .catch(() => {
          if (!isLatest()) return;
          const reverted = { ...statesRef.current, [scopedKey]: prev };
          statesRef.current = reverted;
          setStates(reverted);
          setSaveError(trText('passport.couldntSaveChangeTapAgainRetry'));
        });
    },
    [persist],
  );

  const dimensions = identity ? mergeDimensions(identity.dimensions) : [];
  const traits = identity?.traits ?? [];

  return (
    <View style={[s.root, { paddingTop: insets.top }]}>
      {/* Header */}
      <View style={s.header}>
        <Pressable style={s.backBtn} onPress={() => router.back()} hitSlop={8} accessibilityRole="button" accessibilityLabel={trText('common.goBack')}>
          <ArrowLeft size={icon.s20} color={color.ink} />
        </Pressable>
        <View style={s.titleRow}>
          <Fingerprint size={icon.s16} color={color.deep} />
          <Text style={s.title} numberOfLines={1}>{trText('passport.travelIdentity')}</Text>
        </View>
        <View style={s.backBtn} />
      </View>

      <ScrollView
        style={s.scroll}
        contentContainerStyle={[s.scrollContent, { paddingBottom: insets.bottom + space.xxl }]}
        showsVerticalScrollIndicator={false}
      >
        <Text style={s.subtitle}>{trText('passport.yourInferredTravelDnaExplainableYours')}</Text>

        {loading ? (
          <LoadingView />
        ) : error ? (
          <ErrorView message={error} onRetry={hook.reload} />
        ) : !identity ? (
          <View style={s.center}>
            <Fingerprint size={icon.s26} color={color.faint} />
            <Text style={s.centerTitle}>{trText('passport.noTravelIdentityYet')}</Text>
            <Text style={s.centerText}>
              {trText('passport.asTravelEarnStampsSetProfilePortava')

}
            </Text>
          </View>
        ) : (
          <>
            {/* Control explainer */}
            <View style={s.explainer}>
              <Sparkles size={icon.s14} color={color.warn} />
              <Text style={s.explainerText}>
                {editable
                  ? trText('passport.theseReadingsInferredNeverCertainEvery')
                  : isOwner
                    ? trText('passport.theseReadingsInferredNeverCertainEach')
                    : trText('passport.theseReadingsInferredNeverCertainEach2')}
              </Text>
            </View>

            {saveError ? (
              <Text style={s.saveError} accessibilityLiveRegion="polite">
                {saveError}
              </Text>
            ) : null}

            {/* Travel DNA traits */}
            {traits.length > 0 ? (
              <View style={s.group}>
                <Text style={s.groupTitle}>{trText('passport.travelDna')}</Text>
                {traits.map((tr) => (
                  <TraitCard
                    key={tr.key}
                    trait={tr}
                    state={states[`trait:${tr.key}`] ?? tr.state}
                    onChange={(next) => applyState(`trait:${tr.key}`, next)}
                    editable={editable}
                  />
                ))}
              </View>
            ) : null}

            {/* Travel-style dimensions (TABLE 20) */}
            <View style={s.group}>
              <Text style={s.groupTitle}>{trText('passport.travelStyle2')}</Text>
              {dimensions.map((d) => (
                <DimensionCard
                  key={d.key}
                  dim={d}
                  state={states[`dim:${d.key}`] ?? d.state}
                  onChange={(next) => applyState(`dim:${d.key}`, next)}
                  editable={editable}
                />
              ))}
            </View>
          </>
        )}
      </ScrollView>
    </View>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.paper },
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
  title: { ...t.title, fontSize: 17, color: color.ink, flexShrink: 1 },
  subtitle: {
    ...t.small,
    color: color.mute,
    textAlign: 'center',
    paddingVertical: space.xs,
    paddingHorizontal: space.lg,
  },
  scroll: { flex: 1 },
  scrollContent: { paddingTop: space.sm },

  explainer: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.xs,
    marginHorizontal: space.lg,
    marginTop: space.sm,
    padding: space.md,
    borderRadius: radius.md,
    backgroundColor: 'rgba(200,133,26,0.08)',
  },
  explainerText: { ...t.small, color: color.mute, fontSize: 12, flexShrink: 1 },
  saveError: {
    ...t.small,
    color: color.signal,
    textAlign: 'center',
    marginHorizontal: space.lg,
    marginTop: space.sm,
    fontSize: 12,
  },

  group: { marginTop: space.lg, paddingHorizontal: space.lg, gap: space.md },
  groupTitle: {
    ...t.heading,
    color: color.ink,
    fontSize: 16,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },

  card: {
    backgroundColor: color.paperRaised,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.haze,
    padding: space.md,
    gap: space.sm,
  },
  cardDimmed: { opacity: 0.6 },

  // Trait
  traitHead: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  traitBadge: {
    width: avatar.s36,
    height: avatar.s36,
    borderRadius: avatar.s36 / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(200,133,26,0.12)',
  },
  traitTitleWrap: { flex: 1, gap: 2 },
  traitLabel: { ...t.heading, color: color.ink, fontSize: 16 },
  traitDesc: { ...t.small, color: color.mute },

  // Dimension
  dimHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
  },
  dimLabel: { ...t.bodyStrong, color: color.ink, fontSize: 15 },
  dimValue: { ...t.body, color: color.deep, fontSize: 14, flexShrink: 1, textAlign: 'right' },

  // Spectrum
  spectrum: { gap: space.xs },
  spectrumLabels: { flexDirection: 'row', justifyContent: 'space-between' },
  spectrumPole: { ...t.small, color: color.faint, fontSize: 11 },
  spectrumTrack: {
    height: 6,
    borderRadius: radius.pill,
    backgroundColor: color.haze,
    justifyContent: 'center',
  },
  spectrumDot: {
    position: 'absolute',
    width: dot.s12,
    height: dot.s12,
    borderRadius: dot.s12 / 2,
    marginStart: -(dot.s12 / 2),
    backgroundColor: color.deep,
  },

  // Evidence
  evidence: {
    gap: 2,
    paddingTop: space.xs,
    borderTopWidth: 1,
    borderTopColor: color.haze,
  },
  evidenceHead: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  evidenceLabel: {
    ...t.small,
    color: color.faint,
    fontSize: 11,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
    fontFamily: 'Courier',
  },
  evidenceItem: { ...t.small, color: color.mute, fontSize: 12 },

  // State note
  stateNoteHidden: { ...t.small, color: color.mute, fontSize: 12, fontStyle: 'italic' },
  stateNoteNotMe: { ...t.small, color: color.signalDim, fontSize: 12, fontStyle: 'italic' },

  // Control
  control: {
    flexDirection: 'row',
    borderWidth: 1,
    borderColor: color.haze,
    borderRadius: radius.pill,
    overflow: 'hidden',
    alignSelf: 'flex-start',
  },
  controlBtn: {
    paddingHorizontal: space.md,
    paddingVertical: space.xs,
    backgroundColor: color.paper,
  },
  controlBtnActive: { backgroundColor: color.deep },
  controlBtnText: { ...t.small, color: color.mute, fontSize: 12, fontWeight: '700' },
  controlBtnTextActive: { color: color.paper },

  // States
  center: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: space.xxxl,
    paddingHorizontal: space.xl,
    gap: space.sm,
  },
  centerTitle: { ...t.bodyStrong, color: color.ink, marginTop: space.xs },
  centerText: { ...t.small, color: color.mute, textAlign: 'center' },
  retryBtn: {
    marginTop: space.md,
    paddingHorizontal: space.xl,
    paddingVertical: space.sm,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.haze,
  },
  retryText: { ...t.bodyStrong, color: color.signal, fontSize: 14 },
});
