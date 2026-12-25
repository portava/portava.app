/**
 * Telegraph §2.2's "OPTIONAL COORDINATION PANEL" and §9's coordination mode.
 *
 *   §2.2  HEADER / SHARED CONTEXT RAIL / OPTIONAL COORDINATION PANEL
 *          (meeting point · ETA · arrivals · return state) / MESSAGE STREAM
 *   §9    "When a shared plan approaches its leave-by/start window, the thread
 *          can TEMPORARILY transform from normal conversation into a
 *          coordination surface."
 *   §9.1  the seven quick states, and the rule that a user-declared status
 *          must stay distinguishable from a system-derived estimate.
 *
 * TEMPORARILY is enforced by the server: the panel renders only while
 * `coordinating` is true, which excludes PREPARING. A plan three days out does
 * not turn a conversation into a coordination surface.
 *
 * §9.1's rule is enforced by LAYOUT, not only by a field name: the DERIVED
 * state is the panel's title line and is labelled "derived from the plan";
 * every declared status sits under "What people said", carries the person and
 * the time they said it, and the two are never in the same row.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { space, radius, type as t } from '../../../theme/tokens.ts';
import { useTelegraphPalette, type TelegraphPalette } from '../theme/telegraphTheme.ts';
import {
  STATE_AFFORDANCES,
  coordinationStateLabel,
  fetchCoordination,
  postQuickState,
  postVote,
  quickStateLabel,
  type CoordinationResponse,
  type QuickState,
} from './coordinationApi.ts';
import { sendTypedMessage } from '../kinds/kindsApi.ts'; import { alreadyThere } from '../kinds/otherShares.ts'; import { OWN_WORDS, ownWords } from '../kinds/ownWords.ts';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { openMapsNavigation } from '../../../lib/maps.ts';
import { SafeReturnSetupSheet } from '../../../components/safeReturn/SafeReturnSetupSheet.tsx';
import { EmergencyHelpSheet } from '../../../components/safeReturn/EmergencyHelpSheet.tsx';
import { endSafeReturnCheck, SAFE_RETURN_CHECKING, useSafeReturnSetup } from '../../../components/safeReturn/useSafeReturnSetup.ts';
import { router } from 'expo-router';
import { EMERGENCY_CONTACTS_ROUTE } from '../safety/SafetyModeBar.tsx';
import { useHelpRequest } from './useHelpRequest.ts'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../../lib/errorCopy.ts';
import {
  proposeSharedRide,
  newRideProposalKey,
  respondToAction,
  type CloseoutView,
  type SharedRideView,
} from './coordinationApi.ts'; import { tr } from '../../../i18n/index.ts'; import { withNote } from '../../../lib/inLine.ts';

/**
 * §9's per-state cells, drawn (census T6, T106, T107, T108).
 *
 *   Active     NEXT STEP — one line, the server's derived reading, labelled so;
 *              optional LOCATION SCOPE — a scoped LOCATION share, opened only
 *              where the screen can open the location sheet.
 *   Returning  SAFE RETURN — the existing setup sheet, offered where the crew
 *              is heading back; SHARED TRANSPORT — a SPLIT_RIDE proposal people
 *              join or leave.
 *   Complete   CLOSEOUT — a short-lived card with EXPLICIT options. Showing it
 *              creates nothing; "Done" puts it away for this plan.
 *   §8.1       NAVIGATION — "Directions" on a meeting point hands off to the
 *              device's maps app. It reads no position and declares no status:
 *              starting navigation is not "on my way" (§9.1 keeps declared and
 *              derived apart), so nothing is posted.
 *
 * A control appears only where its action can complete: a callback the screen
 * did not pass draws nothing, the rule §19 set for the announcement button.
 */
export function closeoutDismissKey(threadId: string, planObjectId: string): string {
  return `telegraph.closeout.dismissed.${threadId}.${planObjectId}`;
}

/** The query a maps app is handed for a meeting point: the checkpoint, then the landmark. */
export function rendezvousDestination(payload: unknown): { name: string; city: string | null } | null {
  const p = payload !== null && typeof payload === 'object' ? (payload as { checkpoint?: unknown; landmark?: unknown }) : null;
  const checkpoint = typeof p?.checkpoint === 'string' ? p.checkpoint.trim() : '';
  if (!checkpoint) return null;
  const landmark = typeof p?.landmark === 'string' && p.landmark.trim() ? p.landmark.trim() : null;
  return { name: checkpoint, city: landmark };
}

export interface CoordinationPanelProps {
  threadId: string;
  /** Test seam: render this instead of fetching. */
  initialResponse?: CoordinationResponse | null;
  onChanged?: () => void;
  /** The signed-in viewer, so a shared ride can say "you're in". Absent → no join control. */
  viewerId?: string | null;
  /** Opens the §10.3 recap sheet. Absent → the closeout offers no recap button. */
  onOpenRecap?: () => void;
  /** Opens the screen's LOCATION share sheet. Absent → no location-scope control. */
  onShareLocation?: () => void;
  /**
   * Changes when the conversation changes (the newest message id — the key the
   * layers strip and the safety bar re-read on); a change re-reads the panel, so
   * a decision posted while the conversation is open reaches it (R1).
   */
  refreshKey?: string | null;
  /**
   * Told the DECISION / COMMITMENT message ids this panel is drawing, whenever
   * that set changes — empty while loading and when a read failed — so the
   * layers strip draws any it took out of the stream that the panel is not.
   */
  onDrawnIdsChange?: (ids: ReadonlySet<string>) => void; /** False in a chat that is encrypted, or not known not to be: an announcement would go to the server as it is written, only to be refused there. */ mayPostNotice?: boolean; /** A notice may be in the chat although no answer said so: read the chat again. */ onUnconfirmed?: () => void;
}

export function CoordinationPanel(props: CoordinationPanelProps) {
  return <PanelWithSheets key={props.threadId} {...props} />;
}

/** Holds Safe Return and a call for help apart from the panel: an open form and the outcome of the call stay until the person closes them, whatever the next read of the plan says. */
function PanelWithSheets(props: CoordinationPanelProps) {
  const { open, checking, isTelling, sheet } = useSafeReturnSetup();
  const [reason, setReason] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const sheetOpen = helpOpen || sheet.visible;
  const help = useHelpRequest(props.threadId, useCallback(() => sheetOpen || isTelling(), [sheetOpen, isTelling]), props.onUnconfirmed);
  return (
    <>
      {help.told ? (
        <HelpNotice
          text={help.told.body}
          onDismiss={help.dismiss}
          // The answer of a Safe Return check still on its way would open its form over this sheet.
          onEmergencyHelp={() => { sheet.onClose(); endSafeReturnCheck(); setHelpOpen(true); }}
        />
      ) : null}
      <PlanCoordination {...props} askingForHelp={help.asking} onNeedHelp={help.ask} safeReturnChecking={checking} onSafeReturn={(why) => { setReason(why); open(); }} />
      <EmergencyHelpSheet
        visible={helpOpen}
        onClose={() => setHelpOpen(false)}
        onMessageTrustedCircle={() => { setHelpOpen(false); router.push(EMERGENCY_CONTACTS_ROUTE); }}
      />
      <SafeReturnSetupSheet {...sheet} suggestionReason={reason} />
    </>
  );
}

function PlanCoordination({
  threadId,
  initialResponse = null,
  onChanged, onUnconfirmed,
  viewerId = null,
  onOpenRecap,
  onShareLocation,
  refreshKey = null,
  onDrawnIdsChange, mayPostNotice = true,
  safeReturnChecking, onSafeReturn, askingForHelp, onNeedHelp,
}: CoordinationPanelProps & { safeReturnChecking: boolean; onSafeReturn: (reason: string) => void; askingForHelp: boolean; onNeedHelp: () => Promise<boolean> }) {
  const palette = useTelegraphPalette();
  const styles = useMemo(() => makeStyles(palette), [palette]);
  const [data, setData] = useState<CoordinationResponse | null>(initialResponse);
  const [loading, setLoading] = useState(initialResponse === null);
  const [failed, setFailed] = useState(false);
  // §30A.5 / §19 — composing a crew-wide notice.
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [noticeTitle, setNoticeTitle] = useState('');
  const [noticeNeedsAck, setNoticeNeedsAck] = useState(true);
  const [noticeError, setNoticeError] = useState<string | null>(null); const [noticeBusy, setNoticeBusy] = useState(false), noticeRunning = useRef(false);
  // §9 Returning / Complete.
  const [rideError, setRideError] = useState<string | null>(null);
  const [rideBusy, setRideBusy] = useState(false);
  // null = not yet known; a closeout is not drawn until we know it was not put away.
  const [closeoutDismissed, setCloseoutDismissed] = useState<boolean | null>(null);

  const generation = useRef(0);
  const load = useCallback(async () => {
    const mine = ++generation.current;
    setLoading(true);
    const r = await fetchCoordination(threadId);
    // A slower, older read must not overwrite a newer one.
    if (mine !== generation.current) return;
    if (r.ok) {
      setData(r.data);
      setFailed(false);
    } else {
      setFailed(true);
    }
    setLoading(false);
  }, [threadId]);

  useEffect(() => {
    if (initialResponse !== null) return;
    void load();
  }, [initialResponse, load, refreshKey]);

  // R1 — what this panel is drawing, told on CHANGE (keyed on the ids, read
  // through a ref so an inline callback does not re-tell every render). When
  // there is any open decision or any commitment the panel draws all of them
  // (see `hasDecisionsOrCommitments` below); on a failed read it draws none.
  const drawnKey =
    failed || !data
      ? ''
      : [
          ...data.coordination.decisions.filter((d) => !d.resolved).map((d) => d.decisionId),
          ...data.coordination.commitments.map((cm) => cm.commitmentId),
        ]
          .sort()
          .join(',');
  const onDrawnRef = useRef(onDrawnIdsChange);
  useEffect(() => {
    onDrawnRef.current = onDrawnIdsChange;
  });
  useEffect(() => {
    onDrawnRef.current?.(new Set(drawnKey ? drawnKey.split(',') : []));
  }, [drawnKey]);

  // One status at a time, so that the last one pressed is the last one said. A call for help never waits for another status.
  const stating = useRef(false);
  const [stateBusy, setStateBusy] = useState(false);
  const [stateError, setStateError] = useState<string | null>(null);
  const declare = useCallback(
    async (state: QuickState) => {
      if (state === 'NEED_HELP') {
        if (!(await onNeedHelp())) return;
      } else {
        if (stating.current) return;
        stating.current = true;
        setStateBusy(true);
        setStateError(null);
        const r = await postQuickState(threadId, state);
        stating.current = false;
        setStateBusy(false);
        if (!r.ok) {
          const label = tr('telegraph.quotedStatus', { status: quickStateLabel(state) });
          setStateError(r.unconfirmed ? tr('telegraph.weCouldNotConfirmSentLookChat', { label }) : errorCopy(r.message, tr('telegraph.wasNotSent2', { label })));
          if (r.unconfirmed) onUnconfirmed?.();
          return;
        }
      }
      onChanged?.();
      if (initialResponse === null) void load();
    },
    [threadId, onChanged, onUnconfirmed, onNeedHelp, load, initialResponse],
  );

  const vote = useCallback(
    async (decisionId: string, optionId: string) => {
      const r = await postVote(threadId, decisionId, optionId);
      if (r.ok) {
        onChanged?.();
        if (initialResponse === null) void load();
      }
    },
    [threadId, onChanged, load, initialResponse],
  );

  /**
   * §30A.5's ANNOUNCEMENT, given a producer.
   *
   * The kind, its schema, its renderer and (since §19's acknowledgement) its
   * write-back all existed before this control did — and NOTHING IN THE APP
   * COULD SEND ONE. §6.1's composer menu is the spec's eight entries and
   * ANNOUNCEMENT is not among them, so the whole chain was reachable only by
   * calling the API by hand. A crew-wide notice belongs where the crew is
   * coordinating, which is this panel.
   */
  const postNotice = useCallback(async () => {
    const title = noticeTitle.trim();
    if (title.length === 0) {
      setNoticeError(tr('telegraph.aNoticeNeedsSomethingSay'));
      return;
    }
    if (noticeRunning.current) return; // a second press while the first is on its way would be told about the first
    noticeRunning.current = true;
    setNoticeBusy(true); setNoticeError(null);
    const r = await sendTypedMessage(threadId, 'ANNOUNCEMENT', { title, requiresAcknowledgement: noticeNeedsAck }).finally(() => { noticeRunning.current = false; setNoticeBusy(false); });
    if (!r.ok) {
      setNoticeError(r.unconfirmed ? tr('telegraph.weCouldNotConfirmNoticeSentLook') : errorCopy(r.message, tr('telegraph.theNoticeWasNotSent'))); if (r.unconfirmed) onUnconfirmed?.();
      return;
    }
    if (r.data?.idempotentReplay) { setNoticeError(alreadyThere(r.data.createdAt, tr('telegraph.post'))); onUnconfirmed?.(); return; } setNoticeError(null);
    setNoticeTitle('');
    setNoticeOpen(false);
    onChanged?.();
    if (initialResponse === null) void load();
  }, [threadId, noticeTitle, noticeNeedsAck, onChanged, onUnconfirmed, load, initialResponse]);

  const closeoutPlanId = data?.coordination.closeout?.planObjectId ?? null;
  useEffect(() => {
    if (!closeoutPlanId) return;
    let cancelled = false;
    setCloseoutDismissed(null);
    void (async () => {
      let dismissed = false;
      try {
        dismissed = (await AsyncStorage.getItem(closeoutDismissKey(threadId, closeoutPlanId))) === '1';
      } catch {
        // Unreadable storage: show the closeout. Showing an explicit-choice
        // card once more is the recoverable direction; hiding it is not.
      }
      if (!cancelled) setCloseoutDismissed(dismissed);
    })();
    return () => {
      cancelled = true;
    };
  }, [threadId, closeoutPlanId]);

  const dismissCloseout = useCallback(async () => {
    setCloseoutDismissed(true);
    if (!closeoutPlanId) return;
    try {
      await AsyncStorage.setItem(closeoutDismissKey(threadId, closeoutPlanId), '1');
    } catch {
      // Put away for this session only.
    }
  }, [threadId, closeoutPlanId]);

  // T107: one key per intended ride, kept across a failed attempt so the retry
  // is recognised as the same proposal; cleared once the ride exists.
  const rideKeyRef = useRef<string | null>(null);
  const proposeRide = useCallback(async () => {
    setRideBusy(true);
    rideKeyRef.current ??= newRideProposalKey();
    const r = await proposeSharedRide(threadId, OWN_WORDS.rideBack, rideKeyRef.current);
    setRideBusy(false);
    if (!r.ok) {
      // A 409 means this identity is already held by something that is not this
      // ride: retrying it would loop. Any other failure keeps the key so the
      // retry is recognised as the same proposal.
      if (r.error === 'conflict') rideKeyRef.current = null;
      setRideError(errorCopy(r.message, tr('telegraph.theRideCouldNotProposed'), UNCONFIRMED_CHANGE));
      return;
    }
    rideKeyRef.current = null;
    setRideError(null);
    onChanged?.();
    if (initialResponse === null) void load();
  }, [threadId, onChanged, load, initialResponse]);

  const answerRide = useCallback(
    async (ride: SharedRideView, response: 'CONFIRMED' | 'DECLINED') => {
      setRideBusy(true);
      const r = await respondToAction(threadId, ride.proposalId, response);
      setRideBusy(false);
      if (!r.ok) {
        setRideError(errorCopy(r.message, tr('telegraph.yourAnswerNotSaved'), UNCONFIRMED_CHANGE));
        return;
      }
      setRideError(null);
      onChanged?.();
      if (initialResponse === null) void load();
    },
    [threadId, onChanged, load, initialResponse],
  );

  if (loading && !data) {
    return (
      <View style={styles.loading} accessibilityLabel={tr('telegraph.loadingCoordination')}>
        <ActivityIndicator size="small" color={palette.operational} />
      </View>
    );
  }
  const stateFailure = stateError ? (
    <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.meta} testID="telegraph-quick-state-error">
      {stateError}
    </Text>
  ) : null;
  // Also beside a failed read: the last answer still says which statuses fit, and a call for help must not wait for the next one.
  const affordances = data?.coordination.state ? STATE_AFFORDANCES[data.coordination.state] : [];
  const stateChips = affordances.length > 0 ? (
    <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
      {affordances.map((s) => {
        const busy = s === 'NEED_HELP' ? askingForHelp : stateBusy;
        return (
        <Pressable
          key={s}
          testID={`telegraph-quick-state-${s}`}
          accessibilityRole="button"
          accessibilityLabel={quickStateLabel(s)}
          accessibilityState={{ disabled: busy, busy }}
          disabled={busy}
          onPress={() => void declare(s)}
          style={[styles.chip, s === 'NEED_HELP' ? styles.chipAttention : null]}
        >
          <Text style={[styles.chipText, s === 'NEED_HELP' ? styles.chipTextAttention : null]}>
            {s === 'NEED_HELP' && busy ? tr('telegraph.askingForHelp') : quickStateLabel(s)}
          </Text>
        </Pressable>
        );
      })}
    </ScrollView>
  ) : null;
  // A failed read draws no panel: an empty coordination panel would say "the
  // plan is not happening", which is a different and wrong statement. It SAYS
  // it could not load (R1) — a person who saw a vote here should not see it
  // vanish without a word — and the decisions it is not drawing are drawn by
  // the layers strip, which `onDrawnIdsChange` has just told so.
  if (failed) {
    return (
      <View style={styles.wrap} testID="telegraph-coordination-failed">
        <Text style={styles.meta}>{tr('telegraph.couldntLoadPlansVotesConversation')}</Text>
        {stateChips}
        {stateFailure}
        <View style={styles.chipRow}>
          <Pressable testID="telegraph-coordination-retry" accessibilityRole="button" accessibilityLabel={tr('telegraph.tryLoadPlansVotesAgain')} accessibilityState={{ disabled: loading, busy: loading }} disabled={loading} onPress={() => void load()} style={styles.chip}>
            <Text style={styles.chipText}>{loading ? tr('common.loading') : tr('common.tryAgain')}</Text>
          </Pressable>
        </View>
      </View>
    );
  }
  if (!data) return null;

  const c = data.coordination;
  const openDecisions = c.decisions.filter((d) => !d.resolved);
  const hasDecisionsOrCommitments = openDecisions.length > 0 || c.commitments.length > 0;

  // §9 Complete: the closeout. Only while the server offers one (a short
  // window after the plan completes) and only once we know this viewer has not
  // put it away — `closeoutDismissed === null` draws nothing yet.
  const closeout: CloseoutView | null = c.closeout ?? null;
  const closeoutVisible = !c.coordinating && closeout !== null && closeoutDismissed === false;

  // §9: only while the thread is actually coordinating — or when there is an
  // unresolved decision or commitment, which is §2.3's PLAN layer and belongs
  // above the stream whatever the clock says.
  // The closeout is drawn whenever the server offers one — also in a thread that
  // still holds a commitment or an open decision, which are exactly the threads
  // that coordinated (verifier F2: it used to be drawn only when there were none).
  const closeoutCard = closeoutVisible && closeout ? (
        <View style={styles.wrap} testID="telegraph-closeout">
          <Text style={styles.state}>{tr('telegraph.planComplete')}</Text>
          <Text style={styles.planTitle} numberOfLines={1}>
            {closeout.title}
          </Text>
          {closeout.arrivedCount > 0 ? (
            <Text style={styles.counts} testID="telegraph-closeout-arrived">
              {tr('telegraph.saidTheyArrived', { count: closeout.arrivedCount })}
            </Text>
          ) : null}
          <View style={styles.chipRow}>
            {onOpenRecap && closeout.options.includes('CREATE_RECAP') ? (
              <Pressable
                testID="telegraph-closeout-recap"
                accessibilityRole="button"
                accessibilityLabel={tr('telegraph.createARecap')}
                onPress={onOpenRecap}
                style={styles.chip}
              >
                <Text style={styles.chipText}>{tr('telegraph.createARecap')}</Text>
              </Pressable>
            ) : null}
            <Pressable
              testID="telegraph-closeout-done"
              accessibilityRole="button"
              accessibilityLabel={tr('common.done')}
              onPress={() => void dismissCloseout()}
              style={styles.chip}
            >
              <Text style={styles.chipText}>{tr('common.done')}</Text>
            </Pressable>
          </View>
          {closeout.options.includes('SAVE_TO_MEMORY') ? (
            <Text style={styles.meta} testID="telegraph-closeout-memory-hint">
              {tr('telegraph.nothingSavedUnlessChooseKeepMessage')}
            </Text>
          ) : null}
        </View>
  ) : null;

  const planUnread = c.planKnown === false ? <View style={styles.wrap} testID="telegraph-coordination-plan-unread"><Text style={styles.meta}>{tr('telegraph.couldntLoadPlansConversation')}</Text></View> : null; if (!c.coordinating && !hasDecisionsOrCommitments) return planUnread || stateFailure ? <>{closeoutCard}{planUnread}{stateFailure ? <View style={styles.wrap}>{stateFailure}</View> : null}</> : closeoutCard;

  return (
    <>
    {closeoutCard}{planUnread}
    <View style={styles.wrap} testID="telegraph-coordination-panel">
      {c.coordinating ? (
        <View style={styles.headerRow}>
          <Text style={styles.state} testID="telegraph-coordination-state">
            {coordinationStateLabel(c.state)}
          </Text>
          {/* §9.1: this line is DERIVED. It says so. */}
          <Text style={styles.derived}>{tr('telegraph.derivedFromThePlan')}</Text>
        </View>
      ) : null}

      {c.plan && c.coordinating ? (
        <Text style={styles.planTitle} numberOfLines={1}>
          {c.plan.title}
        </Text>
      ) : null}

      {c.coordinating ? (
        <Text style={styles.counts} testID="telegraph-coordination-counts">
          {`${tr('telegraph.haveArrived', { count: c.arrivedCount })} · ${tr('telegraph.areOnTheWay', { count: c.onMyWayCount })}`}
        </Text>
      ) : null}

      {c.coordinating && c.nextStep ? (
        <View style={styles.headerRow} testID="telegraph-coordination-next-step">
          <Text style={styles.declaredRow} numberOfLines={2}>
            {tr('telegraph.next', { label: c.nextStep.label })}
          </Text>
          {/* §9.1: a next step is the system's reading of the thread. It says so. */}
          <Text style={styles.derived}>{tr('telegraph.suggested')}</Text>
        </View>
      ) : null}

      {c.coordinating && onShareLocation && c.state !== 'RETURNING' ? (
        <Pressable
          testID="telegraph-coordination-share-location"
          accessibilityRole="button"
          accessibilityLabel={tr('telegraph.shareWhereConversationLimitedTime')}
          onPress={onShareLocation}
          style={styles.chip}
        >
          <Text style={styles.chipText}>{tr('telegraph.shareWhereYouAre')}</Text>
        </Pressable>
      ) : null}

      {c.state === 'RETURNING' ? (
        <View testID="telegraph-coordination-returning">
          <Text style={styles.sectionLabel}>{tr('telegraph.gettingBack')}</Text>
          <View style={styles.chipRow}>
            <Pressable
              testID="telegraph-coordination-safe-return"
              accessibilityRole="button"
              accessibilityLabel={tr('telegraph.setUpSafeReturn')}
              accessibilityState={{ disabled: safeReturnChecking, busy: safeReturnChecking }}
              disabled={safeReturnChecking}
              onPress={() => onSafeReturn(c.plan ? tr('telegraph.headingBackFrom', { title: c.plan.title }) : tr('telegraph.headingBack2'))}
              style={styles.chip}
            >
              <Text style={styles.chipText} accessibilityLiveRegion="polite">{safeReturnChecking ? SAFE_RETURN_CHECKING : tr('telegraph.setUpSafeReturn')}</Text>
            </Pressable>
            {viewerId && (c.sharedRides ?? []).some((r) => r.riders.includes(viewerId)) ? null : (
            <Pressable
              testID="telegraph-coordination-propose-ride"
              accessibilityRole="button"
              accessibilityLabel={tr('telegraph.proposeSharingRideBack')}
              disabled={rideBusy}
              onPress={() => void proposeRide()}
              style={styles.chip}
            >
              <Text style={styles.chipText}>{tr('telegraph.shareARideBack')}</Text>
            </Pressable>
            )}
          </View>
          {(c.sharedRides ?? []).map((ride) => {
            const riding = viewerId ? ride.riders.includes(viewerId) : null;
            return (
              <View key={ride.proposalId} testID={`telegraph-shared-ride-${ride.proposalId}`}>
                <Text style={styles.declaredRow} numberOfLines={1}>
                  {tr('telegraph.riding', { title: ownWords(ride.title), count: ride.riders.length })}
                </Text>
                {!ride.rosterChecked ? (
                  <Text style={styles.meta}>{tr('telegraph.whoStillConversationCouldNotChecked')}</Text>
                ) : null}
                {riding !== null ? (
                  <Pressable
                    testID={`telegraph-shared-ride-answer-${ride.proposalId}`}
                    accessibilityRole="button"
                    accessibilityLabel={riding ? tr('telegraph.leaveThisRide') : tr('telegraph.joinThisRide')}
                    disabled={rideBusy}
                    onPress={() => void answerRide(ride, riding ? 'DECLINED' : 'CONFIRMED')}
                    style={styles.chip}
                  >
                    <Text style={styles.chipText}>{riding ? tr('telegraph.youreInLeave') : tr('common.join')}</Text>
                  </Pressable>
                ) : null}
              </View>
            );
          })}
          {rideError ? (
            <Text style={styles.meta} testID="telegraph-shared-ride-error">
              {rideError}
            </Text>
          ) : null}
        </View>
      ) : null}

      {stateChips}
      {stateFailure}

      {c.quickStates.length > 0 ? (
        <View testID="telegraph-coordination-declared">
          <Text style={styles.sectionLabel}>{tr('telegraph.whatPeopleSaid')}</Text>
          {c.quickStates.slice(0, 5).map((q) => (
            <Text key={`${q.userId}-${q.at}`} style={styles.declaredRow} numberOfLines={1}>
              {quickStateLabel(q.state)}
              {q.approximateLabel ? ` · ${q.approximateLabel}` : ''}
            </Text>
          ))}
        </View>
      ) : null}

      {/*
        §30A.5 — the announcement composer. It sits under the declared statuses
        because a notice is an operational change, not a status, and §19 keeps
        acknowledgement distinct from Seen.
      */}
      {mayPostNotice ? <View testID="telegraph-announcement-composer">
        {noticeOpen ? (
          <View>
            <TextInput
              testID="telegraph-announcement-title"
              accessibilityLabel={tr('telegraph.announcement2')}
              placeholder={tr('telegraph.tellTheCrewSomething')}
              placeholderTextColor={palette.mute}
              value={noticeTitle}
              onChangeText={setNoticeTitle}
              style={styles.noticeInput}
              maxLength={200}
            />
            <Pressable
              testID="telegraph-announcement-ack-toggle"
              accessibilityRole="switch"
              accessibilityState={{ checked: noticeNeedsAck }}
              accessibilityLabel={tr('telegraph.askPeopleConfirmTheySaw')}
              onPress={() => setNoticeNeedsAck((v) => !v)}
              style={styles.chip}
            >
              <Text style={styles.chipText}>
                {noticeNeedsAck ? tr('telegraph.askingForConfirmation') : tr('telegraph.noConfirmationAsked')}
              </Text>
            </Pressable>
            <Pressable
              testID="telegraph-announcement-send"
              accessibilityRole="button"
              accessibilityLabel={tr('telegraph.postAnnouncement')}
              onPress={() => void postNotice()} disabled={noticeBusy} accessibilityState={{ disabled: noticeBusy, busy: noticeBusy }}
              style={styles.chip}
            >
              <Text style={styles.chipText}>{noticeBusy ? tr('telegraph.posting') : tr('telegraph.post')}</Text>
            </Pressable>
            {noticeError ? (
              <Text style={styles.meta} testID="telegraph-announcement-error">
                {noticeError}
              </Text>
            ) : null}
          </View>
        ) : (
          <Pressable
            testID="telegraph-announcement-open"
            accessibilityRole="button"
            accessibilityLabel={tr('telegraph.postAnAnnouncement')}
            onPress={() => { setNoticeError(null); setNoticeOpen(true); }}
            style={styles.chip}
          >
            <Text style={styles.chipText}>{tr('telegraph.postAnAnnouncement')}</Text>
          </Pressable>
        )}
      </View> : null}

      {c.rendezvous.length > 0 ? (
        <View testID="telegraph-coordination-rendezvous">
          <Text style={styles.sectionLabel}>{tr('telegraph.meetingPoint')}</Text>
          <Text style={styles.declaredRow} numberOfLines={2}>
            {withNote(
              c.rendezvous[0]!.payload?.checkpoint ?? '', c.rendezvous[0]!.payload?.landmark)}
          </Text>
          {c.rendezvous[0]!.payload?.fallbackPoint ? (
            <Text style={styles.meta} numberOfLines={1}>
              {tr('telegraph.fallback', { fallbackPoint: c.rendezvous[0]!.payload.fallbackPoint })}
            </Text>
          ) : null}
          {rendezvousDestination(c.rendezvous[0]!.payload) ? (
            <Pressable
              testID="telegraph-rendezvous-directions"
              accessibilityRole="button"
              accessibilityLabel={tr('telegraph.directionsTo2', { checkpoint: c.rendezvous[0]!.payload.checkpoint })}
              onPress={() => openMapsNavigation(rendezvousDestination(c.rendezvous[0]!.payload)!)}
              style={styles.chip}
            >
              <Text style={styles.chipText}>{tr('telegraph.directions')}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {openDecisions.map((d) => (
        <View key={d.decisionId} style={styles.decision} testID={`telegraph-decision-${d.decisionId}`}>
          <Text style={styles.sectionLabel}>{tr('telegraph.undecided')}</Text>
          <Text style={styles.planTitle} numberOfLines={2}>
            {d.question}
          </Text>
          <View style={styles.chipRow}>
            {d.options.map((o) => (
              <Pressable
                key={o.id}
                testID={`telegraph-decision-option-${d.decisionId}-${o.id}`}
                accessibilityRole="button"
                accessibilityLabel={tr('telegraph.votes', { label: o.label, count: d.tally[o.id] ?? 0 })}
                onPress={() => void vote(d.decisionId, o.id)}
                style={styles.chip}
              >
                <Text style={styles.chipText}>
                  {o.label} · {d.tally[o.id] ?? 0}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>
      ))}

      {c.commitments.map((cm) => (
        <View key={cm.commitmentId} testID={`telegraph-commitment-${cm.commitmentId}`}>
          <Text style={styles.sectionLabel}>{cm.completedBy ? tr('common.done') : cm.overdue ? tr('telegraph.overdue') : tr('telegraph.agreed')}</Text>
          <Text style={styles.declaredRow} numberOfLines={2}>
            {cm.what}
          </Text>
        </View>
      ))}
    </View>
    </>
  );
}

/** What became of the person's own call for help, with emergency help beside it. */
function HelpNotice({ text, onEmergencyHelp, onDismiss }: { text: string; onEmergencyHelp: () => void; onDismiss: () => void }) {
  const palette = useTelegraphPalette();
  const styles = useMemo(() => makeStyles(palette), [palette]);
  return (
    <View style={styles.wrap} testID="telegraph-help-request">
      <Text accessibilityRole="alert" accessibilityLiveRegion="assertive" style={styles.declaredRow} testID="telegraph-help-request-outcome">
        {text}
      </Text>
      <View style={styles.chipRow}>
        <Pressable testID="telegraph-help-request-emergency" accessibilityRole="button" accessibilityLabel={tr('telegraph.emergencyHelp')} onPress={onEmergencyHelp} style={[styles.chip, styles.chipAttention]}>
          <Text style={[styles.chipText, styles.chipTextAttention]}>{tr('telegraph.emergencyHelp')}</Text>
        </Pressable>
        <Pressable testID="telegraph-help-request-dismiss" accessibilityRole="button" accessibilityLabel={tr('common.close')} onPress={onDismiss} style={styles.chip}>
          <Text style={styles.chipText}>{tr('common.close')}</Text>
        </Pressable>
      </View>
    </View>
  );
}

function makeStyles(p: TelegraphPalette) {
  return StyleSheet.create({
    wrap: {
      backgroundColor: p.surfaceRaised,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: p.hairline,
      paddingHorizontal: space.lg,
      paddingVertical: space.sm,
      gap: 6,
    },
    loading: { paddingVertical: space.md, alignItems: 'center' },
    headerRow: { flexDirection: 'row', alignItems: 'baseline', gap: space.sm },
    state: { ...t.body, color: p.operational, fontWeight: '800', letterSpacing: 0.3 },
    derived: { ...t.small, color: p.mute },
    planTitle: { ...t.body, color: p.recvText, fontWeight: '700' },
    counts: { ...t.small, color: p.mute },
    sectionLabel: { ...t.small, color: p.mute, letterSpacing: 0.4, marginTop: 4 },
    declaredRow: { ...t.small, color: p.recvText },
    meta: { ...t.small, color: p.mute },
    chipRow: { flexDirection: 'row', gap: 6, paddingVertical: 2, flexWrap: 'wrap' },
    chip: {
      paddingHorizontal: space.md,
      paddingVertical: 5,
      borderRadius: radius.pill,
      backgroundColor: p.chipFill,
    },
    // §11.1: the attention colour is RESERVED for safety. Need help is safety.
    chipAttention: { backgroundColor: p.attention },
    chipText: { ...t.small, color: p.recvText },
    chipTextAttention: { color: p.attentionOn, fontWeight: '700' },
    decision: { gap: 4 },
    noticeInput: {
      ...t.small, lineHeight: undefined, minHeight: 44,
      color: p.recvText,
      backgroundColor: p.chipFill,
      borderRadius: radius.md,
      paddingHorizontal: space.md,
      paddingVertical: 8,
      marginBottom: 6,
    },
  });
}

export default CoordinationPanel;
