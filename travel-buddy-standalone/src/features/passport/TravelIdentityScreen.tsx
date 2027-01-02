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
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { returnToPreviousScreen } from '../../components/ui/RouteBackButton.tsx';
import { Fingerprint, RotateCcw, TriangleAlert } from 'lucide-react-native';
import { brand, corner, displayText, voice } from '../../theme/brand.ts';
import { choice, DANGER } from '../../components/ui/formKit.tsx';
import { PassportEmpty } from '../../components/passport/PassportEmpty.tsx';
import { PassportSecurityPattern } from '../../components/passport/PassportSecurityPattern.tsx';
import { BOOK_PAD, BookPage, BookSection, BookWaiting } from './book.tsx';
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
} from '../../services/passportProjection.ts'; import { spokenValue } from '../../lib/spokenValue.ts';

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
  { key: 'interests', label: 'Interests', poles: null, neutral: 'Not set' },
  { key: 'travel_pace', label: 'Travel pace', poles: { low: 'Relaxed', high: 'Packed' }, neutral: 'Balanced' },
  { key: 'planning', label: 'Planning', poles: { low: 'Spontaneous', high: 'Planner' }, neutral: 'Balanced' },
  { key: 'spend_style', label: 'Spend style', poles: { low: 'Budget', high: 'Luxury' }, neutral: 'Balanced' },
  { key: 'social', label: 'Social', poles: { low: 'Solo', high: 'Social' }, neutral: 'Balanced' },
  { key: 'discovery', label: 'Discovery', poles: { low: 'Famous spots', high: 'Hidden gems' }, neutral: 'Balanced' },
  { key: 'energy', label: 'Energy', poles: { low: 'Low', high: 'High' }, neutral: 'Balanced' },
  { key: 'rhythm', label: 'Rhythm', poles: { low: 'Early riser', high: 'Night owl' }, neutral: 'Balanced' },
  { key: 'group_style', label: 'Group style', poles: null, neutral: 'Not set' },
  { key: 'languages', label: 'Languages', poles: null, neutral: 'Not set' },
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
  { value: 'shown', label: 'Show' },
  { value: 'hidden', label: 'Hide' },
  { value: 'not_me', label: 'Not me' },
];

function StateControl({
  itemKey,
  state,
  onChange,
  onInk = false,
}: {
  itemKey: string;
  state: TravelDnaState;
  onChange: (next: TravelDnaState) => void;
  onInk?: boolean;
}) {
  return (
    <View style={s.control} accessibilityLabel={`Visibility control for ${itemKey}`}>
      {STATE_OPTIONS.map((opt) => {
        const active = state === opt.value;
        return (
          <Pressable
            key={opt.value}
            style={({ pressed }) => [choice.chip, s.choice, onInk && s.choiceOnInk, active && (onInk ? s.choiceOnInkOn : choice.on), pressed && choice.pressed]}
            onPress={() => onChange(opt.value)}
            accessibilityRole="button"
            accessibilityState={{ selected: active }} aria-pressed={active}
            accessibilityLabel={`${opt.label}${active ? ', selected' : ''}`}
          >
            <Text style={[choice.text, active !== onInk && choice.textOn]}>
              {opt.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** What the chosen state means, beside the control that sets it. */
function StateNote({ state, onInk }: { state: TravelDnaState; onInk?: boolean }) {
  if (state === 'shown') return null;
  return (
    <Text style={[s.stateNote, onInk && s.onInk]}>
      {state === 'hidden' ? 'Hidden from your Passport' : <>Marked &ldquo;Not me&rdquo;. It won&apos;t be inferred again</>}
    </Text>
  );
}

// ── Explainability block ─────────────────────────────────────────────────────

function Evidence({ evidence, onInk }: { evidence: string[]; onInk?: boolean }) {
  return (
    <View style={s.evidence}>
      <Text style={[s.evidenceLabel, onInk && s.onInk]}>Why we inferred this</Text>
      {evidence.length > 0 ? (
        evidence.map((e, i) => (
          <Text key={i} style={[s.evidenceItem, onInk && s.quietOnInk]}>• {e}</Text>
        ))
      ) : (
        <Text style={[s.evidenceItem, onInk && s.quietOnInk]}>
          Not enough signal yet. Add details to your profile to refine this.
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
      <View style={s.track} accessible accessibilityLabel={`${poles.low} to ${poles.high}`} accessibilityValue={spokenValue(position != null && `${Math.round(pct)}% of the way to ${poles.high}`)}>
        {/* Hollow in the middle while nothing is known: a full mark there would say "balanced" was measured. */}
        <View style={[s.mark, position == null && s.markUnknown, { left: `${pct}%` }]} />
      </View>
      <View style={s.poles}>
        <Text style={s.pole}>{poles.low}</Text>
        <Text style={[s.pole, s.poleEnd]}>{poles.high}</Text>
      </View>
    </View>
  );
}

// ── Trait (Travel DNA) ───────────────────────────────────────────────────────

function Trait({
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
    <View style={s.trait}>
      <PassportSecurityPattern color="#3C3C43" size={380} />
      <View style={dimmed && s.dimmed}>
        <Text style={s.traitName}>{trait.label}</Text>
        <Text style={s.traitWords}>{trait.description}</Text>
        <Evidence evidence={trait.evidence} onInk />
      </View>
      {editable ? (
        <>
          <StateNote state={state} onInk />
          <StateControl itemKey={trait.key} state={state} onChange={onChange} onInk />
        </>
      ) : null}
    </View>
  );
}

// ── Dimension (TABLE 20 axis) ────────────────────────────────────────────────

function Dimension({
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
    <View style={s.dim}>
      <View style={dimmed && s.dimmed}>
        <Text style={s.dimName}>{dim.label}</Text>
        <Text style={s.dimValue}>{dim.value}</Text>
        {dim.poles ? <SpectrumBar position={dim.position} poles={dim.poles} /> : null}
        <Evidence evidence={dim.evidence} />
      </View>
      {editable ? (
        <>
          <StateNote state={state} />
          <StateControl itemKey={dim.key} state={state} onChange={onChange} />
        </>
      ) : null}
    </View>
  );
}

// ── State views ──────────────────────────────────────────────────────────────

function ErrorView({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <View style={s.state}>
      <PassportEmpty icon={TriangleAlert} title="Couldn't load your travel identity" body={message} action={{ label: 'Tap to retry', onPress: onRetry, icon: RotateCcw }} />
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
            setSaveError('Couldn’t save that change. Tap again to retry.');
          }
        })
        .catch(() => {
          if (!isLatest()) return;
          const reverted = { ...statesRef.current, [scopedKey]: prev };
          statesRef.current = reverted;
          setStates(reverted);
          setSaveError('Couldn’t save that change. Tap again to retry.');
        });
    },
    [persist],
  );

  const dimensions = identity ? mergeDimensions(identity.dimensions) : [];
  const traits = identity?.traits ?? [];

  return (
    <BookPage
      name="Travel Identity" lead={isOwner ? 'How you' : 'How they'} accent="travel"
      note={isOwner ? 'Your inferred Travel DNA. Explainable and yours to control.' : 'Inferred Travel DNA. Explainable, and theirs to control.'}
      onBack={() => returnToPreviousScreen('/(tabs)/passport')}
      // In sight wherever on the page the change was made: the control has jumped back, and this is why.
      foot={saveError ? <Text style={s.wrong} accessibilityLiveRegion="polite">{saveError}</Text> : null}
    >
      {loading ? (
        <BookWaiting label="Reading your travel DNA" tall={260} />
      ) : error ? (
        <ErrorView message={error} onRetry={hook.reload} />
      ) : !identity ? (
        <View style={s.state}>
          <PassportEmpty
            icon={Fingerprint} scene="trail" title="No travel identity yet"
            body="As you travel, earn stamps and set your profile, Rumazi infers your travel style here. Always with the reason why, and always yours to show, hide or mark “Not me”."
          />
        </View>
      ) : (
        <>
          {/* Control explainer */}
          <Text style={s.explainer}>
            {editable
              ? 'These readings are inferred, never certain. Every one shows why it was inferred, and you can Show, Hide or mark it “Not me”.'
              : isOwner
                ? 'These readings are inferred, never certain. Each one shows why. Choosing which are shown isn’t available yet.'
                : 'These readings are inferred, never certain. Each one shows why. This traveler controls which are shown.'}
          </Text>

          {/* Travel DNA traits */}
          {traits.length > 0 ? (
            <View style={s.traits}>
              <Text accessibilityRole="header" style={s.group}>Travel DNA</Text>
              {traits.map((tr) => (
                <Trait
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
          <BookSection title="Travel style">
            {dimensions.map((d) => (
              <Dimension
                key={d.key}
                dim={d}
                state={states[`dim:${d.key}`] ?? d.state}
                onChange={(next) => applyState(`dim:${d.key}`, next)}
                editable={editable}
              />
            ))}
          </BookSection>
        </>
      )}
    </BookPage>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const MARK = 28;

const s = StyleSheet.create({
  state: { paddingTop: 22 },
  onInk: { color: brand.paper },
  quietOnInk: { color: '#D4D4DA' },
  dimmed: { opacity: 0.55 },
  explainer: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.secondary, paddingHorizontal: BOOK_PAD, paddingTop: 22 },
  wrong: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25, color: DANGER, paddingBottom: 4 },

  traits: { marginTop: 30, gap: 12 },
  group: { ...voice.section, color: brand.ink, paddingHorizontal: BOOK_PAD },
  trait: { marginHorizontal: 12, borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.ink, padding: 22 },
  traitName: { ...displayText(42), color: brand.accent },
  traitWords: { fontSize: 17, lineHeight: 24, fontWeight: '500', letterSpacing: -0.3, color: brand.paper, marginTop: 6 },

  dim: { paddingVertical: 18 },
  dimName: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.secondary },
  dimValue: { ...voice.section, fontSize: 32, lineHeight: 36, fontWeight: '900', color: brand.ink },
  spectrum: { marginTop: 18, marginBottom: 4 },
  track: { height: 12, borderRadius: 6, backgroundColor: '#E6E7EB', marginHorizontal: MARK / 2 },
  mark: { position: 'absolute', top: 6 - MARK / 2, width: MARK, height: MARK, marginLeft: -MARK / 2, borderRadius: MARK / 2, backgroundColor: brand.orange, borderWidth: 4, borderColor: brand.paper, shadowColor: brand.ink, shadowOpacity: 0.22, shadowRadius: 5, shadowOffset: { width: 0, height: 2 }, elevation: 3 },
  markUnknown: { backgroundColor: brand.paper, borderColor: '#A9A9B1' },
  poles: { flexDirection: 'row', justifyContent: 'space-between', gap: 14, marginTop: 13 },
  pole: { flexShrink: 1, fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.ink },
  poleEnd: { textAlign: 'right' },

  evidence: { marginTop: 14, gap: 3 },
  evidenceLabel: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  evidenceItem: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },
  stateNote: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink, marginTop: 14 },
  control: { ...choice.row, marginTop: 14 },
  choice: { minWidth: 76 },
  choiceOnInk: { backgroundColor: brand.inkLine },
  choiceOnInkOn: { backgroundColor: brand.paper },
});
