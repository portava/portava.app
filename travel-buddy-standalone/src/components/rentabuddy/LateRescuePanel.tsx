import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert } from 'react-native';
import { router } from 'expo-router';
import {
  changeLateRescue,
  setCashRescueWait,
  verifyRescueMeetup,
  getLateRescue,
  type BuddyBooking,
  type LateRescue,
} from '../../services/rentABuddy.ts';
import { appointmentCivilTime } from '../../lib/rentBuddyAppointmentTime.ts'; import { noReply } from '../../services/rentABuddyBookingErrors.ts'; import { isTemporaryFailure } from '../../lib/refreshFailure.ts'; import { useAccountKey } from '../../hooks/useAccountKey.ts';
import { SettingsButton as Button } from '../settings/SettingsUI.tsx';
import { FieldBox } from './BookingForm.tsx';
import { OfferRow, Panel, Section, Words } from './BookingKit.tsx';
import { buddyPaymentSettled } from '../../lib/buddyCancelledPayment.ts';

const settlement = {
  released: 'The unpaid obligation was cleared.',
  refunded: 'Finance confirmed the refund.',
  reconcile: 'Finance is checking the payment and any refund due.',
  requested: 'The payment reversal is being reconciled.',
  cash_review: 'The reported cash payment is under review.',
  payment_review: 'Finance is reviewing the payment dispute.',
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
    } else if (!changed && shownFor.current === booking.id && isTemporaryFailure(result)) setError('Could not refresh the delay details. Showing the last answer.');
    else {
      setState(null); shownFor.current = null;
      setError('Delay details could not be loaded.');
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
    new Date(v).toLocaleString(undefined, {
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
        else setSaid(unsent ? 'Could not check your sign-in, so nothing was changed. Please try again.' : refusal(r.error));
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
      setSaid('Enter a return time earlier than the current finish.');
      return;
    }
    if (action === 'report' && input && (!/^\d{1,4}$/.test(input) || Number(input) < 1)) {
      setSaid('Enter the number of minutes until arrival, or leave it blank.');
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
        ? 'This market has no approved recovery cutoff. Contact booking support.'
        : 'The booking changed or could not be updated. Review its current status.',
      async () => { await read(true); return true; },
    );
  }
  async function meetup() {
    if (!state?.meetup || busy) return;
    const seconds = traveler ? Number(serviceMinutes) * 60 : state.meetup.seconds;
    if (!seconds || !Number.isSafeInteger(seconds) || seconds <= 0 || seconds > booking.durationH * 3600) {
      setSaid('Choose a service duration that fits before the booked finish.');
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
        ? 'That duration no longer fits before the finish. Review a shorter service together.'
        : 'Meetup could not be verified. Refresh the terms and check the code.',
      async (data) => {
        if (data.code && data.expiresAt)
          setPrivateCode({ code: data.code, expiresAt: data.expiresAt, revision: state.revision });
        await read(!!data.verifiedAt);
        return !!data.verifiedAt;
      },
    );
  }
  return (
    <Section title={state?.arrivalBy || !due ? 'Find a replacement Buddy' : 'Late meetup'}>
      {!!error && <Words as="strong" accessibilityRole="alert">{error}</Words>}
      {!!said && <Words as="strong" accessibilityRole="alert">{said}</Words>}
      {unsure && <Words as="strong" accessibilityRole="alert">Rumazi did not answer, so the change may or may not have been made. {unsure === 'read' ? 'The details below were read after that. Check them before you try again.' : 'Refresh the delay details before you try again.'}</Words>}
      {state?.outcome === 'unreported' && traveler && !state.delayEta && <Words as="lead">Your Buddy has not reported a delay.</Words>}
      {state?.outcome === 'unreported' && state.delayEta && traveler && <>
        <Words as="lead">Buddy’s estimated arrival · {format(state.delayEta)}</Words>
        <Button tone="ink" label="Replace delayed Buddy" disabled={busy} onPress={() =>
          Alert.alert('Replace your Buddy?', 'This releases the current assignment. If a replacement cannot meet your return time, recovery closes and any payment goes to reconciliation.', [
            {text:'Keep my Buddy',style:'cancel'}, {text:'Find a replacement',onPress:()=>void change('elect')},
          ])} />
      </>}
      {state?.outcome === 'closing' && (
        <Words>The recovery cutoff has passed. Refresh to see closure and payment status.</Words>
      )}
      {state?.outcome === 'waiting' && (
        <>
          <Words as="lead">
            {state.eta ? 'Buddy’s estimated arrival · ' + format(state.eta) : 'Arrival time unknown'}
            {state.reportedAt ? ' · reported ' + format(state.reportedAt) : ''}
          </Words>
          <Words>
            Booked start · {format(start)} · firm finish · {format(state.finish!)}
          </Words>
          <Words>
            {state.eta ? 'At the reported arrival' : 'If you meet now'}, {Math.floor(remainingMs / 60000)}{' '}
            minutes remain for the {booking.durationH * 60}-minute service.{' '}
            {fullDurationFits ? 'The full service fits.' : 'The full service no longer fits.'}
          </Words>
          {state.withdrawn && <Words>The Buddy released this assignment before service.</Words>}
          {state.openedAt && <Words>Recovery opened · {format(state.openedAt)}</Words>}
          <Words as="strong">Recovery cutoff · {format(state.cutoff!)}</Words>
          {traveler && state.arrivalBy && <>
            <Words>How long can you wait for a Buddy to arrive? The current arrival limit is {format(state.arrivalBy)}. Confirm your choice by {format(state.cutoff!)}.</Words>
            <FieldBox label="Minutes you can wait" value={wait} onChangeText={setWait} keyboardType="number-pad"/>
            <Button label="Update arrival limit" disabled={busy || !/^\d{1,4}$/.test(wait) || Number(wait)<1 || Number(wait)>1440} onPress={()=>void act(
              ()=>setCashRescueWait(booking.id,state.generation,state.revision,Number(wait)),
              ()=>'The search changed. Review the current deadline.',
              async()=>{await read(true);return false;},
            )}/>
            <Words>Only Buddies who accept the alert appear. If the search expires, start a new booking.</Words>
          </>}
          {traveler && (
            <>
              <Button
                label={state.withdrawn ? 'Wait for revised offers' : 'Keep waiting'}
                onPress={() => {
                  setCompare(false);
                  void read();
                }}
              />
              <FieldBox
                accessibilityLabel="Minutes until required return"
                placeholder="Minutes until required return"
                value={returnMinutes}
                onChangeText={setReturnMinutes}
                keyboardType="number-pad"
              />
              <Button label="Set earlier return" disabled={busy} onPress={() => void change('shorten')} />
              <Button
                tone="ink"
                label={state.arrivalBy ? "Show responding Buddies" : "Compare revised offers"}
                onPress={() => {
                  setCompare(true);
                  void read();
                }}
              />
              {compare && state.options.length === 0 && (
                <Words>No verified revised offers are currently available.</Words>
              )}
              {compare &&
                state.options.map((o) => {
                  const civil = appointmentCivilTime(o.start, o.timeZone);
                  return (
                    <OfferRow
                      key={o.termsDigest + o.buddyId}
                      label={
                        o.name +
                        ' · ' +
                        format(o.start * 1000) +
                        ' to ' +
                        format(o.end * 1000) +
                        ' · ' +
                        (o.end - o.start) / 60 +
                        ' min · USD ' +
                        (o.totalMinor / 100).toFixed(2) +
                        ' (original USD ' +
                        booking.totalUsd.toFixed(2) +
                        ') · Review by ' +
                        format(o.reviewBy * 1000)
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
                tone="danger"
                label="Close unstarted appointment"
                disabled={busy}
                onPress={() =>
                  Alert.alert(
                    'Close this appointment?',
                    state.arrivalBy ? 'This closes the cash booking. Any reported cash transfer stays on the original receipt for review.' : 'This releases the assignment and sends any collected payment to Finance for a full refund.',
                    [
                      { text: 'Keep waiting', style: 'cancel' },
                      { text: 'Close appointment', onPress: () => void change('close') },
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
          <FieldBox
            accessibilityLabel="Minutes until arrival"
            value={minutes}
            onChangeText={setMinutes}
            keyboardType="number-pad"
            placeholder="Arrival in minutes (optional)"
          />
          {state.pilot && state.outcome==='unreported' && <Words>Enter your arrival estimate in minutes. An on-time estimate clears a previous delay.</Words>}
          <Button tone="ink" label="Report updated arrival" disabled={busy || (state.pilot===true && !minutes.trim())} onPress={() => void change('report')} />
        </>
      )}
      {!traveler && active && state?.outcome === 'waiting' && (
        <Button
          tone="danger"
          label="Release unstarted appointment"
          disabled={busy}
          onPress={() =>
            Alert.alert('Release this assignment?', 'The traveler can continue reviewing replacements.', [
              { text: 'Keep assignment', style: 'cancel' },
              { text: 'Release assignment', onPress: () => void change('withdraw') },
            ])
          }
        />
      )}
      {active &&
        state?.meetup?.available &&
        !state.withdrawn &&
        ['waiting', 'unreported'].includes(state.outcome) && (
          <Panel title="Verify meetup in person" style={{ marginHorizontal: 0, marginTop: 14 }}>
            <Button tone="paper" label={devicePrepared?'Refresh this device for meetup':'Prepare this device for meetup'} disabled={busy} onPress={()=>{
              setDevicePrepared(false);setPrivateCode(null);
              void act(
                ()=>verifyRescueMeetup(booking.id,state.generation,state.revision,1,state.meetup!.totalMinor,null,true),
                ()=>'This device could not be prepared. Both parties need a registered device.',
                async()=>{setDevicePrepared(true);return false;},
              );
            }}/>
            <Words>Both parties prepare their devices before the traveler requests a code. Switching devices requires a fresh code.</Words>
            <Words>
              The booked service was {booking.durationH * 60} minutes for USD{' '}
              {(state.meetup.totalMinor / 100).toFixed(2)}. The total stays the same if both of you agree to
              fewer minutes. Service begins when the Buddy verifies the code.
            </Words>
            {traveler ? (
              <>
                <FieldBox
                  accessibilityLabel="Agreed service minutes"
                  placeholder="Agreed service minutes"
                  value={serviceMinutes}
                  onChangeText={(v) => {
                    setServiceMinutes(v);
                    setPrivateCode(null);
                  }}
                  keyboardType="number-pad"
                />
                <Button
                  tone="ink"
                  label="Agree to duration and show private code"
                  disabled={busy}
                  onPress={() => void meetup()}
                />
                {privateCode &&
                  privateCode.revision === state.revision &&
                  Date.parse(privateCode.expiresAt) > now && (
                    <Words as="lead" style={{ fontSize: 24, lineHeight: 32, fontWeight: '800', fontVariant: ['tabular-nums'] }}>
                      Show your Buddy in person · {privateCode.code} · expires {format(privateCode.expiresAt)}
                    </Words>
                  )}
              </>
            ) : state.meetup.seconds ? (
              <>
                <Words>
                  Traveler agreed to {state.meetup.seconds / 60} minutes for USD{' '}
                  {(state.meetup.totalMinor / 100).toFixed(2)}.
                </Words>
                <FieldBox
                  label="Traveler’s meetup code"
                  value={enteredCode}
                  onChangeText={setEnteredCode}
                  autoCapitalize="characters"
                  autoCorrect={false}
                  maxLength={12}
                />
                <Button tone="ink" label="Agree and start service" disabled={busy} onPress={() => void meetup()} />
              </>
            ) : (
              <Words>
                The traveler can show a private code when you meet. Refresh to see the agreed terms.
              </Words>
            )}
          </Panel>
        )}
      {state?.meetup?.verifiedAt && (
        <Words>
          Meetup verified {format(state.meetup.verifiedAt)} · agreed service{' '}
          {(state.meetup.seconds ?? 0) / 60} minutes.
        </Words>
      )}
      {state && ['closed', 'replaced'].includes(state.outcome) && (
        <>
          <Words>
            {state.outcome === 'closed'
              ? 'This unstarted appointment was closed.'
              : 'A replacement was confirmed.'}
            {state.financeState && !(state.financeState === 'released' && paymentOpen) ? ' ' + settlement[state.financeState] : ''}
          </Words>
          {state.cashReported && state.financeState !== 'cash_review' && (
            <Words>The reported cash payment is under review separately.</Words>
          )}
          {state.reason === 'cutoff_elapsed' && (
            <Words>The recovery deadline passed before service began.</Words>
          )}
          <Words>Booking reference · {booking.id}</Words>
          {traveler && state.successor && (
            <Button
              tone="ink"
              label="View confirmed replacement"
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
              label="Request a new appointment"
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
      <Button label="Refresh delay details" disabled={busy} onPress={() => { setSaid(null); setUnsure((old) => (old === 'read' ? null : old)); void read(); }} />
    </Section>
  );
}
