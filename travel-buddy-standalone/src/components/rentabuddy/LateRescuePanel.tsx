import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Pressable, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import {
  changeLateRescue,
  setCashRescueWait,
  verifyRescueMeetup,
  getLateRescue,
  type BuddyBooking,
  type LateRescue,
} from '../../services/rentABuddy.ts'; import { ltrInput } from '../../i18n/direction.ts';
import { appointmentCivilTime } from '../../lib/rentBuddyAppointmentTime.ts'; import { noReply } from '../../services/rentABuddyBookingErrors.ts'; import { isTemporaryFailure } from '../../lib/refreshFailure.ts'; import { useAccountKey } from '../../hooks/useAccountKey.ts';
import { color, space, type as typography } from '../../theme/tokens.ts'; import { buddyPaymentSettled } from '../../lib/buddyCancelledPayment.ts'; import { formatDateTime, formatSpan, formatWithCode, latinDigits, tr, sentenceGap } from '../../i18n/index.ts';

function Button({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={{ paddingVertical: space.sm }}
    >
      <Text style={{ ...typography.bodyStrong, color: color.deep }}>{label}</Text>
    </Pressable>
  );
}
const settlement = {
  released: tr('buddyBooking.theUnpaidObligationCleared'),
  refunded: tr('buddyBooking.financeConfirmedTheRefund'),
  reconcile: tr('buddyBooking.financeCheckingPaymentAnyRefundDue'),
  requested: tr('buddyBooking.thePaymentReversalBeingReconciled'),
  cash_review: tr('buddyBooking.theReportedCashPaymentUnderReview'),
  payment_review: tr('buddyBooking.financeReviewingPaymentDispute'),
};
/** Whether an action, by anybody, has changed the details since. */
function moved(before: LateRescue, now: LateRescue): boolean {
  return now.generation !== before.generation || now.revision !== before.revision || now.outcome !== before.outcome
    || !!now.meetup?.verifiedAt !== !!before.meetup?.verifiedAt;
}
/** Mounted anew for another account and after signing out, so that nothing read before stays. */
export function LateRescuePanel(props: { booking: BuddyBooking; reload: () => Promise<unknown> }) {
  return <LateRescueDetails key={useAccountKey() ?? 'none'} {...props} />;
}

function LateRescueDetails({ booking, reload }: { booking: BuddyBooking; reload: () => Promise<unknown> }) {
  const [state, setState] = useState<LateRescue | null>(null);
  const [error, setError] = useState(''); // about the reads
  const [said, setSaid] = useState<string | null>(null); // about what the person did: a read does not take it away
  const [unsure, setUnsure] = useState<'reading' | 'read' | null>(null); // an action got no answer, and whether a later read did
  const unanswered = useRef<{ bookingId: string; before: LateRescue } | null>(null); const reloadRef = useRef(reload); reloadRef.current = reload; // what was on screen before an action without an answer
  const sequence = useRef(0); const shownFor = useRef<string | null>(null); // the booking whose details are on screen
  const [returnMinutes, setReturnMinutes] = useState('');
  const [minutes, setMinutes] = useState('');
  const [serviceMinutes, setServiceMinutes] = useState('');
  const [devicePrepared,setDevicePrepared]=useState(false);
  const [enteredCode, setEnteredCode] = useState('');
  const [privateCode, setPrivateCode] = useState<{
    code: string;
    expiresAt: string;
    revision: number;
  } | null>(null);
  const [busy, setBusy] = useState(false); const sending = useRef(false); // a second tap can arrive before `busy` renders
  const [compare, setCompare] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, []);
  const start = Date.parse(booking.startsAt ?? '');
  const due = now >= start;
  const prestart = !due && booking.paymentMode==='deposit_plus_cash' && booking.depositUsd===0;
  const checkPilot = !!booking.quoteVersion;
  const [wait,setWait]=useState('');
  const read = useCallback(async (changed = false) => { // changed: the details on screen are known to be out of date
    const request = ++sequence.current;
    const result = await getLateRescue(booking.id);
    if (request !== sequence.current) return null;
    if (result.ok) {
      setUnsure((old) => old && 'read');
      if (unanswered.current?.bookingId === booking.id && moved(unanswered.current.before, result.data)) {
        unanswered.current = null;
        void reloadRef.current(); // once, and not waited for: these buttons do not depend on the booking page
      }
      setState(result.data); shownFor.current = booking.id;
      setError('');
    } else if (!changed && shownFor.current === booking.id && isTemporaryFailure(result)) setError(tr('buddyBooking.couldNotRefreshDelayDetailsShowingLast'));
    else {
      setState(null); shownFor.current = null;
      setError(tr('buddyBooking.delayDetailsCouldNotLoaded'));
    }
    return result.ok ? result.data : null;
  }, [booking.id]);
  useEffect(() => {
    if (!due && !prestart && !checkPilot) return;
    void read();
    const refresh = setInterval(() => void read(), 15000);
    return () => {
      clearInterval(refresh);
      sequence.current++;
    };
  }, [due, prestart, checkPilot, read]);
  if (!due && !prestart && !state?.pilot) return null;
  if (!due && booking.viewerIsTraveler && !state?.arrivalBy && !state?.pilot) return null;
  const traveler = booking.viewerIsTraveler === true, paymentOpen = !!booking.cancelledPayment && !buddyPaymentSettled(booking.cancelledPayment); // the booking page says so beside this
  const format = (v: string | number) =>
    formatDateTime(v, {
      timeZone: booking.timeZone || 'UTC',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    });
  const estimatedMeetup = Math.max(now, state?.eta ? Date.parse(state.eta) : now);
  const remainingMs = state?.finish ? Math.max(0, Date.parse(state.finish) - estimatedMeetup) : 0;
  const fullDurationFits = remainingMs >= booking.durationH * 3600000;
  const active = ['scheduled', 'confirmed'].includes(booking.status);
  if (!active && (!state || state.outcome === 'unreported') && !state?.meetup?.verifiedAt) return null;
  /**
   * Sends one action, once. Without an answer nobody knows whether it was done: that is said, and the details are read
   * again. Pressing again is for the person to decide; Portava refuses an action on details that have changed.
   */
  async function act<T>(
    send: () => Promise<{ ok: true; data: T } | { ok: false; error: string; transportFailed?: boolean; httpStatus?: number }>,
    refusal: (error: string) => string,
    done: (data: T) => Promise<boolean>, // whether the booking page has to be read again too
  ) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true); setSaid(null); setUnsure(null);
    let reloads = false;
    try {
      const r = await send();
      if (r.ok) {
        const missed = unanswered.current !== null; // this reload covers the earlier action too
        unanswered.current = null;
        reloads = await done(r.data) || missed;
      } else {
        const unsent = r.transportFailed === true && r.error === 'unauthenticated';
        if (noReply(r) && !unsent) {
          setUnsure('reading');
          if (state) unanswered.current ??= { bookingId: booking.id, before: state };
        }
        else setSaid(unsent ? tr('buddyBooking.couldNotCheckSignSoNothingChanged') : refusal(r.error));
        await read();
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
    if (reloads) void reload(); // not waited for: these buttons do not depend on it
  }
  async function change(action: 'report' | 'close' | 'withdraw' | 'shorten' | 'elect') {
    if (!state || busy) return;
    const input = (action === 'shorten' ? returnMinutes : minutes).trim();
    if (
      action === 'shorten' &&
      (!/^\d{1,4}$/.test(input) ||
        Number(input) < 1 ||
        Date.now() + Number(input) * 60000 >= Date.parse(state.finish!))
    ) {
      setSaid(tr('buddyBooking.enterReturnTimeEarlierThanCurrentFinish'));
      return;
    }
    if (action === 'report' && input && (!/^\d{1,4}$/.test(input) || Number(input) < 1)) {
      setSaid(tr('buddyBooking.enterNumberMinutesUntilArrivalLeave'));
      return;
    }
    await act(
      () => changeLateRescue(
        booking.id,
        action,
        state.generation,
        state.revision,
        (action === 'report' || action === 'shorten') && input
          ? new Date(Date.now() + Number(input) * 60000).toISOString()
          : null,
      ),
      (error) => error === 'rescue_policy_unavailable'
        ? tr('buddyBooking.thisMarketHasNoApprovedRecoveryCutoff')
        : tr('buddyBooking.theBookingChangedCouldNotUpdatedReview'),
      async () => { await read(true); return true; },
    );
  }
  async function meetup() {
    if (!state?.meetup || busy) return;
    const seconds = traveler ? Number(serviceMinutes) * 60 : state.meetup.seconds;
    if (!seconds || !Number.isSafeInteger(seconds) || seconds <= 0 || seconds > booking.durationH * 3600) {
      setSaid(tr('buddyBooking.chooseServiceDurationFitsBeforeBooked'));
      return;
    }
    setPrivateCode(null);
    await act(
      () => verifyRescueMeetup(
        booking.id,
        state.generation,
        state.revision,
        seconds,
        state.meetup!.totalMinor,
        traveler ? null : enteredCode.trim().toUpperCase(),
      ),
      (error) => error === 'duration_no_longer_fits'
        ? tr('buddyBooking.thatDurationNoLongerFitsBeforeFinish')
        : tr('buddyBooking.meetupCouldNotVerifiedRefreshTermsCheck'),
      async (data) => {
        if (data.code && data.expiresAt)
          setPrivateCode({ code: data.code, expiresAt: data.expiresAt, revision: state.revision });
        await read(!!data.verifiedAt);
        return !!data.verifiedAt;
      },
    );
  }
  return (
    <View style={{ paddingHorizontal: space.lg, gap: space.xs }}>
      <Text style={typography.bodyStrong}>{state?.arrivalBy || !due ? tr('buddyBooking.findAReplacementBuddy') : tr('buddyBooking.lateMeetup')}</Text>
      {!!error && <Text accessibilityRole="alert">{error}</Text>}
      {!!said && <Text accessibilityRole="alert">{said}</Text>}
      {unsure && <Text accessibilityRole="alert">{unsure === 'read' ? tr('buddyBooking.portavaDidNotAnswerSoChangeMay') : tr('buddyBooking.portavaDidNotAnswerSoChangeMay2')}</Text>}
      {state?.outcome === 'unreported' && traveler && !state.delayEta && <Text>{tr('buddyBooking.yourBuddyHasNotReportedDelay')}</Text>}
      {state?.outcome === 'unreported' && state.delayEta && traveler && <>
        <Text>{tr('buddyBooking.buddysEstimatedArrival', { delayEta: format(state.delayEta) })}</Text>
        <Button label={tr('buddyBooking.replaceDelayedBuddy')} disabled={busy} onPress={() =>
          Alert.alert(tr('buddyBooking.replaceYourBuddy'), tr('buddyBooking.thisReleasesCurrentAssignmentIfReplacement'), [
            {text:tr('buddyBooking.keepMyBuddy'),style:'cancel'}, {text:tr('buddyBooking.findAReplacement'),onPress:()=>void change('elect')},
          ])} />
      </>}
      {state?.outcome === 'closing' && (
        <Text>{tr('buddyBooking.theRecoveryCutoffHasPassedRefreshSee')}</Text>
      )}
      {state?.outcome === 'waiting' && (
        <>
          <Text>
            {state.eta ? tr('buddyBooking.buddysEstimatedArrival2', { eta: format(state.eta) }) : tr('buddyBooking.arrivalTimeUnknown')}
            {state.reportedAt ? ` · ${tr('buddyBooking.reported', { reportedAt: format(state.reportedAt) })}` : ''}
          </Text>
          <Text>
            {tr('buddyBooking.bookedStartFirmFinish', { start: format(start), finish: format(state.finish!) })}
          </Text>
          <Text>
            {state.eta ? fullDurationFits ? tr('buddyBooking.atReportedArrivalMinutesRemainMinute', { count: Math.floor(remainingMs / 60000), minutes: booking.durationH * 60 }) : tr('buddyBooking.atReportedArrivalMinutesRemainMinute2', { count: Math.floor(remainingMs / 60000), minutes: booking.durationH * 60 }) : fullDurationFits ? tr('buddyBooking.ifMeetNowMinutesRemainMinuteService', { count: Math.floor(remainingMs / 60000), minutes: booking.durationH * 60 }) : tr('buddyBooking.ifMeetNowMinutesRemainMinuteService2', { count: Math.floor(remainingMs / 60000), minutes: booking.durationH * 60 })

}
          </Text>
          {state.withdrawn && <Text>{tr('buddyBooking.theBuddyReleasedAssignmentBeforeService')}</Text>}
          {state.openedAt && <Text>{tr('buddyBooking.recoveryOpened', { openedAt: format(state.openedAt) })}</Text>}
          <Text>{tr('buddyBooking.recoveryCutoff', { cutoff: format(state.cutoff!) })}</Text>
          {traveler && state.arrivalBy && <>
            <Text>{tr('buddyBooking.howLongCanWaitBuddyArriveCurrent', { arrivalBy: format(state.arrivalBy), cutoff: format(state.cutoff!) })}</Text>
            <TextInput accessibilityLabel={tr('buddyBooking.minutesYouCanWait')} value={wait} onChangeText={(v) => setWait(latinDigits(v))} keyboardType="number-pad"/>
            <Button label={tr('buddyBooking.updateArrivalLimit')} disabled={busy || !/^\d{1,4}$/.test(wait) || Number(wait)<1 || Number(wait)>1440} onPress={()=>void act(
              ()=>setCashRescueWait(booking.id,state.generation,state.revision,Number(wait)),
              ()=>tr('buddyBooking.theSearchChangedReviewCurrentDeadline'),
              async()=>{await read(true);return false;},
            )}/>
            <Text>{tr('buddyBooking.onlyBuddiesWhoAcceptAlertAppearIf')}</Text>
          </>}
          {traveler && (
            <>
              <Button
                label={state.withdrawn ? tr('buddyBooking.waitForRevisedOffers') : tr('buddyBooking.keepWaiting')}
                onPress={() => {
                  setCompare(false);
                  void read();
                }}
              />
              <TextInput
                accessibilityLabel={tr('buddyBooking.minutesUntilRequiredReturn')}
                placeholder={tr('buddyBooking.minutesUntilRequiredReturn')}
                value={returnMinutes}
                onChangeText={(v) => setReturnMinutes(latinDigits(v))}
                keyboardType="number-pad"
              />
              <Button label={tr('buddyBooking.setEarlierReturn')} disabled={busy} onPress={() => void change('shorten')} />
              <Button
                label={state.arrivalBy ? tr('buddyBooking.showRespondingBuddies') : tr('buddyBooking.compareRevisedOffers')}
                onPress={() => {
                  setCompare(true);
                  void read();
                }}
              />
              {compare && state.options.length === 0 && (
                <Text>{tr('buddyBooking.noVerifiedRevisedOffersCurrentlyAvailable')}</Text>
              )}
              {compare &&
                state.options.map((o) => {
                  const civil = appointmentCivilTime(o.start, o.timeZone);
                  return (
                    <Button
                      key={o.termsDigest + o.buddyId}
                      label={
                        tr('buddyBooking.toOriginalReviewBy', { name: o.name, start: format(o.start * 1000), end: format(o.end * 1000), span: formatSpan((o.end - o.start) / 60, 'minute', 'short'), withCode: formatWithCode((o.totalMinor / 100).toFixed(2), 'USD'), withCode2: formatWithCode(booking.totalUsd.toFixed(2), 'USD'), reviewBy: format(o.reviewBy * 1000) }











)
                      }
                      onPress={() =>
                        router.push({
                          pathname: '/(rent-a-buddy)/checkout' as any,
                          params: {
                            buddyId: o.buddyId,
                            tripId: booking.tripId ?? undefined,
                            rescueId: booking.id,
                            ...(state.arrivalBy ? {exactPriceMinor:String(o.totalMinor), ...(booking.paymentMode==='deposit_plus_cash' ? {rescueCash:'1'} : {})} : {}),
                            rescueRevision: String(state.revision),
                            exactDigest: o.termsDigest,
                            publicPlace: o.meetingPlace,
                            timezone: o.timeZone,
                            exactDate: civil.date,
                            exactTime: civil.time,
                            exactFold: civil.fold === undefined ? undefined : String(civil.fold),
                            exactDuration: String(o.end - o.start),
                            exactParty: String(booking.groupSize),
                            exactService: booking.category,
                          },
                        })
                      }
                    />
                  );
                })}
              <Button
                label={tr('buddyBooking.closeUnstartedAppointment')}
                disabled={busy}
                onPress={() =>
                  Alert.alert(
                    tr('buddyBooking.closeThisAppointment'),
                    state.arrivalBy ? tr('buddyBooking.thisClosesCashBookingAnyReportedCash') : tr('buddyBooking.thisReleasesAssignmentSendsAnyCollected'),
                    [
                      { text: tr('buddyBooking.keepWaiting'), style: 'cancel' },
                      { text: tr('buddyBooking.closeAppointment'), onPress: () => void change('close') },
                    ],
                  )
                }
              />
            </>
          )}
        </>
      )}
      {!traveler && active && state && ['unreported', 'waiting'].includes(state.outcome) && (
        <>
          <TextInput
            accessibilityLabel={tr('buddyBooking.minutesUntilArrival')}
            value={minutes}
            onChangeText={(v) => setMinutes(latinDigits(v))}
            keyboardType="number-pad"
            placeholder={tr('buddyBooking.arrivalInMinutesOptional')}
          />
          {state.pilot && state.outcome==='unreported' && <Text>{tr('buddyBooking.enterArrivalEstimateMinutesTimeEstimate')}</Text>}
          <Button label={tr('buddyBooking.reportUpdatedArrival')} disabled={busy || (state.pilot===true && !minutes.trim())} onPress={() => void change('report')} />
        </>
      )}
      {!traveler && active && state?.outcome === 'waiting' && (
        <Button
          label={tr('buddyBooking.releaseUnstartedAppointment')}
          disabled={busy}
          onPress={() =>
            Alert.alert(tr('buddyBooking.releaseThisAssignment'), tr('buddyBooking.theTravelerCanContinueReviewingReplacements'), [
              { text: tr('buddyBooking.keepAssignment'), style: 'cancel' },
              { text: tr('buddyBooking.releaseAssignment'), onPress: () => void change('withdraw') },
            ])
          }
        />
      )}
      {active &&
        state?.meetup?.available &&
        !state.withdrawn &&
        ['waiting', 'unreported'].includes(state.outcome) && (
          <>
            <Text style={typography.bodyStrong}>{tr('buddyBooking.verifyMeetupInPerson')}</Text>
            <Button label={devicePrepared?tr('buddyBooking.refreshDeviceMeetup'):tr('buddyBooking.prepareDeviceMeetup')} disabled={busy} onPress={()=>{
              setDevicePrepared(false);setPrivateCode(null);
              void act(
                ()=>verifyRescueMeetup(booking.id,state.generation,state.revision,1,state.meetup!.totalMinor,null,true),
                ()=>tr('buddyBooking.thisDeviceCouldNotPreparedBothParties'),
                async()=>{setDevicePrepared(true);return false;},
              );
            }}/>
            <Text>{tr('buddyBooking.bothPartiesPrepareTheirDevicesBefore')}</Text>
            <Text>
              {tr('buddyBooking.theBookedServiceTotalStaysSameIf', { span: formatSpan(booking.durationH * 60, 'minute', 'long'), withCode: formatWithCode((state.meetup.totalMinor / 100).toFixed(2), 'USD') })

}
            </Text>
            {traveler ? (
              <>
                <TextInput
                  accessibilityLabel={tr('buddyBooking.agreedServiceMinutes')}
                  placeholder={tr('buddyBooking.agreedServiceMinutes')}
                  value={serviceMinutes}
                  onChangeText={(v) => {
                    setServiceMinutes(latinDigits(v));
                    setPrivateCode(null);
                  }}
                  keyboardType="number-pad"
                />
                <Button
                  label={tr('buddyBooking.agreeDurationShowPrivateCode')}
                  disabled={busy}
                  onPress={() => void meetup()}
                />
                {privateCode &&
                  privateCode.revision === state.revision &&
                  Date.parse(privateCode.expiresAt) > now && (
                    <Text>
                      {tr('buddyBooking.showBuddyPersonExpires', { code: privateCode.code, expiresAt: format(privateCode.expiresAt) })}
                    </Text>
                  )}
              </>
            ) : state.meetup.seconds ? (
              <>
                <Text>
                  {tr('buddyBooking.travelerAgreedToFor', { span: formatSpan(state.meetup.seconds / 60, 'minute', 'long'), withCode: formatWithCode((state.meetup.totalMinor / 100).toFixed(2), 'USD') })
}
                </Text>
                <TextInput style={ltrInput()}
                  accessibilityLabel={tr('buddyBooking.travelersMeetupCode')}
                  value={enteredCode}
                  onChangeText={(v) => setEnteredCode(latinDigits(v))}
                  autoCapitalize="characters"
                  autoCorrect={false}
                  maxLength={12}
                />
                <Button label={tr('buddyBooking.agreeAndStartService')} disabled={busy} onPress={() => void meetup()} />
              </>
            ) : (
              <Text>
                {tr('buddyBooking.theTravelerCanShowPrivateCodeWhen')}
              </Text>
            )}
          </>
        )}
      {state?.meetup?.verifiedAt && (
        <Text>
          {tr('buddyBooking.meetupVerifiedAgreedService', { verifiedAt: format(state.meetup.verifiedAt), span: formatSpan((state.meetup.seconds ?? 0) / 60, 'minute', 'long') })
}
        </Text>
      )}
      {state && ['closed', 'replaced'].includes(state.outcome) && (
        <>
          <Text>
            {state.outcome === 'closed'
              ? tr('buddyBooking.thisUnstartedAppointmentClosed')
              : tr('buddyBooking.aReplacementWasConfirmed')}
            {state.financeState && !(state.financeState === 'released' && paymentOpen) ? sentenceGap() + settlement[state.financeState] : ''}
          </Text>
          {state.cashReported && state.financeState !== 'cash_review' && (
            <Text>{tr('buddyBooking.theReportedCashPaymentUnderReviewSeparately')}</Text>
          )}
          {state.reason === 'cutoff_elapsed' && (
            <Text>{tr('buddyBooking.theRecoveryDeadlinePassedBeforeService')}</Text>
          )}
          <Text>{tr('buddyBooking.bookingReference', { id: booking.id })}</Text>
          {traveler && state.successor && (
            <Button
              label={tr('buddyBooking.viewConfirmedReplacement')}
              onPress={() =>
                router.push({
                  pathname: '/(rent-a-buddy)/booking/[id]' as any,
                  params: { id: state.successor },
                })
              }
            />
          )}
          {traveler && state.outcome === 'closed' && (
            <Button
              label={tr('buddyBooking.requestANewAppointment')}
              onPress={() =>
                router.push({
                  pathname: '/(rent-a-buddy)/request-appointment' as any,
                  params: {
                    market: booking.city,
                    service: booking.category,
                    party: String(booking.groupSize),
                    tripId: booking.tripId ?? undefined,
                  },
                })
              }
            />
          )}
        </>
      )}
      <Button label={tr('buddyBooking.refreshDelayDetails')} disabled={busy} onPress={() => { setSaid(null); setUnsure((old) => (old === 'read' ? null : old)); void read(); }} />
    </View>
  );
}
