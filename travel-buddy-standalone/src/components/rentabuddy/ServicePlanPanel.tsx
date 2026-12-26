import {RecurringDatesPanel} from './RecurringDatesPanel.tsx';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, Alert } from 'react-native';
import { TextBox } from '../ui/TextBox.tsx';
import { router } from 'expo-router';
import {
  bookingServicePlans,
  createServicePlan,
  decideServicePlan,
  listMyBookings,
  type BuddyBooking,
  type ServicePlan,
  type ServiceOccurrence,
} from '../../services/rentABuddy.ts';
import { noReply } from '../../services/rentABuddyBookingErrors.ts';
import { color, space, type as typography } from '../../theme/tokens.ts';
import { buddyServiceName } from '../../lib/buddyServices.ts'; import { meetingPlaceText } from '../../lib/rentBuddyPublicZones.ts';
import { appointmentDay } from '../../lib/rentBuddyAppointmentTime.ts';
import { showClock } from '../../lib/meetupTime.ts'; import { codeText, formatDateTime, formatWithCode, formatStoredDay, plainNumber, tr } from '../../i18n/index.ts'; import { commaList, factsLine } from '../../lib/factsLine.ts';

const money = (minor: number) => formatWithCode((minor / 100).toFixed(2), 'USD');
const dateTime = (value: string, zone?: string) =>
  formatDateTime(value, {
    timeZone: zone || 'UTC',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  });
function Action({
  label,
  onPress,
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{ paddingVertical: space.sm }}
    >
      <Text style={{ ...typography.bodyStrong, color: disabled ? color.ink : color.deep }}>{label}</Text>
    </Pressable>
  );
}
function Decision({
  plan,
  zone,
  run,
  busy,
}: {
  plan: ServicePlan;
  zone?: string;
  busy: boolean;
  run: (fn: () => Promise<{ ok: boolean }>) => Promise<void>;
}) {
  const [keep, setKeep] = useState<string[]>(() =>
    plan.occurrences
      .filter(
        (x) =>
          x.role !== 'outgoing' &&
          (x.servedUntil || (!x.failed && ((x.ready && !x.replaces) || x.status !== 'requested'))),
      )
      .map((x) => x.id),
  );
  const selected = plan.occurrences.filter((x) => keep.includes(x.id));
  const total = selected.reduce(
    (v, x) => v + (x.servedUntil ? (x.agreedMinor ?? 0) : x.price),
    plan.outgoingMinor ?? 0,
  );
  const original = plan.originalMinor ?? plan.occurrences
    .filter((x) => x.role !== 'incoming' && !x.replaces)
    .reduce((v, x) => v + x.price, 0);
  const handoff = plan.kind === 'handoff';
  const missing=plan.occurrences.filter(x=>x.essential && x.id===x.origin && !selected.some(k=>k.origin===x.origin));
  const unaccepted=plan.kind==='team' && selected.some(x=>x.status==='requested' && !x.roleAccepted);
  const [partial,setPartial]=useState(false);
  // The saved decision names the Buddies, so it is emptied when one of them deletes the account.
  // The newest agreement in the history is the same choice without the names.
  const decision: Omit<NonNullable<ServicePlan['decision']>, 'currency'> | null = plan.decision ?? plan.history?.at(-1) ?? null;
  const canRevise =
    plan.state === 'applied' &&
    !handoff &&
    plan.occurrences.some((x) => x.failed && decision?.selected.includes(x.id));
  const reviewing = plan.state === 'review' || canRevise;
  function toggle(date: ServiceOccurrence) {
    setPartial(false);
    setKeep((ids) => {
      if (ids.includes(date.id)) {
        const remaining = ids.filter((id) => id !== date.id);
        const original = plan.occurrences.find((row) => row.id === date.replaces);
        return original && !original.failed && original.status !== 'requested'
          ? [...remaining, original.id]
          : remaining;
      }
      const alternatives = plan.occurrences.filter(
        (row) => date.replaces && (row.id === date.replaces || row.replaces === date.replaces),
      );
      return [...ids.filter((id) => !alternatives.some((row) => row.id === id)), date.id];
    });
  }
  return (
    <View style={{ gap: space.xs }}>
      <Text style={typography.bodyStrong}>
        {factsLine(handoff ? tr('buddyHost.inServiceHandoff') : plan.kind==='team'?tr('buddyHost.teamService'):tr('buddyHost.multiDayService'), PLAN_STATE[plan.state] ?? codeText(plan.state))}
      </Text>
      {plan.occurrences.map((x) => (
        <View key={x.id}>
          <Text>
            {factsLine(tr('buddyHost.fromTo', { from: dateTime(x.start, x.zone ?? zone), to: dateTime(x.end, x.zone ?? zone) }), x.buddy || x.buddyId,
              codeText(x.service))}
          </Text>
          <Text>
            {factsLine(x.place, money(x.price),
            x.role === 'date' ? tr('buddyHost.occurrence') : x.role === 'outgoing' ? tr('buddyHost.outgoingBuddy') : tr('buddyHost.incomingBuddy'),
            x.failed
              ? x.reason === 'schedule_or_inventory_changed'
                ? tr('buddyHost.scheduleOrEligibilityChanged')
                : tr('buddyHost.unavailable')
              : x.ready
                ? tr('buddyHost.buddyAccepted')
                : codeText(x.status))}
          </Text>
          {x.settlementTerms && <View>
            <Text>{tr('buddyHost.designatedTipFor', { buddy: x.buddy || x.buddyId, money: money(x.settlementTerms.tipMinor) })}</Text>
            {x.settlementTerms.milestones.map(m => <Text key={m.id}>{factsLine(m.label, money(m.amountMinor))}</Text>)}
          </View>}
          {x.replaces && <Text>{tr('buddyHost.replacementOfferOccurrence')}</Text>}
          {x.servedUntil && (
            <Text>
              {x.agreedMinor != null ? tr('buddyHost.served', { dateTime: dateTime(x.servedFrom!, x.zone ?? zone), dateTime2: dateTime(x.servedUntil, x.zone ?? zone), money: money(x.agreedMinor) }) : tr('buddyHost.servedAmountPendingFinanceReview', { dateTime: dateTime(x.servedFrom!, x.zone ?? zone), dateTime2: dateTime(x.servedUntil, x.zone ?? zone) })
}
            </Text>
          )}
          {x.teamRole && <Text>{factsLine(codeText(x.teamRole), x.essential?tr('common.required'):tr('common.optional'), plan.kind==='team' && (x.roleAccepted?tr('buddyHost.roleAccepted'):tr('buddyHost.roleAcceptancePending')))}</Text>}
          {plan.kind==='team' && x.mine && !x.roleAccepted && x.status==='requested' && reviewing &&
            <Action label={tr('buddyHost.acceptRole', { teamRole: codeText(x.teamRole ?? '') })} disabled={busy} onPress={()=>void run(()=>decideServicePlan(plan,'acceptTeamRole',undefined,undefined,undefined,x.id))}/>}
          {x.financeHold && <Text>{tr('buddyHost.settlementOnHold')}</Text>}
          {reviewing && plan.traveler && !handoff && x.ready && (
            <Action
              label={tr(keep.includes(x.id) ? 'buddyHost.removeDate' : 'buddyHost.includeDate', { date: formatStoredDay(x.date) })}
              disabled={busy}
              onPress={() => toggle(x)}
            />
          )}
        </View>
      ))}
      {handoff && (
        <Text>
          {tr('buddyHost.agreedAmountOutgoingServiceIncoming', { money: money(plan.outgoingMinor!) })
}
        </Text>
      )}
      {plan.traveler && reviewing && (
        <>
          <Text>
            {tr('buddyHost.originalSelectedKnownTotal', { money: money(original), money2: money(total) })}
          </Text>
          {missing.length>0 && <>
            <Text>{tr('buddyHost.missingRequiredService', { missing: commaList(missing.map(x=>formatStoredDay(x.date)+' '+codeText(x.teamRole ?? ''))) })}</Text>
            <Action label={partial?tr('buddyHost.withdrawPartialPlanConsent'):tr('buddyHost.agreeOmitTheseRequirements', { money: money(total) })} onPress={()=>setPartial(!partial)}/>
          </>}
          <Action
            label={handoff ? tr('buddyHost.approveHandoffTerms')  : tr('buddyHost.confirmSelectedDatesTotal')}
            disabled={busy || !keep.length || unaccepted || (missing.length>0 && !partial) || (handoff && !plan.outgoingAgreed)}
            onPress={() => void run(() => partial ? decideServicePlan(plan,'confirm',keep,total,true) : decideServicePlan(plan,'confirm',keep,total))}
          />
        </>
      )}
      {plan.traveler && ['review', 'reserved'].includes(plan.state) && (
        <Action
          label={tr('buddyHost.declineProposedPlan')}
          disabled={busy}
          onPress={() =>
            Alert.alert(
              tr('buddyHost.declineThisPlan'),
              tr('buddyHost.unstartedProposalsWillCloseExisting'),
              [
                { text: tr('buddyHost.keepReviewing') },
                { text: tr('buddyHost.declinePlan'), onPress: () => void run(() => decideServicePlan(plan, 'discard')) },
              ],
            )
          }
        />
      )}
      {!plan.traveler &&
        handoff &&
        plan.state === 'review' &&
        plan.occurrences.some((x) => x.mine && x.role === 'outgoing') &&
        !plan.outgoingAgreed && (
          <Action
            label={tr('buddyHost.agreeOutgoingSegmentAmount')}
            disabled={busy}
            onPress={() => void run(() => decideServicePlan(plan, 'agreeOutgoing'))}
          />
        )}
      {!plan.traveler &&
        handoff &&
        plan.state === 'review' &&
        plan.occurrences.some((x) => x.mine && x.role === 'incoming' && !x.ready) && (
          <Action
            label={tr('buddyHost.acceptRemainingServicePrice')}
            disabled={busy}
            onPress={() => void run(() => decideServicePlan(plan, 'acceptRemainder'))}
          />
        )}
      {handoff && plan.state === 'reserved' && plan.traveler && (
        <Action
          label={tr('buddyHost.openIncomingBookingMeetup')}
          onPress={() =>
            router.push({
              pathname: '/(rent-a-buddy)/booking/[id]',
              params: { id: plan.occurrences.find((x) => x.role === 'incoming')!.id },
            })
          }
        />
      )}
      {plan.traveler &&
        plan.history?.slice(0, -1).map((h) => (
          <Text key={h.recordedAt}>
            {tr('buddyHost.earlierAgreementDates', { count: h.selected.length, money: money(h.totalMinor) })}
          </Text>
        ))}
      {decision && (
        <Text>
          {decision.pendingSettlement?.length ? tr('buddyHost.acceptedPlanKnownAdditionalSettlement', { money: money(decision.totalMinor), id: plan.id }) : tr('buddyHost.acceptedPlanReference', { money: money(decision.totalMinor), id: plan.id })

}
        </Text>
      )}
    </View>
  );
}

export function ServicePlanPanel({
  booking,
  reload,
  onManaged,
}: {
  booking: BuddyBooking;
  reload: () => Promise<unknown>;
  onManaged?: (id: string | null) => void;
}) {
  const [plans, setPlans] = useState<ServicePlan[]>([]),
    [choices, setChoices] = useState<BuddyBooking[] | null>(null);
  const [kind, setKind] = useState<ServicePlan['kind']>('series'),
    [picked, setPicked] = useState<string[]>([]),
    [share, setShare] = useState('');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [recurring,setRecurring]=useState(false);
  const [roles,setRoles]=useState<Record<string,{name:string;essential:boolean}>>({});
  const lock = useRef(false),
    seq = useRef(0);
  const read = useCallback(async () => {
    const n = ++seq.current;
    const r = await bookingServicePlans(booking.id);
    if (n !== seq.current) return false;
    if (r.ok) {
      setPlans(r.data);
      setError('');
      onManaged?.(
        r.data.some(
          (p) =>
            p.state !== 'void' && p.occurrences.some((x) => x.id === booking.id && x.role !== 'outgoing'),
        )
          ? booking.id
          : null,
      );
    } else setError(tr('buddyHost.servicePlansCouldNotLoaded'));
    return r.ok;
  }, [booking.id, onManaged]);
  useEffect(() => {
    void read();
    return () => {
      seq.current++;
    };
  }, [read]);
  async function run(fn: () => Promise<{ ok: boolean }>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const r = await fn();
      const current = await read();
      if (r.ok) {
        setChoices(null);
        if (!current) setError(tr('buddyHost.yourChoiceSavedButCurrentPlanCould'));
      } else if (noReply(r)) setError(current ? tr('buddyHost.portavaDidNotAnswerSoChoiceMay') : tr('buddyHost.portavaDidNotAnswerSoChoiceMay2'));
      else setError(tr('buddyHost.thePlanCouldNotAppliedReviewCurrent'));
      if (r.ok || noReply(r)) void reload(); // not waited for: these buttons do not depend on the booking page
    } catch {
      setError(tr('buddyHost.couldNotUpdateServicePlanRefreshCheck'));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function choose(mode: ServicePlan['kind'],expand=false) {
    setRecurring(expand);
    setKind(mode);
    setRoles({});
    setPicked([]);
    setShare('');
    setChoices(null);
    setError('');
    const result = await listMyBookings();
    if (!result.ok) {
      setError(tr('buddyHost.couldNotLoadOtherBookings'));
      return;
    }
    setChoices(
      result.data.bookings.filter(
        (b) =>
          b.id !== booking.id &&
          b.quoteVersion &&
          b.travelerId === booking.travelerId &&
          b.tripId === booking.tripId &&
          b.city === booking.city &&
          b.groupSize === booking.groupSize &&
          (mode !== 'handoff'
            ? (mode==='team'? b.status==='requested' && booking.status==='requested' : b.bookingDate !== booking.bookingDate)
            : b.status === 'requested' &&
              !b.buddyAccepted &&
              b.buddyId !== booking.buddyId &&
              b.category === booking.category &&
              Date.parse(b.startsAt!) > Date.now() &&
              Date.parse(b.startsAt!) + b.durationH * 3600000 <=
                Date.parse(booking.startsAt!) + booking.durationH * 3600000),
      ),
    );
  }
  const typed = plainNumber(share, 2), retained = /^\d+(\.\d{1,2})?$/.test(typed) ? Math.round(Number(typed) * 100) : null;
  return (
    <View style={{ paddingHorizontal: space.lg, gap: space.xs }}>
      {plans.map((plan) => (
        <Decision key={plan.id + plan.token} plan={plan} zone={booking.timeZone} run={run} busy={busy} />
      ))}
      {booking.viewerIsTraveler && booking.status==='requested' && !plans.some(p=>p.kind==='team'||p.kind==='series') &&
        <Action label={tr('buddyHost.planATeamService')} onPress={()=>void choose('team')}/>}
      {booking.viewerIsTraveler && !plans.some((p) => p.kind === 'series') && (
        <Action label={tr('buddyHost.reviewMultipleBookingDates')} onPress={() => void choose('series')} />
      )}
      {booking.viewerIsTraveler &&
        booking.status === 'in_progress' &&
        !plans.some((p) => p.kind === 'handoff' && ['reserved', 'review'].includes(p.state)) && (
          <Action label={tr('buddyHost.arrangeABuddyHandoff')} onPress={() => void choose('handoff')} />
        )}
      {choices !== null && (
        <>
          {kind==='series' && <Action label={recurring?tr('buddyHost.chooseDatesIndividually'):tr('buddyHost.expandARecurringSchedule')} onPress={()=>setRecurring(v=>!v)}/>}
          {kind==='series' && recurring && <Action label={tr('buddyHost.refreshDatedOffers')} onPress={()=>void choose('series',true)}/>}
          {kind==='series' && recurring && <RecurringDatesPanel anchor={booking} choices={choices}
            onSelect={ids=>{setPicked(ids);setRecurring(false);}}/>}
          {choices.length === 0 && (
            <Text>
              {kind === 'handoff'
                ? tr('buddyHost.requestNewExactOfferFromIncomingBuddy')
                : tr('buddyHost.requestExactOffersDatesWantReviewTogether')}
            </Text>
          )}
          {choices.length === 0 && (
            <Action
              label={tr('buddyHost.findABuddy')}
              onPress={() =>
                router.push({
                  pathname: '/(rent-a-buddy)/search',
                  params: { city: booking.city, tripId: booking.tripId ?? undefined },
                })
              }
            />
          )}
          {choices.map((b) => (
            <Action
              key={b.id}
              label={factsLine(picked.includes(b.id) ? tr('common.selected') : tr('common.select'), `${appointmentDay(b.bookingDate)} ${b.startTime ? showClock(b.startTime, 'numeric') : ''}`.trim(), buddyServiceName(b.category), money(b.totalMinor ?? Math.round(b.totalUsd * 100)))}
              onPress={() =>
                setPicked((ids) =>
                  ids.includes(b.id)
                    ? ids.filter((x) => x !== b.id)
                    : kind === 'handoff'
                      ? [b.id]
                      : [...ids, b.id],
                )
              }
            />
          ))}
          {kind!=='handoff' && picked.length>0 && [booking,...choices.filter(b=>picked.includes(b.id))].map(b=>{
            const position=roles[b.id]??{name:b.category,essential:true}, service=buddyServiceName(b.category), day=appointmentDay(b.bookingDate); // the role is stored as the code until the traveler writes another one
            return <View key={b.id}><Text>{factsLine(day, service, b.meetingPlace && meetingPlaceText(b.meetingPlace))}</Text>
              <TextBox accessibilityLabel={tr('buddyHost.serviceRoleFor', { service, day })} maxLength={80} value={position.name===b.category?service:position.name} onChangeText={shown=>setRoles(r=>({...r,[b.id]:{...position,name:shown===service?b.category:shown}}))}/>
              <Action label={position.essential?tr('buddyHost.requiredMakeOptional'):tr('buddyHost.optionalMakeRequired')} onPress={()=>setRoles(r=>({...r,[b.id]:{...position,essential:!position.essential}}))}/>
            </View>;
          })}
          {kind === 'handoff' && choices.length > 0 && (
            <TextBox
              accessibilityLabel={tr('buddyHost.amountOutgoingServiceUsd')}
              placeholder={tr('buddyHost.outgoingServiceAmountUsd')}
              keyboardType="decimal-pad"
              value={share}
              onChangeText={setShare}
            />
          )}
          {picked.length > 0 && (
            <Action
              label={tr('buddyHost.preparePlanForReview')}
              disabled={
                busy ||
                (kind === 'handoff' &&
                  (retained === null || retained > (booking.totalMinor ?? booking.totalUsd * 100)))
              }
              onPress={() =>
                void run(() =>
                  createServicePlan(kind, booking.id, picked, kind === 'handoff' ? retained : null,kind==='handoff'?undefined:
                    Object.fromEntries([booking,...choices.filter(b=>picked.includes(b.id))].map(b=>[b.id,roles[b.id]??{name:b.category,essential:true}]))),
                )
              }
            />
          )}
        </>
      )}
      {!!error && <Text accessibilityRole="alert">{error}</Text>}
      {(plans.length > 0 || !!error) && (
        <Action label={tr('buddyHost.refreshServicePlan')} disabled={busy} onPress={() => void read()} />
      )}
    </View>
  );
}

const PLAN_STATE: Record<string, string> = {
  review: tr('buddyHost.planInReview'), reserved: tr('buddyHost.planReserved'), applied: tr('buddyHost.planApplied'), void: tr('buddyHost.planVoid'),
};
