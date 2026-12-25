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
        {handoff ? 'In-service handoff' : plan.kind==='team'?'Team service':'Multi-day service'} · {plan.state}
      </Text>
      {plan.occurrences.map((x) => (
        <View key={x.id}>
          <Text>
            {dateTime(x.start, x.zone ?? zone)} – {dateTime(x.end, x.zone ?? zone)} · {x.buddy || x.buddyId} ·{' '}
            {x.service}
          </Text>
          <Text>
            {x.place} · {money(x.price)} ·{' '}
            {x.role === 'date' ? 'Occurrence' : x.role === 'outgoing' ? 'Outgoing Buddy' : 'Incoming Buddy'} ·{' '}
            {x.failed
              ? x.reason === 'schedule_or_inventory_changed'
                ? 'Schedule or eligibility changed'
                : 'Unavailable'
              : x.ready
                ? 'Buddy accepted'
                : x.status.replaceAll('_', ' ')}
          </Text>
          {x.settlementTerms && <View>
            <Text>Designated tip for {x.buddy || x.buddyId} · {money(x.settlementTerms.tipMinor)}</Text>
            {x.settlementTerms.milestones.map(m => <Text key={m.id}>{m.label} · {money(m.amountMinor)}</Text>)}
          </View>}
          {x.replaces && <Text>Replacement offer for this occurrence</Text>}
          {x.servedUntil && (
            <Text>
              Served {dateTime(x.servedFrom!, x.zone ?? zone)} – {dateTime(x.servedUntil, x.zone ?? zone)}
              {x.agreedMinor != null ? ' · ' + money(x.agreedMinor) : ' · Amount pending Finance review'}
            </Text>
          )}
          {x.teamRole && <Text>{x.teamRole} · {x.essential?'Required':'Optional'}{plan.kind==='team'?(x.roleAccepted?' · Role accepted':' · Role acceptance pending'):''}</Text>}
          {plan.kind==='team' && x.mine && !x.roleAccepted && x.status==='requested' && reviewing &&
            <Action label={'Accept role · '+x.teamRole} disabled={busy} onPress={()=>void run(()=>decideServicePlan(plan,'acceptTeamRole',undefined,undefined,undefined,x.id))}/>}
          {x.financeHold && <Text>Settlement on hold</Text>}
          {reviewing && plan.traveler && !handoff && x.ready && (
            <Action
              label={(keep.includes(x.id) ? 'Remove ' : 'Include ') + x.date}
              disabled={busy}
              onPress={() => toggle(x)}
            />
          )}
        </View>
      ))}
      {handoff && (
        <Text>
          Agreed amount for outgoing service · {money(plan.outgoingMinor!)}. The incoming Buddy starts after a
          new in-person verification.
        </Text>
      )}
      {plan.traveler && reviewing && (
        <>
          <Text>
            Original {money(original)} · selected known total {money(total)}
          </Text>
          {missing.length>0 && <>
            <Text>Missing required service · {missing.map(x=>x.date+' '+x.teamRole).join(', ')}</Text>
            <Action label={partial?'Withdraw partial-plan consent':'Agree to omit these requirements at '+money(total)} onPress={()=>setPartial(!partial)}/>
          </>}
          <Action
            label={handoff ? 'Approve handoff terms'  : 'Confirm selected dates and total'}
            disabled={busy || !keep.length || unaccepted || (missing.length>0 && !partial) || (handoff && !plan.outgoingAgreed)}
            onPress={() => void run(() => partial ? decideServicePlan(plan,'confirm',keep,total,true) : decideServicePlan(plan,'confirm',keep,total))}
          />
        </>
      )}
      {plan.traveler && ['review', 'reserved'].includes(plan.state) && (
        <Action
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
            label="Accept remaining service and price"
            disabled={busy}
            onPress={() => void run(() => decideServicePlan(plan, 'acceptRemainder'))}
          />
        )}
      {handoff && plan.state === 'reserved' && plan.traveler && (
        <Action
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
          <Text key={h.recordedAt}>
            Earlier agreement · {h.selected.length} dates · {money(h.totalMinor)}
          </Text>
        ))}
      {decision && (
        <Text>
          Accepted plan · {money(decision.totalMinor)}
          {decision.pendingSettlement?.length ? ' known, additional settlement pending' : ''} · reference{' '}
          {plan.id}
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
      } else if (noReply(r)) setError('Portava did not answer, so your choice may or may not have been saved. ' + (current ? 'The plan above is the current one.' : 'Refresh the plan to see it.'));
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
    <View style={{ paddingHorizontal: space.lg, gap: space.xs }}>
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
            <Text>
              {kind === 'handoff'
                ? 'Request a new exact offer from the incoming Buddy for the remaining time.'
                : 'Request exact offers for the dates you want to review together.'}
            </Text>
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
            <Action
              key={b.id}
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
            return <View key={b.id}><Text>{formatISODay(b.bookingDate, 'en-US', { weekday: 'short', month: 'short', day: 'numeric' })} · {buddyServiceName(b.category)} · {b.meetingPlace}</Text>
              <TextBox accessibilityLabel={'Service role for '+b.id} maxLength={80} value={position.name} onChangeText={name=>setRoles(r=>({...r,[b.id]:{...position,name}}))}/>
              <Action label={position.essential?'Required · make optional':'Optional · make required'} onPress={()=>setRoles(r=>({...r,[b.id]:{...position,essential:!position.essential}}))}/>
            </View>;
          })}
          {kind === 'handoff' && choices.length > 0 && (
            <TextBox
              accessibilityLabel="Amount for outgoing service in USD"
              placeholder="Outgoing service amount in USD"
              keyboardType="decimal-pad"
              value={share}
              onChangeText={setShare}
            />
          )}
          {picked.length > 0 && (
            <Action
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
      {!!error && <Text accessibilityRole="alert">{error}</Text>}
      {(plans.length > 0 || !!error) && (
        <Action label="Refresh service plan" disabled={busy} onPress={() => void read()} />
      )}
    </View>
  );
}
