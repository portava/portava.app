import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Text, View, TextInput, Pressable, Switch } from 'react-native'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { uuid } from 'expo-modules-core';
import { cashRescueAlerts, type CashRescueAlert, rabProduct } from '../../src/services/rentABuddy'; import { isTemporaryFailure } from '../../src/lib/refreshFailure'; import { bookingErrorCopy, noReply, REPEAT_IS_SAFE } from '../../src/services/rentABuddyBookingErrors';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey';
import { ProductTerms } from '../../src/components/rentabuddy/ProductTerms';
import { color, space, radius } from '../../src/theme/tokens'; import { errorCopy } from '../../src/lib/errorCopy'; import { codeText, formatWithCode, monthTitle, plainNumber, parseTypedCoordinate, numberNeeded, tr } from '../../src/i18n/index.ts'; import { factsLine } from '../../src/lib/factsLine'; import { storedCategory, storedCity, storedLanguage, storedLanguages } from '../../src/lib/typedNames';
import { clockTime, dayTime } from '../../src/lib/dateTime/dayTime.ts';
import { DollarsInput, WhenInput } from '../../src/features/trips/shared/PlainInputs.tsx';
import { SmallButton } from '../../src/components/ui/SmallButton.tsx';
import { buddyServiceName } from '../../src/lib/buddyServices.ts';
import { formatISODay } from '../../src/lib/dateTime/formatters.ts';
import { zoneWords } from '../../src/lib/meetupTime.ts';
import { BuddyPageHeader } from '../../src/components/rentabuddy/BuddyPageHeader.tsx';
import { lengthWords } from '../../src/features/trips/shared/tripWords.ts';

/** Where an introduction stands. The server sends only its name for it. */
const INTRO_STATE: Record<string, string> = {
  suggested: tr('buddyHost.introductionSuggested'), requested: tr('buddyHost.introductionWaitingForAnswer'), declined: tr('buddyHost.introductionDeclined'),
  withdrawn: tr('buddyHost.introductionWithdrawn'), introduced: tr('buddyHost.introductionIntroduced'),
};
const BLOCKS: Record<string, string> = { morning: tr('buddyHost.morning'), afternoon: tr('buddyHost.afternoon'), evening: tr('buddyHost.evening'), latenight: tr('settings.lateNight') };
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
        setError(now.ok ? tr('buddyHost.portavaDidNotAnswerRequestsBelowShow') : tr('buddyHost.portavaDidNotAnswerReplyMayMay'));
        return;
      }
      const kept=!response&&isTemporaryFailure(result); // a poll that got no answer says nothing about the open requests
      setRows(old=>result.ok?result.data.alerts:kept?old.filter(r=>Date.parse(r.expires)>Date.now()):[]);
      setError(result.ok?'':kept?tr('buddyHost.couldNotRefreshTheseLastRequestsLoaded'):tr('buddyHost.refreshSeeCurrentReplacementRequests'));
    }finally{if(current===seq.current)setBusy(false);}
  },[]);
  useEffect(()=>{void read();const timer=setInterval(()=>void read(),30000);return()=>{clearInterval(timer);seq.current++;};},[read]);
  return <View><Action label={tr('buddyHost.refreshReplacementAlerts')} disabled={busy} onPress={()=>void read()}/>
    {!!error && <Text>{error}</Text>}
    {rows.map(r=><View key={r.proof}><Text>{tr('buddyHost.partyCashRespond', { service: codeText(r.service), market: r.market, meeting: r.meeting, count: r.party, dateTime: dayTime(r.start), time: clockTime(r.end), withCode: formatWithCode((r.price/100).toFixed(2), 'USD'), time2: clockTime(r.expires) })}</Text>
      <Action label={r.responded?tr('buddyHost.withdrawAvailability'):tr('buddyHost.acceptThisReplacementAlert')} disabled={busy} onPress={()=>void read({offer:r.offer,proof:r.proof,accept:!r.responded})}/></View>)}</View>;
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
  studio: tr('buddyHost.experienceStudio'),
  radar: tr('buddyHost.nearbyRequestRadar'),
  insights: tr('buddyHost.privateProviderInsights'),
  staffing: tr('buddyHost.demandAndStaffing'),
  moderation: tr('buddyHost.studioModeration'),
  gaps: tr('buddy.bookIntoTripsGap'),
  introductions: tr('buddyHost.nextCityIntroductions'),
  feedback: tr('buddyHost.outingFeedback'),
  trials: tr('buddyHost.pilotOutcomes'),
};
const studioFields = {
  title: tr('buddyHost.experienceName'),
  audience: tr('buddyHost.whoItSuits'),
  market: tr('buddyHost.marketCity'),
  service: tr('buddyHost.serviceCategory'),
  hours: tr('buddyHost.durationHours'),
  feeMinor: tr('buddyHost.fixedFeeUsd'),
  capacity: tr('buddyHost.maximumParticipants'),
  itinerary: tr('buddyHost.itineraryOneStopPerLine'),
  meeting: tr('buddyHost.publicMeetingOptions'),
  includes: tr('buddyHost.includedExpensesOnePerLine'),
  excludes: tr('buddyHost.excludedExpensesOnePerLine'),
  addons: tr('buddyHost.optionalAddOnsPricesOnePerLine'),
  transport: tr('buddyHost.transport'),
  accessibility: tr('buddyHost.accessibility'),
  fallback: tr('buddyHost.weatherFallback'),
};
const gapFields = {
  city: tr('buddyHost.marketCity'),
  service: tr('buddyHost.serviceCategory'),
  startArea: tr('buddyHost.publicStartArea'),
  finishArea: tr('buddyHost.publicReturnArea'),
  goal: tr('buddyHost.whatWantDo'),
  budgetMinor: tr('buddyHost.totalBudgetUsd'),
  language: tr('buddyHost.language'),
  party: tr('buddyHost.participants'),
  minutes: tr('buddyHost.outingDurationMinutes'),
  transport: tr('buddyHost.transportNeeds'),
  accessibility: tr('buddyHost.accessibilityNeeds'),
  zone: tr('buddyHost.localTimeZone'),
};
/** The area comes with the chosen window; nobody types coordinates. */
const gapValues = { ...gapFields, areaLat: '', areaLng: '' };
const monthName = (month: string) => {
  const d = new Date(month + 'T12:00:00Z');
  return Number.isNaN(d.getTime()) ? month : monthTitle(d.getUTCFullYear(), d.getUTCMonth());
};
const monthBy = (month: string, step: number) => {
  const d = new Date(month + 'T12:00:00Z');
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + step, 1)).toISOString().slice(0, 10);
};
const ANSWERS: Record<string, string> = { yes: tr('common.yes'), no: tr('common.no'), skipped: tr('buddyHost.iWouldRatherNotSay'), unknown: tr('buddyHost.iDoNotKnow') };
const STUDIO_NUMBERS = ['hours', 'feeMinor', 'capacity'], GAP_NUMBERS = ['budgetMinor', 'party', 'minutes', 'areaLat', 'areaLng']; const previousMonth = () => {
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
const radarText = (f: Row) => JSON.stringify([!!f.enabled, !!f.notify, [...(f.services ?? [])].sort(), Number(plainNumber(String(f.radiusKm), 0)), Number(plainNumber(String(f.dailyLimit), 0)), f.opens, f.closes, f.zone]);
const split = (s: string) =>
  s
    .split('\n')
    .map((v) => v.trim())
    .filter(Boolean);
function values(f: Row, keys: Record<string, string>, numbers: string[], arrays: string[] = []) {
  return Object.fromEntries(
    Object.keys(keys).map((k) => [
      k,
      numbers.includes(k) ? numberIn(f, k) : arrays.includes(k) ? split(f[k] ?? '') : (TO_STORED[k] ?? String)(String(f[k] ?? '').trim()),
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
    if (!r.ok && noReply(r)) throw body === undefined ? new Error(tr('buddyHost.portavaDidNotAnswerPleaseTryAgain')) : new Unanswered();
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
      if (!(e instanceof Unanswered)) { setMsg(errorCopy(e, tr('buddyHost.unableCompleteAction'))); return; }
      setMsg(REPEAT_IS_SAFE); // each of these has its own id, or replaces what is stored
      if (['gaps', 'feedback'].includes(mode)) return; // nothing to read back, and a new read would empty the form
      const now = await refresh(true).then((stored) => ({ stored }), () => null);
      if (mode === 'radar' && now) setMsg(now.stored?.prefs && radarText(radarForm(now.stored.prefs)) === radarText(f) ? tr('buddyHost.radarSettingsSaved')
        : tr('buddyHost.portavaDidNotAnswerChangesNotSaved'));
      else setMsg(now ? tr('buddyHost.portavaDidNotAnswerSoMayMay') : bookingErrorCopy('no_answer'));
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
      service: word(a.service),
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
        setF((old) => ({ ...old, market: r.scope.market, service: word(r.scope.service), kind: r.scope.kind }));
    }
    if (mode === 'studio') setCatalog(await request('studio/catalog'));
    const d = await request(path);
    setData(d);
    if (mode === 'gaps' && recovery) {
      const old = await request('gap-outcome?booking=' + recovery);
      const opts = await request('gaps?trip=' + old.trip);
      setTrip(d.find((t: Row) => t.id === old.trip));
      setWindows(opts.windows);
      setF((s) => ({ ...s, ...inWords(old.receipt?.brief) }));
      setMsg(tr('buddyHost.reviewPublicBriefBeforeSharingAnother'));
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
      if (live) { setMsg(errorCopy(e, tr('buddyHost.thisCouldNotBeLoadedPleaseTryAgain'))); setUnread(true); }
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
    STUDIO_NUMBERS,
    ['itinerary', 'includes', 'excludes', 'addons'],
  );
  const brief = values(f, gapValues, GAP_NUMBERS);
  const chooseEdition = (r: Row) => {
    setSelection(r);
    setPreview(null);
    key.current = r.series;
    setF((old) => ({
      ...old,
      ...Object.fromEntries(
        Object.entries(inWords(r.content)).map(([k, v]) => [k, Array.isArray(v) ? v.join('\n') : String(v)]),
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
    setMsg(tr('buddyHost.edition', { edition: r.edition, state: word(r.state) }));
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
      {!!msg && <Text accessibilityLiveRegion="polite">{codeText(msg)}</Text>}
      {unread && action(tr('common.tryAgain'), async () => { await refresh(); setUnread(false); })}
      {mode === 'studio' && (
        <>
          {catalog
            .filter((c) => !(data ?? []).some((r: Row) => r.series === c.id))
            .map((c) => (
              <Action
                key={c.id}
                label={tr('buddyHost.createAnEditionOf', { title: c.title })}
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
                label={tr('buddyHost.edition2', { title: r.content.title, edition: r.edition, state: word(r.state) })}
                onPress={() => chooseEdition(r)}
              />
            ))}
          {selection && (
            <>
              <Text>{selection.review_note}</Text>
              <Action
                label={tr('buddyHost.startAnotherExperience')}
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
          <Action label={tr('buddyHost.previewTravelerEdition')} onPress={() => { const unread = unreadNumber(f, studioFields, STUDIO_NUMBERS); setMsg(unread ?? ''); if (!unread) setPreview(studio); }} />
          {preview && (
            <>
              <ProductTerms title={tr('buddyHost.travelerPreview')} value={preview} />
              {action(tr('buddyHost.saveNewDraft'), () => edit('save'))}
            </>
          )}
          {selection?.state === 'draft' &&
            action(tr('buddyHost.submitSavedEditionModeration'), () => edit('submit'))}
          {selection && action(tr('buddyHost.pausePublishedExperience'), () => edit('pause'))}
          {selection && action(tr('buddyHost.retireExperience'), () => edit('retire'))}
        </>
      )}
      {mode === 'moderation' && (
        <>
          {fields({ note: tr('buddyHost.reasonForRequestingChanges') })}
          {(data ?? []).map((r: Row) => (
            <View key={r.series + r.edition}>
              <ProductTerms title={tr('buddyHost.edition3', { edition: r.edition })} value={r.content} />
              {['approve', 'return'].map((a) =>
                action(a === 'approve' ? tr('buddyHost.approveAndPublish') : tr('buddyHost.requestChanges'), async () => {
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
            label={tr('buddyHost.showEligibleNearbyRequests')}
            value={!!f.enabled}
            onChange={(v) => put('enabled', v)}
          />
          <Toggle
            label={tr('buddyHost.notifyMeAboutNewRequests')}
            value={!!f.notify}
            onChange={(v) => put('notify', v)}
          />
          {fields({
            radiusKm: tr('buddyHost.radiusFromPublicServiceBaseKm'),
            zone: tr('buddyHost.timeZone'),
            opens: tr('buddyHost.notificationsStartHhMm'),
            closes: tr('buddyHost.notificationsEndHhMm'),
            dailyLimit: tr('buddyHost.maximumNotificationsPerDay'),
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
          {action(tr('buddyHost.saveRadarSettings'), async () => { const unread = unreadNumber(f, radarNumbers, Object.keys(radarNumbers)); if (unread) throw new Error(unread);
            await request('radar', {
              enabled: !!f.enabled,
              notify: !!f.notify,
              radiusKm: Number(plainNumber(String(f.radiusKm), 0)),
              zone: f.zone,
              opens: f.opens,
              closes: f.closes,
              dailyLimit: Number(plainNumber(String(f.dailyLimit), 0)),
              services: f.services ?? [],
            });
            setMsg(tr('buddyHost.radarSettingsSaved'));
          })}
          <Action
            label={tr('buddyHost.viewEligibleRequests')}
            onPress={() => router.push('/(rent-a-buddy)/buddy-dashboard/requests-inbox' as any)}
          />
        </>
      )}
      {['insights', 'staffing'].includes(mode) && (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm }}>
          <SmallButton label={tr('buddyHost.monthBefore')} disabled={busy} onPress={() => put('month', monthBy(f.month, -1))} />
          <Text style={{ fontWeight: '700', color: color.ink }}>{monthName(f.month)}</Text>
          <SmallButton label={tr('buddyHost.monthAfter')} disabled={busy || f.month >= monthBy(previousMonth(), 1)} onPress={() => put('month', monthBy(f.month, 1))} />
        </View>
      )}
      {mode === 'insights' && data && (
        <>
          <Text>{tr('buddyHost.offersSent', { offers: data.offers })}</Text>
          <Text>{tr('buddyHost.averageTimeSubmitOffer', { span: data.responseMinutes==null?tr('buddyHost.noOfferSentInThisMonth'):lengthWords(data.responseMinutes) })}</Text>
          <Text>{tr('buddyHost.offersAccepted', { accepted: data.accepted })}</Text>
          <Text>{tr('buddyHost.offersExpired', { expired: data.expired })}</Text>
          <Text>{tr('buddyHost.verifiedServiceTime', { span: lengthWords(Number(data.servedMinutes) || 0) })}</Text>
          <Text>{tr('buddyHost.unbookedBlocksPublishedSchedule')}</Text>
          {(data.gaps ?? []).map((g: Row) => (
            <Text key={g.date + g.block}>
              {factsLine(formatISODay(g.date, { weekday: 'short', month: 'short', day: 'numeric' }), BLOCKS[g.block] ?? word(g.block), g.zone && zoneWords(String(g.zone)))}
            </Text>
          ))}
          {!data.gaps?.length && <Text>{tr('buddyHost.noUnbookedBlocksNext30Days')}</Text>}
          <Text>{tr('buddyHost.localUnmetDemand')}</Text>
          {data.unmetDemand?.length ? (
            data.unmetDemand.map((d: Row) => (
              <Text key={d.service}>
                {tr('buddyHost.travelers', { service: buddyServiceName(d.service), count: d.travelers })}
              </Text>
            ))
          ) : (
            <Text>{tr('buddyHost.tooFewTravelersAskedToShowNumbers')}</Text>
          )}
        </>
      )}
      {mode === 'staffing' && (
        <>
          {fields({ staffAction: tr('buddyHost.staffingOrRecruitmentAction') })}
          {data?.demand?.map((d: Row) => (
            <View key={d.market + d.service}>
              <Text>
                {tr('buddyHost.travelers2', { market: d.market, service: word(d.service), count: d.travelers })}
              </Text>
              {action(tr('buddyHost.takeOwnership'), async () => {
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
                {factsLine(r.market, r.action, r.state === 'open' ? tr('buddyHost.caseOpen') : word(r.state))}
              </Text>
              {r.state === 'open' &&
                action(tr('buddyHost.markActionCompleted'), async () => {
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
          {!recovery && !trip && <Text>{tr('buddyHost.chooseTripToSeeFreeTime')}</Text>}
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
            <Text>{tr('buddyHost.noTripYetThatThisCanFill')}</Text>
          )}
          {trip && (
            <Text>
              {windows.length
                ? tr('buddyHost.availableWindowsBeforeNextCommitment', { title: trip.title })
                : tr('buddyHost.tripHasNoFreeTimeForBuddy', { title: trip.title })}
            </Text>
          )}
          {windows.map((w) =>
            action(
              tr('buddyHost.fromTo', { from: dayTime(w.start), to: dayTime(w.end) }),
              async () => {
                chooseWindow(w);
              },
            ),
          )}
          {enroll?.arm === 'ordinary' && (
            <Action label={tr('buddyHost.browseBuddies')} onPress={() => router.push('/(rent-a-buddy)' as any)} />
          )}
          {enroll?.arm === 'gap' && (
            <>
              <WhenInput label={tr('events.start')} value={String(f.startsAt ?? '')} set={(v) => put('startsAt', v)} testID="gap-start" />
              <WhenInput label={tr('buddyBooking.firmReturn')} value={String(f.returnBy ?? '')} set={(v) => put('returnBy', v)} testID="gap-return" />
              {fields(gapFields)}
              <Text>
                {tr('buddyHost.choosePublicAreasEverythingSharedBrief')
}
              </Text>
              <Action
                label={tr('buddyHost.previewSharedBrief')}
                disabled={!(Number.isInteger(brief.budgetMinor) && Number(brief.budgetMinor) > 0)}
                onPress={() => { const unread = unreadNumber(f, gapFields, GAP_NUMBERS.filter((k) => k in gapFields)); setMsg(unread ?? ''); if (!unread) setPreview({ ...brief, returnBy: f.returnBy, opens_at: f.startsAt }); }}
              />
              {preview && (
                <>
                  <ProductTerms title={tr('buddyHost.whatBuddiesWillSee')} value={preview} />
                  {action(tr('buddyHost.approveAndSendBrief'), async () => {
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
                    setMsg(tr('buddyHost.requestSent'));
                  })}
                </>
              )}
              {enroll.request_id && (
                <Action
                  label={tr('buddyHost.reviewOutingProposals')}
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
              {fields({ market: tr('buddyHost.destinationCity'), service: tr('buddyHost.serviceNeeded') })}
              <Toggle
                label={tr('buddyHost.requestNextCityIntroductionAfterMyCompleted')}
                value={f.kind === 'next_city'}
                onChange={(v) => put('kind', v ? 'next_city' : 'referral')}
              />
              {action(tr('buddyHost.askMyBuddyRecommendation'), async () => {
                const result = await request('referral-request', {
                  booking,
                  market: storedCity(f.market ?? ''),
                  service: storedCategory(f.service ?? ''),
                  kind: f.kind ?? 'referral',
                  active: true,
                });
                if (result.discovery) {
                  router.push({
                    pathname: '/(rent-a-buddy)/search',
                    params: { city: storedCity(f.market ?? ''), category: storedCategory(f.service ?? '') },
                  } as any);
                  return;
                }
                await refresh();
                setMsg(tr('buddyHost.yourBuddyCanSuggestSomeoneApproveWhat'));
              })}
              {referral.scope?.active &&
                action(tr('buddyHost.withdrawRecommendationRequest'), async () => {
                  await request('referral-request', { booking, ...referral.scope, active: false });
                  await refresh();
                })}
            </>
          )}
          {booking && referral && !referral.isTraveler && referral.scope?.active && (
            <>
              <Text>
                {tr('buddyHost.travelerRequested', { market: referral.scope.market, service: buddyServiceName(referral.scope.service) })}
              </Text>
              {action(tr('buddyHost.findQualifiedColleagues'), async () => {
                setColleagues(await request('colleagues?booking=' + booking));
              })}
              {colleagues.map((b) =>
                action(tr('buddyHost.suggest', { name: b.name }), async () => {
                  await request('introductions', {
                    id: uuid.v4(),
                    booking,
                    recipient: b.id,
                    market: referral.scope.market,
                    service: referral.scope.service,
                    action: 'suggest',
                  });
                  await refresh();
                  setMsg(tr('buddyHost.suggestionSentTraveler'));
                }),
              )}
            </>
          )}
          {data?.length === 0 && (
            <Text>
              {tr('buddyHost.noIntroductionsYetAskYourBuddy')}
            </Text>
          )}
          {(data ?? []).map((r: Row) => (
            <View key={r.id} style={{ gap: space.sm }}>
              <Text>
                {factsLine(r.buddyName, r.market, r.service && buddyServiceName(r.service), INTRO_STATE[r.state] ?? word(r.state))}
              </Text>
              {r.shared && <ProductTerms title={tr('buddyHost.approvedIntroduction')} value={r.shared} />}
              {r.role === 'traveler' && !!r.buddyName?.trim() && r.state === 'suggested' && (
                <>
                  {fields({ name: tr('buddyHost.nameToShare'), goal: tr('buddyHost.goalToShare'), language: tr('buddyHost.languageToShare') })}
                  <Action
                    label={tr('buddyHost.previewIntroduction')}
                    onPress={() =>
                      setPreview({ id: r.id, name: f.name, goal: f.goal, language: storedLanguages(f.language ?? '') })
                    }
                  />
                  {preview && preview.id === r.id && (
                    <>
                      <ProductTerms title={tr('buddyHost.shareWith2', { buddyName: r.buddyName })} value={preview} />
                      {action(tr('buddyHost.approveIntroduction'), () =>
                        introAct(r, 'approve', {
                          name: preview.name,
                          goal: preview.goal,
                          language: preview.language,
                        }),
                      )}
                    </>
                  )}
                  {action(tr('buddyHost.declineSuggestion'), () => introAct(r, 'decline'))}
                </>
              )}
              {r.role === 'traveler' &&
                r.state === 'requested' &&
                action(tr('buddyHost.withdrawIntroduction'), () => introAct(r, 'withdraw'))}
              {r.role === 'recipient' && r.state === 'requested' && (
                <>
                  {action(tr('buddyHost.acceptIntroduction'), () => introAct(r, 'accept'))}
                  {action(tr('buddyHost.declineIntroduction'), () => introAct(r, 'decline'))}
                </>
              )}
              {r.buddyId && (
                <Action
                  label={tr('buddyHost.reviewASeparateBooking')}
                  onPress={() =>
                    router.push({
                      pathname: '/(rent-a-buddy)/checkout',
                      params: { buddyId: r.buddyId, exactService: r.service },
                    } as any)
                  }
                />
              )}
              {r.threadId &&
                action(tr('buddyHost.reportUnwantedIntroductionContact'), async () => {
                  await request('unwanted-contact', { id: r.id });
                  setMsg(tr('buddyHost.contactReportRecorded'));
                })}
              {r.threadId && (
                <Action
                  label={tr('buddyHost.openPrivateConversation')}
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
          {!data?.outcomes?.length && <Text>{tr('buddyHost.noAssignedPilotParticipants')}</Text>}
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
                    {k.replace(/([A-Z])/g, ' $1')} · {v == null ? tr('common.unknown') : String(v)}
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
              <Text>{k === 'goals' ? tr('buddyHost.didAchieveOutingGoals') : tr('buddyHost.didReturnTime')}</Text>
              {['yes', 'no', 'skipped', 'unknown'].map((v) => (
                <Toggle key={v} label={ANSWERS[v]!} value={f[k] === v} onChange={() => put(k, v)} />
              ))}
            </View>
          ))}
          {action(tr('buddyHost.saveOptionalFeedback'), async () => {
            await request('gap-feedback', {
              booking,
              goals: f.goals ?? 'skipped',
              onTime: f.onTime ?? 'skipped',
            });
            setMsg(tr('buddyHost.thankYouYourAnswersAreSaved'));
          })}
        </>
      )}
    </FormScrollView>
    </View>
  );
}

/** A city, a kind of Buddy and a language are typed in the person's own words. The server compares the stored ones. */
const TO_STORED: Record<string, (typed: string) => string> = { market: storedCity, city: storedCity, service: storedCategory, language: storedLanguage };
/** A code as a word. These answers have no types: a missing code must not end the screen. */
const word = (code: unknown): string => (code ? codeText(String(code)) : '');
/** What is stored, as the person reads and types it: for a form that opens with it. */
const inWords = (stored: Row | null = null): Row =>
  Object.fromEntries(Object.entries(stored ?? {}).map(([k, v]) => [k, k === 'service' || k === 'language' ? word(v) : v]));

/** One number of a form. The length of an outing has decimals, cents and people have none; a stored place comes as a number. */
function numberIn(f: Row, k: string): number {
  if (/^area/.test(k)) return parseTypedCoordinate(f[k]) ?? NaN;
  return Number(plainNumber(String(f[k] ?? ''), k === 'hours' ? 2 : 0));
}
/** What to say about the first of these fields whose text is no number; null when all are fine. */
function unreadNumber(f: Row, labels: Record<string, string>, numbers: string[]): string | null {
  const k = numbers.find((name) => !(numberIn(f, name) >= 0));
  return k ? numberNeeded(labels[k]!, k === 'hours' ? 1 : k.endsWith('Minor') ? 2 : 0) : null;
}
const radarNumbers = { radiusKm: tr('buddyHost.radiusFromPublicServiceBaseKm'), dailyLimit: tr('buddyHost.maximumNotificationsPerDay') };
