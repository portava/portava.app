import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Text, View, TextInput, Pressable, Switch } from 'react-native'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { uuid } from 'expo-modules-core';
import { cashRescueAlerts, type CashRescueAlert, rabProduct } from '../../src/services/rentABuddy'; import { isTemporaryFailure } from '../../src/lib/refreshFailure'; import { bookingErrorCopy, noReply, REPEAT_IS_SAFE } from '../../src/services/rentABuddyBookingErrors';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey';
import { ProductTerms } from '../../src/components/rentabuddy/ProductTerms';
import { color, space, radius } from '../../src/theme/tokens'; import { errorCopy } from '../../src/lib/errorCopy';
import { clockTime, dayTime } from '../../src/lib/dateTime/dayTime.ts';
import { DollarsInput, WhenInput } from '../../src/features/trips/shared/PlainInputs.tsx';
import { SmallButton } from '../../src/components/ui/SmallButton.tsx';
import { buddyServiceName } from '../../src/lib/buddyServices.ts';
import { formatISODay } from '../../src/lib/dateTime/formatters.ts';
import { zoneWords } from '../../src/lib/meetupTime.ts';
import { BuddyPageHeader } from '../../src/components/rentabuddy/BuddyPageHeader.tsx';
import { countOf, lengthWords } from '../../src/features/trips/shared/tripWords.ts';

/** Where an introduction stands. The server sends only its name for it. */
const INTRO_STATE: Record<string, string> = {
  suggested: 'Suggested', requested: 'Waiting for an answer', declined: 'Declined',
  withdrawn: 'Withdrawn', introduced: 'Introduced',
};
const BLOCKS: Record<string, string> = { morning: 'Morning', afternoon: 'Afternoon', evening: 'Evening', latenight: 'Late night' };
type Row = Record<string, any>;
/** A change that got no answer: it may have been made. */
class Unanswered extends Error {}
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
      disabled={disabled}
      onPress={onPress}
      style={{
        padding: space.md,
        opacity: disabled ? 0.5 : 1,
        backgroundColor: color.paper,
        borderRadius: radius.md,
        borderWidth: 1,
        borderColor: color.mute,
      }}
    >
      <Text style={{ fontWeight: '600', color: color.deep }}>{label}</Text>
    </Pressable>
  );
}
function RescueAlerts() {
  return <ScopedRescueAlerts key={usePrivateSurfaceKey()}/>;
}
function ScopedRescueAlerts() {
  const [rows,setRows]=useState<CashRescueAlert[]>([]);
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  const seq=useRef(0);
  const read=useCallback(async(response?:{offer:string;proof:string;accept:boolean})=>{
    const current=++seq.current;
    setBusy(true);
    try {
      const result=await cashRescueAlerts(response);
      if(current!==seq.current)return;
      if(response&&noReply(result)){
        const now=await cashRescueAlerts(); // the reply may have been saved: read, never sent again by itself
        if(current!==seq.current)return;
        if(now.ok)setRows(now.data.alerts);
        setError('Portava did not answer. '+(now.ok?'The requests below show whether your reply was saved.':'Your reply may or may not have been saved. Refresh before you press again.'));
        return;
      }
      const kept=!response&&isTemporaryFailure(result); // a poll that got no answer says nothing about the open requests
      setRows(old=>result.ok?result.data.alerts:kept?old.filter(r=>Date.parse(r.expires)>Date.now()):[]);
      setError(result.ok?'':kept?'Could not refresh. These are the last requests that loaded.':'Refresh to see current replacement requests.');
    }finally{if(current===seq.current)setBusy(false);}
  },[]);
  useEffect(()=>{void read();const timer=setInterval(()=>void read(),30000);return()=>{clearInterval(timer);seq.current++;};},[read]);
  return <View><Action label="Refresh replacement alerts" disabled={busy} onPress={()=>void read()}/>
    {!!error && <Text>{error}</Text>}
    {rows.map(r=><View key={r.proof}><Text>{r.service} · {r.market} · {r.meeting} · Party of {r.party} · {dayTime(r.start)} – {clockTime(r.end)} · Cash USD {(r.price/100).toFixed(2)} · Respond by {clockTime(r.expires)}</Text>
      <Action label={r.responded?'Withdraw availability':'Accept this replacement alert'} disabled={busy} onPress={()=>void read({offer:r.offer,proof:r.proof,accept:!r.responded})}/></View>)}</View>;
}
function Field({ label, value, onChange }: { label: string; value: string; onChange: (s: string) => void }) {
  return (
    <View>
      <Text style={{ color: color.ink, fontWeight: '600' }}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChange}
        multiline
        style={{ borderBottomWidth: 1, borderColor: color.mute, color: color.ink, padding: space.sm }}
      />
    </View>
  );
}
function Toggle({
  label,
  value,
  onChange,
}: {
  label: string;
  value: boolean;
  onChange: (s: boolean) => void;
}) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
      <Text>{label}</Text>
      <Switch accessibilityLabel={label} value={value} onValueChange={onChange} />
    </View>
  );
}
const titles: Record<string, string> = {
  studio: 'Experience Studio',
  radar: 'Nearby request Radar',
  insights: 'Private provider insights',
  staffing: 'Demand and staffing',
  moderation: 'Studio moderation',
  gaps: 'A Buddy for free time on a trip',
  introductions: 'Next-city introductions',
  feedback: 'Outing feedback',
  trials: 'Pilot outcomes',
};
const studioFields = {
  title: 'Experience name',
  audience: 'Who it suits',
  market: 'Market city',
  service: 'Service category',
  hours: 'Duration (hours)',
  feeMinor: 'Fixed fee (USD)',
  capacity: 'Maximum participants',
  itinerary: 'Itinerary, one stop per line',
  meeting: 'Public meeting options',
  includes: 'Included expenses, one per line',
  excludes: 'Excluded expenses, one per line',
  addons: 'Optional add-ons and prices, one per line',
  transport: 'Transport',
  accessibility: 'Accessibility',
  fallback: 'Weather fallback',
};
const gapFields = {
  city: 'Market city',
  service: 'Service category',
  startArea: 'Public start area',
  finishArea: 'Public return area',
  goal: 'What you want to do',
  budgetMinor: 'Total budget (USD)',
  language: 'Language',
  party: 'Participants',
  minutes: 'Outing duration (minutes)',
  transport: 'Transport needs',
  accessibility: 'Accessibility needs',
  zone: 'Local time zone',
};
/** The area comes with the chosen window; nobody types coordinates. */
const gapValues = { ...gapFields, areaLat: '', areaLng: '' };
const monthName = (month: string) => {
  const d = new Date(month + 'T12:00:00Z');
  return Number.isNaN(d.getTime()) ? month : d.toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
};
const monthBy = (month: string, step: number) => {
  const d = new Date(month + 'T12:00:00Z');
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + step, 1)).toISOString().slice(0, 10);
};
const ANSWERS: Record<string, string> = { yes: 'Yes', no: 'No', skipped: 'I would rather not say', unknown: 'I do not know' };
const previousMonth = () => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)).toISOString().slice(0, 10);
};
/** The stored Radar settings as the form holds them. */
const radarForm = (p: Row): Row => ({
  enabled: p.enabled,
  notify: p.notify,
  services: p.services,
  radiusKm: String(p.radius_km),
  dailyLimit: String(p.daily_limit),
  opens: p.opens.slice(0, 5),
  closes: p.closes.slice(0, 5),
  zone: p.zone,
});
const radarText = (f: Row) => JSON.stringify([!!f.enabled, !!f.notify, [...(f.services ?? [])].sort(), Number(f.radiusKm), Number(f.dailyLimit), f.opens, f.closes, f.zone]);
const split = (s: string) =>
  s
    .split('\n')
    .map((v) => v.trim())
    .filter(Boolean);
function values(f: Row, keys: Record<string, string>, numbers: string[], arrays: string[] = []) {
  return Object.fromEntries(
    Object.keys(keys).map((k) => [
      k,
      numbers.includes(k) ? Number(f[k]) : arrays.includes(k) ? split(f[k] ?? '') : String(f[k] ?? '').trim(),
    ]),
  );
}
/** A link can change the part of the page that is shown: each starts with nothing of the one before. */
export default function MarketplaceTools() {
  const { mode, booking, trip, window, recovery } = useLocalSearchParams<Record<string, string>>();
  return <Tools key={[mode, booking, trip, window, recovery].join('|')} />;
}
function Tools() {
  const {
    mode: raw,
    booking,
    trip: tripParam,
    window: windowParam,
    recovery,
  } = useLocalSearchParams<{
    mode?: string;
    booking?: string;
    trip?: string;
    window?: string;
    recovery?: string;
  }>();
  const mode = raw && titles[raw] ? raw : 'introductions';
  const insets = useSafeAreaInsets();
  const [f, setF] = useState<Row>({
    month: previousMonth(),
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    radiusKm: '10',
    opens: '09:00',
    closes: '17:00',
    dailyLimit: '2',
    party: '1',
    capacity: '1',
    hours: '1',
    minutes: '60',
  });
  const [data, setData] = useState<any>(null),
    [msg, setMsg] = useState(''),
    [busy, setBusy] = useState(false),
    [preview, setPreview] = useState<Row | null>(null),
    [selection, setSelection] = useState<Row | null>(null);
  const [referral, setReferral] = useState<Row | null>(null);
  const [catalog, setCatalog] = useState<Row[]>([]);
  const [trip, setTrip] = useState<Row | null>(null),
    [windows, setWindows] = useState<Row[]>([]),
    [enroll, setEnroll] = useState<Row | null>(null),
    [colleagues, setColleagues] = useState<Row[]>([]);
  const [unread, setUnread] = useState(false);
  const lock = useRef(false);
  const key = useRef<string>('');
  const editionKey = () => key.current || (key.current = uuid.v4());
  const put = (k: string, v: any) => {
    setF((s) => ({ ...s, [k]: v }));
    setPreview(null);
  };
  const request = async (path: string, body?: unknown) => {
    const r = await rabProduct<any>(path, body);
    if (!r.ok && noReply(r)) throw body === undefined ? new Error('Portava did not answer. Please try again.') : new Unanswered();
    if (!r.ok) throw new Error(r.error === 'unauthenticated' || r.error === 'own_buddy_profile' ? bookingErrorCopy(r.error) : r.error);
    return r.data.data;
  };
  const perform = async (fn: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setMsg('');
    try {
      await fn();
    } catch (e) {
      if (!(e instanceof Unanswered)) { setMsg(errorCopy(e, 'Unable to complete this action')); return; }
      setMsg(REPEAT_IS_SAFE); // each of these has its own id, or replaces what is stored
      if (['gaps', 'feedback'].includes(mode)) return; // nothing to read back, and a new read would empty the form
      const now = await refresh(true).then((stored) => ({ stored }), () => null);
      if (mode === 'radar' && now) setMsg(now.stored?.prefs && radarText(radarForm(now.stored.prefs)) === radarText(f) ? 'Radar settings saved'
        : 'Portava did not answer, and your changes are not saved yet. What you entered is still here, so you can save it again.');
      else setMsg(now ? 'Portava did not answer, so this may or may not have been saved. What you entered is still here, and the rest was read again just now.' : bookingErrorCopy('no_answer'));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const chooseWindow = (w: Row) => {
    setPreview(null);
    setEnroll(w.assignment);
    const a = w.assignment;
    setF((s) => ({
      ...s,
      city: a.market,
      service: a.service,
      areaLat: String(Math.round(a.areaLat * 10) / 10),
      areaLng: String(Math.round(a.areaLng * 10) / 10),
      startsAt: new Date(
        Math.max(Date.parse(w.start), Math.ceil(Date.now() / 3600000) * 3600000),
      ).toISOString(),
      returnBy: w.end,
    }));
  };
  /** `keepTyped`: after a change without an answer, what was read must not replace what was entered. */
  const refresh = useCallback(async (keepTyped = false) => {
    let path: string = mode;
    if (mode === 'moderation') path = 'studio/moderation';
    if (mode === 'gaps') path = 'trip-options';
    if (mode === 'trials') path = 'trial-report';
    if (mode === 'insights' || mode === 'staffing') path += '?month=' + encodeURIComponent(f.month);
    if (mode === 'feedback') return;
    if (mode === 'introductions' && booking) {
      const r = await request('referral-request?booking=' + booking);
      setReferral(r);
      if (r.scope && !keepTyped)
        setF((old) => ({ ...old, market: r.scope.market, service: r.scope.service, kind: r.scope.kind }));
    }
    if (mode === 'studio') setCatalog(await request('studio/catalog'));
    const d = await request(path);
    setData(d);
    if (mode === 'gaps' && recovery) {
      const old = await request('gap-outcome?booking=' + recovery);
      const opts = await request('gaps?trip=' + old.trip);
      setTrip(d.find((t: Row) => t.id === old.trip));
      setWindows(opts.windows);
      setF((s) => ({ ...s, ...old.receipt?.brief }));
      setMsg('Review the public brief before sharing it with another Buddy.');
    }
    if (mode === 'gaps' && tripParam && windowParam) {
      const opts = await request('gaps?trip=' + tripParam);
      const w = opts.windows.find((item: Row) => item.id === windowParam);
      if (w) {
        setTrip(d.find((t: Row) => t.id === tripParam));
        setWindows([w]);
        chooseWindow(w);
      }
    }
    if (mode === 'radar' && d.prefs && !keepTyped) setF((old) => ({ ...old, ...radarForm(d.prefs) }));
    return d;
  }, [mode, f.month, booking, tripParam, windowParam, recovery]);
  useEffect(() => {
    let live = true;
    setData(null); setUnread(false);
    refresh().catch((e) => {
      if (live) { setMsg(errorCopy(e, 'This could not be loaded. Please try again.')); setUnread(true); }
    });
    return () => {
      live = false;
    };
  }, [refresh]);
  const action = (label: string, fn: () => Promise<void>) => (
    <Action key={label} label={label} disabled={busy} onPress={() => void perform(fn)} />
  );
  const fields = (labels: Record<string, string>) =>
    Object.entries(labels).map(([k, l]) => (
      k.endsWith('Minor')
        ? <DollarsInput key={k} label={l} value={String(f[k] ?? '')} set={(v) => put(k, v)} />
        : <Field key={k} label={l} value={String(f[k] ?? '')} onChange={(v) => put(k, v)} />
    ));
  const studio = values(
    f,
    studioFields,
    ['hours', 'feeMinor', 'capacity'],
    ['itinerary', 'includes', 'excludes', 'addons'],
  );
  const brief = values(f, gapValues, ['budgetMinor', 'party', 'minutes', 'areaLat', 'areaLng']);
  const chooseEdition = (r: Row) => {
    setSelection(r);
    setPreview(null);
    key.current = r.series;
    setF((old) => ({
      ...old,
      ...Object.fromEntries(
        Object.entries(r.content).map(([k, v]) => [k, Array.isArray(v) ? v.join('\n') : String(v)]),
      ),
    }));
  };
  async function edit(actionName: string) {
    const r = await request('studio', {
      series: editionKey(),
      edition: selection?.edition ?? 0,
      action: actionName,
      ...(actionName === 'save' ? { content: studio } : {}),
    });
    setSelection({ ...r, content: studio });
    setPreview(null);
    await refresh();
    setMsg('Edition ' + r.edition + ' · ' + r.state);
  }
  const introAct = async (r: Row, act: string, shared?: Row) => {
    await request('introductions', { id: r.id, action: act, ...(shared ? { shared } : {}) });
    setPreview(null);
    await refresh();
  };
  return (
    <View style={{ flex: 1, backgroundColor: color.paper }}>
    <BuddyPageHeader title={titles[mode]} />
    <FormScrollView
      keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
      style={{ backgroundColor: color.paper }}
      contentContainerStyle={{
        padding: space.lg,
        paddingBottom: insets.bottom + space.xl,
        gap: space.md,
      }}
    >
      {!!msg && <Text accessibilityLiveRegion="polite">{msg.replaceAll('_', ' ')}</Text>}
      {unread && action('Try again', async () => { await refresh(); setUnread(false); })}
      {mode === 'studio' && (
        <>
          {catalog
            .filter((c) => !(data ?? []).some((r: Row) => r.series === c.id))
            .map((c) => (
              <Action
                key={c.id}
                label={'Create an edition of ' + c.title}
                onPress={() =>
                  chooseEdition({
                    series: c.id,
                    edition: 0,
                    content: {
                      title: c.title,
                      audience: c.description ?? '',
                      service: c.category,
                      market: c.city ?? '',
                      hours: c.duration_h,
                      feeMinor: Math.round(c.price_usd * 100),
                      capacity: c.max_group,
                      meeting: c.meetup_rules ?? '',
                      includes: c.included_services ?? [],
                      itinerary: (c.included_stops ?? []).map((s: any) =>
                        typeof s === 'string' ? s : (s.title ?? s.name ?? ''),
                      ),
                    },
                  })
                }
              />
            ))}
          {(data ?? [])
            .filter((r: Row, i: number, a: Row[]) => a.findIndex((k) => k.series === r.series) === i)
            .map((r: Row) => (
              <Action
                key={r.series}
                label={r.content.title + ' · edition ' + r.edition + ' · ' + r.state}
                onPress={() => chooseEdition(r)}
              />
            ))}
          {selection && (
            <>
              <Text>{selection.review_note}</Text>
              <Action
                label="Start another experience"
                onPress={() => {
                  setSelection(null);
                  setPreview(null);
                  key.current = '';
                  setF((s) => ({
                    ...s,
                    ...Object.fromEntries(Object.keys(studioFields).map((k) => [k, ''])),
                  }));
                }}
              />
            </>
          )}
          {fields(studioFields)}
          <Action label="Preview traveler edition" onPress={() => setPreview(studio)} />
          {preview && (
            <>
              <ProductTerms title="Traveler preview" value={preview} />
              {action('Save new draft', () => edit('save'))}
            </>
          )}
          {selection?.state === 'draft' &&
            action('Submit saved edition for moderation', () => edit('submit'))}
          {selection && action('Pause published experience', () => edit('pause'))}
          {selection && action('Retire experience', () => edit('retire'))}
        </>
      )}
      {mode === 'moderation' && (
        <>
          {fields({ note: 'Reason for requesting changes' })}
          {(data ?? []).map((r: Row) => (
            <View key={r.series + r.edition}>
              <ProductTerms title={'Edition ' + r.edition} value={r.content} />
              {['approve', 'return'].map((a) =>
                action(a === 'approve' ? 'Approve and publish' : 'Request changes', async () => {
                  await request('studio/moderation', {
                    series: r.series,
                    edition: r.edition,
                    action: a,
                    ...(a === 'return' ? { note: f.note } : {}),
                  });
                  await refresh();
                }),
              )}
            </View>
          ))}
        </>
      )}
      {mode === 'radar' && (
        <>
          <RescueAlerts/>
          <Text>{data?.market}</Text>
          <Toggle
            label="Show eligible nearby requests"
            value={!!f.enabled}
            onChange={(v) => put('enabled', v)}
          />
          <Toggle
            label="Notify me about new requests"
            value={!!f.notify}
            onChange={(v) => put('notify', v)}
          />
          {fields({
            radiusKm: 'Radius from your public service base (km)',
            zone: 'Time zone',
            opens: 'Notifications start (HH:MM)',
            closes: 'Notifications end (HH:MM)',
            dailyLimit: 'Maximum notifications per day',
          })}
          {(data?.services ?? []).map((s: string) => (
            <Toggle
              key={s}
              label={buddyServiceName(s)}
              value={(f.services ?? []).includes(s)}
              onChange={(v) =>
                put(
                  'services',
                  v ? [...(f.services ?? []), s] : (f.services ?? []).filter((k: string) => k !== s),
                )
              }
            />
          ))}
          {action('Save Radar settings', async () => {
            await request('radar', {
              enabled: !!f.enabled,
              notify: !!f.notify,
              radiusKm: Number(f.radiusKm),
              zone: f.zone,
              opens: f.opens,
              closes: f.closes,
              dailyLimit: Number(f.dailyLimit),
              services: f.services ?? [],
            });
            setMsg('Radar settings saved');
          })}
          <Action
            label="View eligible requests"
            onPress={() => router.push('/(rent-a-buddy)/buddy-dashboard/requests-inbox' as any)}
          />
        </>
      )}
      {['insights', 'staffing'].includes(mode) && (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm }}>
          <SmallButton label="Month before" disabled={busy} onPress={() => put('month', monthBy(f.month, -1))} />
          <Text style={{ fontWeight: '700', color: color.ink }}>{monthName(f.month)}</Text>
          <SmallButton label="Month after" disabled={busy || f.month >= monthBy(previousMonth(), 1)} onPress={() => put('month', monthBy(f.month, 1))} />
        </View>
      )}
      {mode === 'insights' && data && (
        <>
          <Text>Offers sent · {data.offers}</Text>
          <Text>Average time to submit an offer · {data.responseMinutes==null?'No offer sent in this month':lengthWords(data.responseMinutes)}</Text>
          <Text>Offers accepted · {data.accepted}</Text>
          <Text>Offers expired · {data.expired}</Text>
          <Text>Verified service time · {lengthWords(Number(data.servedMinutes) || 0)}</Text>
          <Text>Unbooked blocks on your published schedule</Text>
          {(data.gaps ?? []).map((g: Row) => (
            <Text key={g.date + g.block}>
              {formatISODay(g.date, 'en-US', { weekday: 'short', month: 'short', day: 'numeric' })} · {BLOCKS[g.block] ?? g.block} · {g.zone ? zoneWords(String(g.zone)) : ''}
            </Text>
          ))}
          {!data.gaps?.length && <Text>None in the next 30 days.</Text>}
          <Text>Local unmet demand</Text>
          {data.unmetDemand?.length ? (
            data.unmetDemand.map((d: Row) => (
              <Text key={d.service}>
                {buddyServiceName(d.service)} · {countOf(d.travelers, 'traveler')}
              </Text>
            ))
          ) : (
            <Text>Too few travelers asked in this month to show numbers.</Text>
          )}
        </>
      )}
      {mode === 'staffing' && (
        <>
          {fields({ staffAction: 'Staffing or recruitment action' })}
          {data?.demand?.map((d: Row) => (
            <View key={d.market + d.service}>
              <Text>
                {d.market} · {d.service} · {d.travelers} travelers
              </Text>
              {action('Take ownership', async () => {
                await request('staffing', {
                  ...{ market: d.market, service: d.service, month: f.month },
                  action: f.staffAction,
                  close: false,
                });
                await refresh();
              })}
            </View>
          ))}
          {data?.cases?.map((r: Row) => (
            <View key={r.id}>
              <Text>
                {r.market} · {r.action} · {r.state}
              </Text>
              {r.state === 'open' &&
                action('Mark action completed', async () => {
                  await request('staffing', {
                    market: r.market,
                    service: r.service,
                    month: f.month,
                    action: r.action,
                    close: true,
                  });
                  await refresh();
                })}
            </View>
          ))}
        </>
      )}
      {mode === 'gaps' && (
        <>
          {!recovery && !trip && <Text>Choose a trip to see the free time between its plans.</Text>}
          {!recovery &&
            (data ?? []).map((t: Row) =>
              action(t.title, async () => {
                setWindows([]);
                setEnroll(null);
                setPreview(null);
                setTrip(t);
                setWindows((await request('gaps?trip=' + t.id)).windows);
              }),
            )}
          {!recovery && data?.length === 0 && (
            <Text>You have no trip yet that this can fill. Add a trip with dates and plans first.</Text>
          )}
          {trip && (
            <Text>
              {windows.length
                ? trip.title + ' · free time before your next plan'
                : trip.title + ' has no free time that a Buddy can fill.'}
            </Text>
          )}
          {windows.map((w) =>
            action(
              dayTime(w.start) + ' – ' + dayTime(w.end),
              async () => {
                chooseWindow(w);
              },
            ),
          )}
          {enroll?.arm === 'ordinary' && (
            <Action label="Browse Buddies" onPress={() => router.push('/(rent-a-buddy)' as any)} />
          )}
          {enroll?.arm === 'gap' && (
            <>
              <WhenInput label="Start" value={String(f.startsAt ?? '')} set={(v) => put('startsAt', v)} testID="gap-start" />
              <WhenInput label="Firm return" value={String(f.returnBy ?? '')} set={(v) => put('returnBy', v)} testID="gap-return" />
              {fields(gapFields)}
              <Text>
                Choose public areas. Everything in the shared brief goes to eligible Buddies. Keep private
                addresses and ticket details out.
              </Text>
              <Action
                label="Preview shared brief"
                disabled={!(Number.isInteger(brief.budgetMinor) && Number(brief.budgetMinor) > 0)}
                onPress={() => setPreview({ ...brief, returnBy: f.returnBy, opens_at: f.startsAt })}
              />
              {preview && (
                <>
                  <ProductTerms title="What Buddies will see" value={preview} />
                  {action('Approve and send brief', async () => {
                    const r = await request('gaps', {
                      enrollment: enroll.id,
                      ...(recovery ? { recovery } : {}),
                      startsAt: f.startsAt,
                      returnBy: f.returnBy,
                      shared: brief,
                      approved: true,
                    });
                    setEnroll({ ...enroll, request_id: r.requestId });
                    setPreview(null);
                    setMsg('Request sent');
                  })}
                </>
              )}
              {enroll.request_id && (
                <Action
                  label="Review outing proposals"
                  onPress={() =>
                    router.push({
                      pathname: '/(rent-a-buddy)/offers',
                      params: { requestId: enroll.request_id },
                    } as any)
                  }
                />
              )}
            </>
          )}
        </>
      )}
      {mode === 'introductions' && (
        <>
          {booking && referral?.isTraveler && (
            <>
              {fields({ market: 'Destination city', service: 'Service needed' })}
              <Toggle
                label="Request a next-city introduction after my completed outing"
                value={f.kind === 'next_city'}
                onChange={(v) => put('kind', v ? 'next_city' : 'referral')}
              />
              {action('Ask my Buddy for a recommendation', async () => {
                const result = await request('referral-request', {
                  booking,
                  market: f.market,
                  service: f.service,
                  kind: f.kind ?? 'referral',
                  active: true,
                });
                if (result.discovery) {
                  router.push({
                    pathname: '/(rent-a-buddy)/search',
                    params: { city: f.market, category: f.service },
                  } as any);
                  return;
                }
                await refresh();
                setMsg('Your Buddy can suggest someone. You approve what they receive.');
              })}
              {referral.scope?.active &&
                action('Withdraw recommendation request', async () => {
                  await request('referral-request', { booking, ...referral.scope, active: false });
                  await refresh();
                })}
            </>
          )}
          {booking && referral && !referral.isTraveler && referral.scope?.active && (
            <>
              <Text>
                Traveler requested · {referral.scope.market} · {buddyServiceName(referral.scope.service)}
              </Text>
              {action('Find qualified colleagues', async () => {
                setColleagues(await request('colleagues?booking=' + booking));
              })}
              {colleagues.map((b) =>
                action('Suggest ' + b.name, async () => {
                  await request('introductions', {
                    id: uuid.v4(),
                    booking,
                    recipient: b.id,
                    market: referral.scope.market,
                    service: referral.scope.service,
                    action: 'suggest',
                  });
                  await refresh();
                  setMsg('Suggestion sent to the traveler');
                }),
              )}
            </>
          )}
          {data?.length === 0 && (
            <Text>
              No introductions yet. After an outing you can ask your Buddy to recommend someone in your next city: open the booking and ask there.
            </Text>
          )}
          {(data ?? []).map((r: Row) => (
            <View key={r.id} style={{ gap: space.sm }}>
              <Text>
                {[r.buddyName, r.market, r.service && buddyServiceName(r.service), INTRO_STATE[r.state] ?? r.state].filter(Boolean).join(' · ')}
              </Text>
              {r.shared && <ProductTerms title="Approved introduction" value={r.shared} />}
              {r.role === 'traveler' && !!r.buddyName?.trim() && r.state === 'suggested' && (
                <>
                  {fields({ name: 'Name to share', goal: 'Goal to share', language: 'Language to share' })}
                  <Action
                    label="Preview introduction"
                    onPress={() =>
                      setPreview({ id: r.id, name: f.name, goal: f.goal, language: f.language ?? '' })
                    }
                  />
                  {preview && preview.id === r.id && (
                    <>
                      <ProductTerms title={'Share with ' + r.buddyName} value={preview} />
                      {action('Approve introduction', () =>
                        introAct(r, 'approve', {
                          name: preview.name,
                          goal: preview.goal,
                          language: preview.language,
                        }),
                      )}
                    </>
                  )}
                  {action('Decline suggestion', () => introAct(r, 'decline'))}
                </>
              )}
              {r.role === 'traveler' &&
                r.state === 'requested' &&
                action('Withdraw introduction', () => introAct(r, 'withdraw'))}
              {r.role === 'recipient' && r.state === 'requested' && (
                <>
                  {action('Accept introduction', () => introAct(r, 'accept'))}
                  {action('Decline introduction', () => introAct(r, 'decline'))}
                </>
              )}
              {r.buddyId && (
                <Action
                  label="Review a separate booking"
                  onPress={() =>
                    router.push({
                      pathname: '/(rent-a-buddy)/checkout',
                      params: { buddyId: r.buddyId, exactService: r.service },
                    } as any)
                  }
                />
              )}
              {r.threadId &&
                action('Report unwanted introduction contact', async () => {
                  await request('unwanted-contact', { id: r.id });
                  setMsg('Contact report recorded');
                })}
              {r.threadId && (
                <Action
                  label="Open private conversation"
                  onPress={() =>
                    router.push({ pathname: '/messages/[id]', params: { id: r.threadId } } as any)
                  }
                />
              )}
            </View>
          ))}
        </>
      )}
      {mode === 'trials' && (
        <>
          {!data?.outcomes?.length && <Text>No assigned pilot participants.</Text>}
          {data?.outcomes?.map((r: Row) => (
            <View key={r.market + r.experiment + r.arm}>
              <Text style={{ fontWeight: '700' }}>
                {r.market} · {r.experiment} · {r.arm}
              </Text>
              {Object.entries({
                ...r,
                ...data.operations?.find(
                  (o: Row) =>
                    o.market === r.market &&
                    o.service === r.service &&
                    o.experiment === r.experiment &&
                    o.arm === r.arm,
                ),
              })
                .filter(([k]) => !['market', 'service', 'arm', 'experiment'].includes(k))
                .map(([k, v]) => (
                  <Text key={k}>
                    {k.replace(/([A-Z])/g, ' $1')} · {v == null ? 'Unknown' : String(v)}
                  </Text>
                ))}
            </View>
          ))}
        </>
      )}
      {mode === 'feedback' && (
        <>
          {['goals', 'onTime'].map((k) => (
            <View key={k}>
              <Text>{k === 'goals' ? 'Did you achieve your outing goals?' : 'Did you return on time?'}</Text>
              {['yes', 'no', 'skipped', 'unknown'].map((v) => (
                <Toggle key={v} label={ANSWERS[v]!} value={f[k] === v} onChange={() => put(k, v)} />
              ))}
            </View>
          ))}
          {action('Save optional feedback', async () => {
            await request('gap-feedback', {
              booking,
              goals: f.goals ?? 'skipped',
              onTime: f.onTime ?? 'skipped',
            });
            setMsg('Thank you. Your answers are saved.');
          })}
        </>
      )}
    </FormScrollView>
    </View>
  );
}
