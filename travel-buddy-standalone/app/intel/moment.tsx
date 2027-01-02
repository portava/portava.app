/**
 * Structured Moment (Intelligence Gathering / IG-03) — the curate-and-publish
 * flow for a captured observation, plus corroboration and correction.
 *
 * Two entry paths:
 *   • author   — an `observationId` from a just-sent Quick Signal. The author
 *                proposes it as a claim (candidate). Making it live (active) is
 *                a reviewer's step, or the automatic promotion pass; only a
 *                caller the server says may approve sees the approve button.
 *   • confirm  — a `claimId` for an existing live claim, to agree / disagree /
 *                unsure, or to suggest a correction that supersedes it.
 *
 * Every write is gated on `intel_capture_quick_signal` and suppressed during an
 * active Safe Return. Corrections carry an Idempotency-Key (minted in the
 * service); confirmations are naturally idempotent per (claim, actor).
 */
import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { Sparkles, Check, CircleCheck } from 'lucide-react-native';
import { avatar, space, radius } from '../../src/theme/tokens';
import { brand, voice } from '../../src/theme/brand';
import { IntelModalScaffold } from '../../src/components/intel/IntelModalScaffold';
import { IntelTrouble, SuppressedNotice } from '../../src/components/intel/IntelBits';
import { ClaimConfirmBar } from '../../src/components/intel/ClaimConfirmBar';
import { OptionPills } from '../../src/components/intel/OptionPills';
import { SettingsButton, SettingsNote } from '../../src/components/settings/SettingsUI';
import { useIntelPrompts } from '../../src/hooks/useIntelPrompts';
import { proposeClaim, approveClaim, confirmClaim, correctClaim } from '../../src/services/intelCapture';
import {
  correctionOptionsFor,
  optionToClaimValue,
  VENUE_QUESTION_SETS,
  type ConfirmStance,
} from '../../src/lib/intel/contracts';
import { intelWriteErrorCopy } from '../../src/lib/intel/captureErrors';

export default function MomentScreen() {
  const params = useLocalSearchParams<{
    observationId?: string;
    claimId?: string;
    subjectId?: string;
    subjectName?: string;
    claimType?: string;
  }>();
  const observationId = typeof params.observationId === 'string' ? params.observationId : undefined;
  const subjectId = typeof params.subjectId === 'string' ? params.subjectId : undefined;
  const subjectName = typeof params.subjectName === 'string' ? params.subjectName : undefined;
  const claimType = typeof params.claimType === 'string' ? params.claimType : undefined;

  const { captureEnabled, safeReturnActive } = useIntelPrompts();

  // Author lifecycle
  const [claimId, setClaimId] = useState<string | null>(typeof params.claimId === 'string' ? params.claimId : null);
  const [approved, setApproved] = useState(false);
  // APPROVAL IS THE ADMIN TRUST GATE (routes/intel.ts handleApproveClaim →
  // requireAdmin). A traveller who presses it gets 403 `forbidden`, which this
  // screen used to answer "Could not approve — try again": a retry that can never
  // succeed, on a step the screen said was theirs to take. The claim IS proposed;
  // what it waits for is a reviewer, and the screen now says so.
  const [inReview, setInReview] = useState(false);
  // PRODUCT CALL (2026-11-04): approval stays with reviewers and the automatic
  // promotion pass (lib/intelPromotionScheduler), never the author — a claim
  // that publishes itself is the gaming path the gate exists to close. So a
  // traveller's flow is ONE step: propose, then "waiting for a reviewer". The
  // propose answer says whether this caller may approve (canApprove), and only
  // then is step 2 a button.
  const [canApprove, setCanApprove] = useState(false);
  const [busy, setBusy] = useState<null | 'propose' | 'approve'>(null);
  const [authorError, setAuthorError] = useState<string | null>(null);

  const propose = useCallback(async () => {
    if (!observationId) return;
    setAuthorError(null);
    setBusy('propose');
    const res = await proposeClaim(observationId);
    setBusy(null);
    if (res.ok && res.claim?.id) {
      setClaimId(res.claim.id);
      setCanApprove(res.canApprove === true);
      if (res.canApprove !== true) setInReview(true);
    } else setAuthorError(intelWriteErrorCopy(res, 'send').message);
  }, [observationId]);

  const approve = useCallback(async () => {
    if (!observationId || !claimId) return;
    setAuthorError(null);
    setBusy('approve');
    const res = await approveClaim(observationId, claimId);
    setBusy(null);
    if (res.ok) setApproved(true);
    else if (res.code === 'forbidden') setInReview(true);
    else setAuthorError(intelWriteErrorCopy(res, 'submit').message);
  }, [observationId, claimId]);

  const canActOnClaim = !!claimId && (approved || !observationId); // active claim available

  let body: React.ReactNode;
  if (!captureEnabled) {
    body = <SuppressedNotice reason="disabled" />;
  } else if (safeReturnActive) {
    body = <SuppressedNotice reason="safe_return" />;
  } else {
    body = (
      <>
        {observationId ? (
          <View style={styles.section}>
            <Text accessibilityRole="header" style={styles.sectionTitle}>Show it to other travelers</Text>
            <Text style={styles.sectionBody}>
              Send in what you reported{subjectName ? ` at ${subjectName}` : ''}.
              Rumazi checks it before other travelers can see it.
            </Text>

            <StepRow
              index={1}
              title="Send it to be checked"
              state={claimId ? 'done' : busy === 'propose' ? 'busy' : 'todo'}
            />
            {!claimId ? (
              <SettingsButton
                label="Send to Rumazi"
                tone="main"
                icon={Sparkles} busy={busy === 'propose'} disabled={busy !== null}
                onPress={propose}
              />
            ) : null}

            <StepRow
              index={2}
              title={inReview ? 'Waiting to be checked' : canApprove ? 'Check it and publish it' : 'Rumazi checks it'}
              state={approved ? 'done' : inReview ? 'blocked' : busy === 'approve' ? 'busy' : claimId ? 'todo' : 'blocked'}
            />
            {inReview ? (
              <SettingsNote tone="on" testID="intel-moment-in-review">
                Sent. Other travelers only see it if Rumazi approves it. You don’t need to do anything else. Your report already counts toward what Rumazi says about this place right now.
              </SettingsNote>
            ) : null}
            {claimId && canApprove && !approved && !inReview ? (
              <SettingsButton label="Approve and publish" tone="main" icon={Check} busy={busy === 'approve'} disabled={busy !== null} onPress={approve} />
            ) : null}

            {approved ? (
              <SettingsNote tone="on" icon={CircleCheck}>Published. Other travelers can now see it, and say if it is still true or correct it.</SettingsNote>
            ) : null}

            {authorError ? (
              <IntelTrouble>{authorError}</IntelTrouble>
            ) : null}
          </View>
        ) : null}

        {canActOnClaim && claimId ? (
          <>
            <ConfirmSection claimId={claimId} />
            <CorrectionSection claimId={claimId} subjectId={subjectId} claimType={claimType} />
          </>
        ) : null}
      </>
    );
  }

  return (
    <IntelModalScaffold big title="Share what you saw" subtitle={subjectName ?? undefined}>
      {body}
    </IntelModalScaffold>
  );
}

// ── Steps ─────────────────────────────────────────────────────────────────────
function StepRow({ index, title, state }: { index: number; title: string; state: 'todo' | 'busy' | 'done' | 'blocked' }) {
  return (
    <View style={styles.stepRow}>
      <View style={[styles.stepBadge, state === 'done' ? styles.stepDone : state === 'blocked' && styles.stepBlocked]}>
        {state === 'done' ? <Check size={20} strokeWidth={2.8} color={brand.paper} /> : <Text style={[styles.stepIndex, state === 'blocked' && styles.stepQuiet]}>{index}</Text>}
      </View>
      <Text style={[styles.stepTitle, state === 'blocked' && styles.stepQuiet]}>{title}</Text>
    </View>
  );
}

// ── Confirm ─────────────────────────────────────────────────────────────────
function ConfirmSection({ claimId }: { claimId: string }) {
  const [busy, setBusy] = useState<ConfirmStance | null>(null);
  const [selected, setSelected] = useState<ConfirmStance | null>(null);
  const [error, setError] = useState<string | null>(null);

  const onConfirm = useCallback(
    async (stance: ConfirmStance) => {
      setError(null);
      setBusy(stance);
      const res = await confirmClaim(claimId, stance);
      setBusy(null);
      if (res.ok || res.stance) setSelected(res.stance ?? stance); // a first answer that stands stays marked
      if (!res.ok) setError(intelWriteErrorCopy(res, 'send').message);
    },
    [claimId],
  );

  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.sectionTitle}>Is this still true?</Text>
      <Text style={styles.sectionBody}>Say what you see yourself. It shows if what others reported still holds.</Text>
      <ClaimConfirmBar onConfirm={onConfirm} busy={busy} selected={selected} />
      {selected && !error ? <Text style={styles.confirmedNote}>Your answer is in. Thank you.</Text> : null}
      {error ? (
        <IntelTrouble>{error}</IntelTrouble>
      ) : null}
    </View>
  );
}

const ASKED: Record<string, [id: string, question: string]> = { 'crowd.level': ['arrival', 'How busy is it now?'], 'crowd.trajectory': ['inside', 'Is it getting busier or quieter?'], 'queue.wait': ['entrance', 'How long is the line now?'], 'access.walk_in': ['walkin', 'What happens if you walk in without a booking?'], 'music.current': ['music', 'What is playing now?'] }; // ── Correction ── (the answers are named as they were when the question was first asked)
function CorrectionSection({ claimId, subjectId, claimType }: { claimId: string; subjectId?: string; claimType?: string }) {
  const options = claimType ? correctionOptionsFor(claimType) : null, [askedAs, question] = (options && ASKED[claimType!]) || ['', 'What is it like now?'], nameOf = VENUE_QUESTION_SETS.nightlife.arrival.find((q) => q.id === askedAs)?.labelFor ?? ((o: string) => o.charAt(0).toUpperCase() + o.slice(1));
  const [busyOption, setBusyOption] = useState<string | null>(null);
  const [corrected, setCorrected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const onCorrect = useCallback(
    async (option: string) => {
      if (!subjectId || !claimType) return;
      const value = optionToClaimValue(claimType, option);
      if (!value) {
        setError('That answer doesn’t fit here. Choose another one.');
        return;
      }
      setError(null);
      setBusyOption(option);
      const res = await correctClaim(claimId, { subjectId, claimType, value });
      setBusyOption(null);
      if (res.ok) setCorrected(option);
      else setError(intelWriteErrorCopy(res, 'submit').message);
    },
    [claimId, subjectId, claimType],
  );

  if (!claimType || !options) {
    return (
      <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.sectionTitle}>Suggest a correction</Text>
        <Text style={styles.sectionBody}>A report like this can’t be corrected here yet.</Text>
      </View>
    );
  }

  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.sectionTitle}>Suggest a correction</Text>
      <Text style={styles.sectionBody}>
        {question} Your answer replaces the old report.
      </Text>
      {!subjectId ? (
        <Text style={styles.plannedNote}>Open this from the page of the place to correct it.</Text>
      ) : (
        <OptionPills options={options} onSelect={onCorrect} busyOption={busyOption} selectedOption={corrected} labelFor={nameOf} testIDPrefix="intel-correct" />
      )}
      {corrected ? (
        <Text style={styles.confirmedNote}>Correction sent: {nameOf(corrected)}.</Text>
      ) : null}
      {error ? (
        <IntelTrouble>{error}</IntelTrouble>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: space.lg, marginBottom: space.lg },
  sectionTitle: { ...voice.section, color: brand.ink },
  sectionBody: { fontSize: 17, lineHeight: 25, letterSpacing: -0.2, color: brand.secondary, marginTop: -space.sm },
  stepRow: { flexDirection: 'row', alignItems: 'center', gap: space.lg },
  stepBadge: { width: avatar.s40, height: avatar.s40, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.orange },
  stepDone: { backgroundColor: brand.ink },
  stepBlocked: { backgroundColor: brand.soft },
  stepIndex: { fontSize: 19, lineHeight: 24, fontWeight: '900', letterSpacing: -0.4, fontVariant: ['tabular-nums'], color: brand.ink },
  stepTitle: { flex: 1, fontSize: 20, lineHeight: 26, fontWeight: '700', letterSpacing: -0.5, color: brand.ink },
  stepQuiet: { color: brand.secondary },
  confirmedNote: { fontSize: 17, lineHeight: 24, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  plannedNote: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.secondary },
});
