import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { AlertCircle, ArrowRight, CalendarSearch, ClipboardCheck, Clock3, Handshake, MapPin, Users } from 'lucide-react-native';
import { uuid } from 'expo-modules-core';
import { cashRescueAlerts, type CashRescueAlert, rabProduct } from '../../src/services/rentABuddy'; import { isTemporaryFailure } from '../../src/lib/refreshFailure'; import { bookingErrorCopy, noReply, REPEAT_IS_SAFE } from '../../src/services/rentABuddyBookingErrors';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey';
import { ProductTerms } from '../../src/components/rentabuddy/ProductTerms';
import { brand, corner, voice } from '../../src/theme/brand.ts'; import { errorCopy } from '../../src/lib/errorCopy';
import { clockTime, dayTime } from '../../src/lib/dateTime/dayTime.ts';
import { DollarsInput, WhenInput } from '../../src/features/trips/shared/PlainInputs.tsx';
import { SettingsButton, ToggleRow } from '../../src/components/settings/SettingsUI.tsx';
import { FieldBox, FormPage } from '../../src/components/rentabuddy/BookingForm.tsx';
import { Big, DayBlock, Heading, Line, Words } from '../../src/components/rentabuddy/BookingKit.tsx';
import { Figure, Nothing, ServicePhoto, Slab, WorkLoading } from '../../src/components/buddyWork/WorkKit.tsx';
import { buddyServiceName } from '../../src/lib/buddyServices.ts';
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
type Tone = 'main' | 'ink' | 'quiet' | 'paper' | 'danger';
/** Something to do. `row`: one of several things to open, as a line of its own. */
function Action({
  label,
  onPress,
  disabled = false,
  tone = 'quiet',
  row,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  tone?: Tone;
  row?: boolean;
}) {
  if (!row) return <SettingsButton label={label} tone={tone} disabled={disabled} onPress={onPress} />;
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={({ pressed }) => [st.row, disabled && { opacity: 0.5 }, pressed && st.pressed]}>
      <Text style={st.rowText}>{label}</Text>
      <ArrowRight size={21} strokeWidth={2.3} color={brand.ink} />
    </Pressable>
  );
}
function Part({ title, children }: React.PropsWithChildren<{ title?: string }>) {
  return <View style={st.part}>{title ? <Heading>{title}</Heading> : null}{children}</View>;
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
        setError('Rumazi did not answer. '+(now.ok?'The requests below show whether your reply was saved.':'Your reply may or may not have been saved. Refresh before you press again.'));
        return;
      }
      const kept=!response&&isTemporaryFailure(result); // a poll that got no answer says nothing about the open requests
      setRows(old=>result.ok?result.data.alerts:kept?old.filter(r=>Date.parse(r.expires)>Date.now()):[]);
      setError(result.ok?'':kept?'Could not refresh. These are the last requests that loaded.':'Refresh to see current replacement requests.');
    }finally{if(current===seq.current)setBusy(false);}
  },[]);
  useEffect(()=>{void read();const timer=setInterval(()=>void read(),30000);return()=>{clearInterval(timer);seq.current++;};},[read]);
  return (
    <View style={st.part}>
      {rows.map((r) => (
        <View key={r.proof} style={st.rescue}>
          <Text style={st.rescueService}>{`${buddyServiceName(r.service)} · ${r.market}`}</Text>
          <Big most={44} inset={80} style={st.rescuePrice}>{`Cash USD ${(r.price / 100).toFixed(2)}`}</Big>
          <Line icon={MapPin} on={brand.ink}>{r.meeting}</Line>
          <Line icon={Clock3} on={brand.ink}>{`${dayTime(r.start)} to ${clockTime(r.end)}`}</Line>
          <Line icon={Users} on={brand.ink}>{`Party of ${r.party}`}</Line>
          <Text style={st.rescueBy}>{`Respond by ${clockTime(r.expires)}`}</Text>
          <Action tone={r.responded ? 'paper' : 'ink'} label={r.responded ? 'Withdraw availability' : 'Accept this replacement alert'} disabled={busy} onPress={() => void read({ offer: r.offer, proof: r.proof, accept: !r.responded })} />
        </View>
      ))}
      {!!error && <Words as="strong">{error}</Words>}
      <Action label="Refresh replacement alerts" disabled={busy} onPress={() => void read()} />
    </View>
  );
}
/** Answers of a word or a number. Everything else has room for several lines. */
const SHORT = new Set(['title', 'market', 'service', 'hours', 'capacity', 'city', 'language', 'party', 'minutes', 'zone', 'radiusKm', 'opens', 'closes', 'dailyLimit', 'name']);
const Field = ({ label, value, onChange, short }: { label: string; value: string; onChange: (s: string) => void; short: boolean }) => <FieldBox label={label} value={value} onChangeText={onChange} multiline={!short} />;
const Toggle = ({ label, value, onChange }: { label: string; value: boolean; onChange: (s: boolean) => void }) => <ToggleRow title={label} value={value} onValueChange={onChange} />;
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
    if (!r.ok && noReply(r)) throw body === undefined ? new Error('Rumazi did not answer. Please try again.') : new Unanswered();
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
        : 'Rumazi did not answer, and your changes are not saved yet. What you entered is still here, so you can save it again.');
      else setMsg(now ? 'Rumazi did not answer, so this may or may not have been saved. What you entered is still here, and the rest was read again just now.' : bookingErrorCopy('no_answer'));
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
  const action = (label: string, fn: () => Promise<void>, look: { tone?: Tone; row?: boolean } = {}) => (
    <Action key={label} label={label} disabled={busy} onPress={() => void perform(fn)} {...look} />
  );
  const fields = (labels: Record<string, string>) =>
    Object.entries(labels).map(([k, l]) => (
      k.endsWith('Minor')
        ? <DollarsInput key={k} label={l} value={String(f[k] ?? '')} set={(v) => put(k, v)} />
        : <Field key={k} short={SHORT.has(k)} label={l} value={String(f[k] ?? '')} onChange={(v) => put(k, v)} />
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
  const reading = data === null && !unread && mode !== 'feedback';
  // Settings that could not be read are not offered: saving them would replace what is stored.
  const foot = mode === 'radar' && data ? action('Save Radar settings', async () => {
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
  }, { tone: 'main' }) : mode === 'feedback' ? action('Save optional feedback', async () => {
    await request('gap-feedback', {
      booking,
      goals: f.goals ?? 'skipped',
      onTime: f.onTime ?? 'skipped',
    });
    setMsg('Thank you. Your answers are saved.');
  }, { tone: 'main' }) : null;
  const said = !!msg && (
    <View style={st.said}>
      <AlertCircle size={23} strokeWidth={2.2} color={brand.ink} />
      <Text accessibilityLiveRegion="polite" style={st.saidText}>{msg.replaceAll('_', ' ')}</Text>
    </View>
  );
  return (
    <FormPage header={<BuddyPageHeader inColumn title={titles[mode]!} />} foot={foot ? <>{said}{foot}</> : undefined}>
      {foot ? null : said || null}
      {unread && action('Try again', async () => { await refresh(); setUnread(false); }, { tone: 'ink' })}
      {reading && <WorkLoading label="Loading…" tall={mode === 'studio' ? 0 : 170} rows={mode === 'studio' ? 1 : 3} style={st.reading} />}
      {mode === 'studio' && (
        <>
          {(!!catalog.length || !!data?.length || selection) && <Part>
          {catalog
            .filter((c) => !(data ?? []).some((r: Row) => r.series === c.id))
            .map((c) => (
              <Action
                key={c.id} row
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
                key={r.series} row
                label={r.content.title + ' · edition ' + r.edition + ' · ' + r.state}
                onPress={() => chooseEdition(r)}
              />
            ))}
          {selection && (
            <>
              {selection.review_note ? <Words as="strong">{selection.review_note}</Words> : null}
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
          </Part>}
          <Part title={selection ? 'Edit this experience' : 'A new experience'}>
            <View style={st.fields}>{fields(studioFields)}</View>
          </Part>
          <Part>
          <Action tone={preview ? 'quiet' : 'main'} label="Preview traveler edition" onPress={() => setPreview(studio)} />
          {preview && (
            <>
              <ProductTerms title="Traveler preview" value={preview} />
              {action('Save new draft', () => edit('save'), { tone: 'main' })}
            </>
          )}
          {selection?.state === 'draft' &&
            action('Submit saved edition for moderation', () => edit('submit'), { tone: 'ink' })}
          {selection && action('Pause published experience', () => edit('pause'))}
          {selection && action('Retire experience', () => edit('retire'), { tone: 'danger' })}
          </Part>
        </>
      )}
      {mode === 'moderation' && (
        <>
          {fields({ note: 'Reason for requesting changes' })}
          {data?.length === 0 && <Nothing icon={ClipboardCheck} title="Nothing to review" />}
          {(data ?? []).map((r: Row) => (
            <Slab key={r.series + r.edition}>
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
                }, { tone: a === 'approve' ? 'ink' : 'paper' }),
              )}
            </Slab>
          ))}
        </>
      )}
      {mode === 'radar' && (
        <>
          {data && (
            <>
              {data.market ? (
                <View style={st.market}>
                  <ServicePhoto service="other" city={data.market} style={StyleSheet.absoluteFill} />
                  <Text style={st.marketSub}>Your public service base</Text>
                  <Big most={58} inset={80} style={{ color: brand.paper }}>{data.market}</Big>
                </View>
              ) : null}
              <Slab style={st.toggles}>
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
              </Slab>
              <Action tone="ink"
                label="View eligible requests"
                onPress={() => router.push('/(rent-a-buddy)/buddy-dashboard/requests-inbox' as any)}
              />
            </>
          )}
          <Part title="Replacement alerts"><RescueAlerts/></Part>
          {data && (
            <>
              <Part title="Where and when">
                <View style={st.fields}>
                  {fields({
                    radiusKm: 'Radius from your public service base (km)',
                    zone: 'Time zone',
                    opens: 'Notifications start (HH:MM)',
                    closes: 'Notifications end (HH:MM)',
                    dailyLimit: 'Maximum notifications per day',
                  })}
                </View>
              </Part>
              {data.services?.length ? (
                <Part title="Services">
                  <Slab style={st.toggles}>
                    {data.services.map((s: string) => (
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
                  </Slab>
                </Part>
              ) : null}
            </>
          )}
        </>
      )}
      {['insights', 'staffing'].includes(mode) && (
        <View style={st.month}>
          <Text style={st.monthName}>{monthName(f.month)}</Text>
          <View style={st.monthSteps}>
            <SettingsButton small label="Month before" disabled={busy} onPress={() => put('month', monthBy(f.month, -1))} />
            <SettingsButton small label="Month after" disabled={busy || f.month >= monthBy(previousMonth(), 1)} onPress={() => put('month', monthBy(f.month, 1))} />
          </View>
        </View>
      )}
      {mode === 'insights' && data && (
        <>
          <View style={st.numbers}>
            <Figure on={brand.paper} label="Offers sent" value={String(data.offers)} />
            <Figure on={brand.paper} label="Offers accepted" value={String(data.accepted)} />
            <Figure on={brand.paper} label="Offers expired" value={String(data.expired)} />
            {data.responseMinutes == null
              ? <Line icon={Clock3} on={brand.paper} style={st.wideFact}>Average time to submit an offer · No offer sent in this month</Line>
              : <Figure on={brand.accent} style={st.wideFact} label="Average time to submit an offer" value={lengthWords(data.responseMinutes)} />}
            <Figure on={brand.paper} style={st.wideFact} label="Verified service time" value={lengthWords(Number(data.servedMinutes) || 0)} />
          </View>
          <Part title="Local unmet demand">
            {data.unmetDemand?.length ? (
              data.unmetDemand.map((d: Row) => (
                <Line key={d.service} icon={Users}>
                  {`${buddyServiceName(d.service)} · ${countOf(d.travelers, 'traveler')}`}
                </Line>
              ))
            ) : (
              <Nothing icon={Users} title="No numbers yet" sub="Too few travelers asked in this month to show numbers." />
            )}
          </Part>
          <Part title="Unbooked blocks on your published schedule">
            {(data.gaps ?? []).map((g: Row) => (
              <View key={g.date + g.block} accessible style={st.gap}>
                <DayBlock date={g.date} tone="soft" />
                <Words as="strong" style={{ flex: 1 }}>
                  {[BLOCKS[g.block] ?? g.block, g.zone && zoneWords(String(g.zone))].filter(Boolean).join(' · ')}
                </Words>
              </View>
            ))}
            {!data.gaps?.length && <Nothing icon={CalendarSearch} title="No free blocks" sub="None in the next 30 days." />}
          </Part>
        </>
      )}
      {mode === 'staffing' && (
        <>
          {fields({ staffAction: 'Staffing or recruitment action' })}
          {data?.demand?.map((d: Row) => (
            <Slab key={d.market + d.service}>
              <Words as="strong">
                {d.market} · {d.service} · {d.travelers} travelers
              </Words>
              {action('Take ownership', async () => {
                await request('staffing', {
                  ...{ market: d.market, service: d.service, month: f.month },
                  action: f.staffAction,
                  close: false,
                });
                await refresh();
              }, { tone: 'ink' })}
            </Slab>
          ))}
          {data?.cases?.map((r: Row) => (
            <Slab key={r.id}>
              <Words as="strong">
                {r.market} · {r.action} · {r.state}
              </Words>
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
                }, { tone: 'ink' })}
            </Slab>
          ))}
        </>
      )}
      {mode === 'gaps' && (
        <>
          {!recovery && !trip && !reading && <Words as="lead">Choose a trip to see the free time between its plans.</Words>}
          <Part>
          {!recovery &&
            (data ?? []).map((t: Row) =>
              action(t.title, async () => {
                setWindows([]);
                setEnroll(null);
                setPreview(null);
                setTrip(t);
                setWindows((await request('gaps?trip=' + t.id)).windows);
              }, { row: true }),
            )}
          {!recovery && data?.length === 0 && (
            <Words>You have no trip yet that this can fill. Add a trip with dates and plans first.</Words>
          )}
          </Part>
          {trip && (
            <Part>
            <Words as="lead">
              {windows.length
                ? trip.title + ' · free time before your next plan'
                : trip.title + ' has no free time that a Buddy can fill.'}
            </Words>
          {windows.map((w) =>
            action(
              dayTime(w.start) + ' to ' + dayTime(w.end),
              async () => {
                chooseWindow(w);
              },
              { row: true },
            ),
          )}
            </Part>
          )}
          {enroll?.arm === 'ordinary' && (
            <Action tone="main" label="Browse Buddies" onPress={() => router.push('/(rent-a-buddy)' as any)} />
          )}
          {enroll?.arm === 'gap' && (
            <>
              <Part title="Your outing">
              <View style={st.fields}>
              <WhenInput label="Start" value={String(f.startsAt ?? '')} set={(v) => put('startsAt', v)} testID="gap-start" />
              <WhenInput label="Firm return" value={String(f.returnBy ?? '')} set={(v) => put('returnBy', v)} testID="gap-return" />
              {fields(gapFields)}
              </View>
              </Part>
              <Words>
                Choose public areas. Everything in the shared brief goes to eligible Buddies. Keep private
                addresses and ticket details out.
              </Words>
              <Part>
              <Action
                tone={preview ? 'quiet' : 'main'}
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
                  }, { tone: 'main' })}
                </>
              )}
              {enroll.request_id && (
                <Action
                  tone="ink"
                  label="Review outing proposals"
                  onPress={() =>
                    router.push({
                      pathname: '/(rent-a-buddy)/offers',
                      params: { requestId: enroll.request_id },
                    } as any)
                  }
                />
              )}
              </Part>
            </>
          )}
        </>
      )}
      {mode === 'introductions' && (
        <>
          {booking && referral?.isTraveler && (
            <Part>
              <View style={st.fields}>{fields({ market: 'Destination city', service: 'Service needed' })}</View>
              <Slab style={st.toggles}>
              <Toggle
                label="Request a next-city introduction after my completed outing"
                value={f.kind === 'next_city'}
                onChange={(v) => put('kind', v ? 'next_city' : 'referral')}
              />
              </Slab>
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
              }, { tone: 'main' })}
              {referral.scope?.active &&
                action('Withdraw recommendation request', async () => {
                  await request('referral-request', { booking, ...referral.scope, active: false });
                  await refresh();
                })}
            </Part>
          )}
          {booking && referral && !referral.isTraveler && referral.scope?.active && (
            <Part>
              <Words as="strong">
                Traveler requested · {referral.scope.market} · {buddyServiceName(referral.scope.service)}
              </Words>
              {action('Find qualified colleagues', async () => {
                setColleagues(await request('colleagues?booking=' + booking));
              }, { tone: 'main' })}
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
                }, { row: true }),
              )}
            </Part>
          )}
          {data?.length === 0 && (
            <Nothing icon={Handshake} title="Nobody introduced"
              sub="No introductions yet. After an outing you can ask your Buddy to recommend someone in your next city: open the booking and ask there." />
          )}
          {(data ?? []).map((r: Row) => (
            <Slab key={r.id} style={{ gap: 14 }}>
              <View style={st.state}><Text style={st.stateText}>{INTRO_STATE[r.state] ?? r.state}</Text></View>
              <View style={{ gap: 3 }}>
                <Big most={38} inset={80} style={{ color: brand.ink }}>{r.buddyName?.trim() || r.market || 'A Buddy'}</Big>
                <Words as="strong">{[r.buddyName?.trim() && r.market, r.service && buddyServiceName(r.service)].filter(Boolean).join(' · ')}</Words>
              </View>
              {r.shared && <ProductTerms title="Approved introduction" value={r.shared} />}
              {r.role === 'traveler' && !!r.buddyName?.trim() && r.state === 'suggested' && (
                <>
                  <View style={st.fields}>{fields({ name: 'Name to share', goal: 'Goal to share', language: 'Language to share' })}</View>
                  <Action
                    tone="ink"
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
                      { tone: 'main' })}
                    </>
                  )}
                  {action('Decline suggestion', () => introAct(r, 'decline'), { tone: 'paper' })}
                </>
              )}
              {r.role === 'traveler' &&
                r.state === 'requested' &&
                action('Withdraw introduction', () => introAct(r, 'withdraw'), { tone: 'paper' })}
              {r.role === 'recipient' && r.state === 'requested' && (
                <>
                  {action('Accept introduction', () => introAct(r, 'accept'), { tone: 'main' })}
                  {action('Decline introduction', () => introAct(r, 'decline'), { tone: 'paper' })}
                </>
              )}
              {r.threadId && (
                <Action
                  tone="ink"
                  label="Open private conversation"
                  onPress={() =>
                    router.push({ pathname: '/messages/[id]', params: { id: r.threadId } } as any)
                  }
                />
              )}
              {r.buddyId && (
                <Action
                  tone="paper"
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
                }, { tone: 'danger' })}
            </Slab>
          ))}
        </>
      )}
      {mode === 'trials' && (
        <>
          {!reading && !data?.outcomes?.length && <Words>No assigned pilot participants.</Words>}
          {data?.outcomes?.map((r: Row) => (
            <Slab key={r.market + r.experiment + r.arm} title={[r.market, r.experiment, r.arm].join(' · ')}>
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
                  <Words key={k}>
                    {k.replace(/([A-Z])/g, ' $1')} · {v == null ? 'Unknown' : String(v)}
                  </Words>
                ))}
            </Slab>
          ))}
        </>
      )}
      {mode === 'feedback' && ['goals', 'onTime'].map((k) => (
        <Part key={k} title={k === 'goals' ? 'Did you achieve your outing goals?' : 'Did you return on time?'}>
          <Slab style={st.toggles}>
            {['yes', 'no', 'skipped', 'unknown'].map((v) => (
              <Toggle key={v} label={ANSWERS[v]!} value={f[k] === v} onChange={() => put(k, v)} />
            ))}
          </Slab>
        </Part>
      ))}
    </FormPage>
  );
}

const st = StyleSheet.create({
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  part: { gap: 12 },
  fields: { gap: 18 },
  reading: { paddingHorizontal: 0 },
  toggles: { gap: 0, paddingVertical: 8, paddingHorizontal: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 64, borderRadius: 20, paddingHorizontal: 18, paddingVertical: 14, backgroundColor: brand.soft },
  rowText: { flex: 1, fontSize: 18, lineHeight: 24, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },
  said: { flexDirection: 'row', gap: 13, borderRadius: 20, padding: 17, backgroundColor: brand.tint },
  saidText: { flex: 1, fontSize: 16, lineHeight: 23, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },

  rescue: { borderRadius: corner.card, padding: 20, gap: 11, backgroundColor: brand.orange },
  rescueService: { ...voice.card, color: brand.ink },
  rescuePrice: { color: brand.ink, fontVariant: ['tabular-nums'] },
  rescueBy: { ...voice.card, color: brand.ink, marginVertical: 4 },

  market: { minHeight: 200, borderRadius: corner.card, overflow: 'hidden', justifyContent: 'flex-end', gap: 2, padding: 18, backgroundColor: brand.ink },
  marketSub: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.paper },

  month: { gap: 14 },
  monthName: { fontSize: 36, lineHeight: 41, fontWeight: '900', letterSpacing: -1.6, color: brand.ink },
  monthSteps: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  numbers: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 24, borderRadius: corner.card, padding: 20, backgroundColor: brand.ink },
  wideFact: { flexBasis: '100%' },
  gap: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  state: { alignSelf: 'flex-start', minHeight: 34, justifyContent: 'center', borderRadius: 17, paddingHorizontal: 15, paddingVertical: 5, backgroundColor: brand.orange },
  stateText: { fontSize: 15, lineHeight: 20, fontWeight: '800', letterSpacing: -0.3, color: brand.ink },
});
