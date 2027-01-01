import {RecurringDatesPanel} from './RecurringDatesPanel.tsx';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';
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
import { brand, corner } from '../../theme/brand.ts';
import { SettingsButton } from '../settings/SettingsUI.tsx';
import { FieldBox } from './BookingForm.tsx';
import { OfferRow, PAD, Panel, Words } from './BookingKit.tsx';
import { buddyServiceName } from '../../lib/buddyServices.ts';
import { formatISODay } from '../../lib/dateTime/formatters.ts';
import { showClock } from '../../lib/meetupTime.ts'; import { typedToMinor } from '../../lib/currencyDigits.ts';

const money = (minor: number) => 'USD ' + (minor / 100).toFixed(2);
const dateTime = (value: string, zone?: string) =>
  new Date(value).toLocaleString(undefined, {
    timeZone: zone || 'UTC',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  });
const Action = SettingsButton;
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
    <Panel style={styles.plan} title={`${handoff ? 'In-service handoff' : plan.kind==='team'?'Team service':'Multi-day service'} · ${plan.state}`}>
      {plan.occurrences.map((x) => (
        <View key={x.id} style={styles.date}>
          <Words as="strong">
            {dateTime(x.start, x.zone ?? zone)} to {dateTime(x.end, x.zone ?? zone)} · {x.buddy || x.buddyId} ·{' '}
            {x.service}
          </Words>
          <Words>
            {x.place} · {money(x.price)} ·{' '}
            {x.role === 'date' ? 'Occurrence' : x.role === 'outgoing' ? 'Outgoing Buddy' : 'Incoming Buddy'} ·{' '}
            {x.failed
              ? x.reason === 'schedule_or_inventory_changed'
                ? 'Schedule or eligibility changed'
                : 'Unavailable'
              : x.ready
                ? 'Buddy accepted'
                : x.status.replaceAll('_', ' ')}
          </Words>
          {x.settlementTerms && <View>
            <Words>Designated tip for {x.buddy || x.buddyId} · {money(x.settlementTerms.tipMinor)}</Words>
            {x.settlementTerms.milestones.map(m => <Words key={m.id}>{m.label} · {money(m.amountMinor)}</Words>)}
          </View>}
          {x.replaces && <Words>Replacement offer for this occurrence</Words>}
          {x.servedUntil && (
            <Words>
              Served {dateTime(x.servedFrom!, x.zone ?? zone)} to {dateTime(x.servedUntil, x.zone ?? zone)}
              {x.agreedMinor != null ? ' · ' + money(x.agreedMinor) : ' · Amount pending Finance review'}
            </Words>
          )}
          {x.teamRole && <Words>{x.teamRole} · {x.essential?'Required':'Optional'}{plan.kind==='team'?(x.roleAccepted?' · Role accepted':' · Role acceptance pending'):''}</Words>}
          {plan.kind==='team' && x.mine && !x.roleAccepted && x.status==='requested' && reviewing &&
            <Action tone="ink" label={'Accept role · '+x.teamRole} disabled={busy} onPress={()=>void run(()=>decideServicePlan(plan,'acceptTeamRole',undefined,undefined,undefined,x.id))}/>}
          {x.financeHold && <Words as="strong">Settlement on hold</Words>}
          {reviewing && plan.traveler && !handoff && x.ready && (
            <Action
              tone="quiet"
              label={(keep.includes(x.id) ? 'Remove ' : 'Include ') + x.date}
              disabled={busy}
              onPress={() => toggle(x)}
            />
          )}
        </View>
      ))}
      {handoff && (
        <Words>
          Agreed amount for outgoing service · {money(plan.outgoingMinor!)}. The incoming Buddy starts after a
          new in-person verification.
        </Words>
      )}
      {plan.traveler && reviewing && (
        <>
          <Words as="lead">
            Original {money(original)} · selected known total {money(total)}
          </Words>
          {missing.length>0 && <>
            <Words as="strong">Missing required service · {missing.map(x=>x.date+' '+x.teamRole).join(', ')}</Words>
            <Action tone="paper" label={partial?'Withdraw partial-plan consent':'Agree to omit these requirements at '+money(total)} onPress={()=>setPartial(!partial)}/>
          </>}
          <Action
            tone="ink"
            label={handoff ? 'Approve handoff terms'  : 'Confirm selected dates and total'}
            disabled={busy || !keep.length || unaccepted || (missing.length>0 && !partial) || (handoff && !plan.outgoingAgreed)}
            onPress={() => void run(() => partial ? decideServicePlan(plan,'confirm',keep,total,true) : decideServicePlan(plan,'confirm',keep,total))}
          />
        </>
      )}
      {plan.traveler && ['review', 'reserved'].includes(plan.state) && (
        <Action
          tone="danger"
          label="Decline proposed plan"
          disabled={busy}
          onPress={() =>
            Alert.alert(
              'Decline this plan?',
              'Unstarted proposals will close. Existing service and previously booked dates stay on your itinerary.',
              [
                { text: 'Keep reviewing' },
                { text: 'Decline plan', onPress: () => void run(() => decideServicePlan(plan, 'discard')) },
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
            tone="ink"
            label="Agree to outgoing segment and amount"
            disabled={busy}
            onPress={() => void run(() => decideServicePlan(plan, 'agreeOutgoing'))}
          />
        )}
      {!plan.traveler &&
        handoff &&
        plan.state === 'review' &&
        plan.occurrences.some((x) => x.mine && x.role === 'incoming' && !x.ready) && (
          <Action
            tone="ink"
            label="Accept remaining service and price"
            disabled={busy}
            onPress={() => void run(() => decideServicePlan(plan, 'acceptRemainder'))}
          />
        )}
      {handoff && plan.state === 'reserved' && plan.traveler && (
        <Action
          tone="ink"
          label="Open incoming booking for meetup"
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
          <Words key={h.recordedAt}>
            Earlier agreement · {h.selected.length} dates · {money(h.totalMinor)}
          </Words>
        ))}
      {decision && (
        <Words>
          Accepted plan · {money(decision.totalMinor)}
          {decision.pendingSettlement?.length ? ' known, additional settlement pending' : ''} · reference{' '}
          {plan.id}
        </Words>
      )}
    </Panel>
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
    } else setError('Service plans could not be loaded.');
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
        if (!current) setError('Your choice was saved, but the current plan could not be loaded. Refresh it to see it.');
      } else if (noReply(r)) setError('Rumazi did not answer, so your choice may or may not have been saved. ' + (current ? 'The plan above is the current one.' : 'Refresh the plan to see it.'));
      else setError('The plan could not be applied. Review the current dates, terms and consent.');
      if (r.ok || noReply(r)) void reload(); // not waited for: these buttons do not depend on the booking page
    } catch {
      setError('Could not update the service plan. Refresh to check its status.');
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
      setError('Could not load your other bookings.');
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
  const retained = typedToMinor(share, 'USD');
  return (
    <View style={plans.length > 0 || booking.viewerIsTraveler || error ? styles.panel : undefined}>
      {plans.map((plan) => (
        <Decision key={plan.id + plan.token} plan={plan} zone={booking.timeZone} run={run} busy={busy} />
      ))}
      {booking.viewerIsTraveler && booking.status==='requested' && !plans.some(p=>p.kind==='team'||p.kind==='series') &&
        <Action label="Plan a team service" onPress={()=>void choose('team')}/>}
      {booking.viewerIsTraveler && !plans.some((p) => p.kind === 'series') && (
        <Action label="Review multiple booking dates" onPress={() => void choose('series')} />
      )}
      {booking.viewerIsTraveler &&
        booking.status === 'in_progress' &&
        !plans.some((p) => p.kind === 'handoff' && ['reserved', 'review'].includes(p.state)) && (
          <Action label="Arrange a Buddy handoff" onPress={() => void choose('handoff')} />
        )}
      {choices !== null && (
        <>
          {kind==='series' && <Action label={recurring?'Choose dates individually':'Expand a recurring schedule'} onPress={()=>setRecurring(v=>!v)}/>}
          {kind==='series' && recurring && <Action label="Refresh dated offers" onPress={()=>void choose('series',true)}/>}
          {kind==='series' && recurring && <RecurringDatesPanel anchor={booking} choices={choices}
            onSelect={ids=>{setPicked(ids);setRecurring(false);}}/>}
          {choices.length === 0 && (
            <Words>
              {kind === 'handoff'
                ? 'Request a new exact offer from the incoming Buddy for the remaining time.'
                : 'Request exact offers for the dates you want to review together.'}
            </Words>
          )}
          {choices.length === 0 && (
            <Action
              label="Find a Buddy"
              onPress={() =>
                router.push({
                  pathname: '/(rent-a-buddy)/search',
                  params: { city: booking.city, tripId: booking.tripId ?? undefined },
                })
              }
            />
          )}
          {choices.map((b) => (
            <OfferRow
              key={b.id}
              chosen={picked.includes(b.id)}
              label={`${picked.includes(b.id) ? 'Selected' : 'Select'} · ${formatISODay(b.bookingDate, 'en-US', { weekday: 'short', month: 'short', day: 'numeric' })} ${b.startTime ? showClock(b.startTime, 'numeric') : ''} · ${buddyServiceName(b.category)} · ${money(b.totalMinor ?? Math.round(b.totalUsd * 100))}`}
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
            const position=roles[b.id]??{name:b.category,essential:true};
            return <View key={b.id} style={styles.role}><Words as="strong">{formatISODay(b.bookingDate, 'en-US', { weekday: 'short', month: 'short', day: 'numeric' })} · {buddyServiceName(b.category)} · {b.meetingPlace}</Words>
              <FieldBox accessibilityLabel={'Service role for '+b.id} maxLength={80} value={position.name} onChangeText={name=>setRoles(r=>({...r,[b.id]:{...position,name}}))}/>
              <Action label={position.essential?'Required · make optional':'Optional · make required'} onPress={()=>setRoles(r=>({...r,[b.id]:{...position,essential:!position.essential}}))}/>
            </View>;
          })}
          {kind === 'handoff' && choices.length > 0 && (
            <FieldBox
              accessibilityLabel="Amount for outgoing service in USD"
              placeholder="Outgoing service amount in USD"
              keyboardType="decimal-pad"
              value={share}
              onChangeText={setShare}
            />
          )}
          {picked.length > 0 && (
            <Action
              tone="ink"
              label="Prepare plan for review"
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
      {!!error && <Words as="strong" accessibilityRole="alert">{error}</Words>}
      {(plans.length > 0 || !!error) && (
        <Action label="Refresh service plan" disabled={busy} onPress={() => void read()} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { paddingHorizontal: PAD, marginTop: 28, gap: 12 },
  plan: { marginHorizontal: 0, marginTop: 0 },
  date: { gap: 6, borderRadius: corner.ticket, padding: 16, backgroundColor: brand.paper },
  role: { gap: 8 },
});
