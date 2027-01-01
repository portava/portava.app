/**
 * Rent a Buddy — Admin Rollout Dashboard
 *
 * Screens: city rollout board, QA checklist, beta access manager,
 * global pause controls, metrics, and audit log.
 */
import React, { useState, useCallback, useEffect, useRef } from 'react';
import { ActivityIndicator, Alert, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { ArrowRight, BarChart3, Check, ChevronDown, ChevronRight, ChevronUp, FlaskConical, Globe, Pause, Play, Plus, UserPlus, UserX, X, type LucideIcon } from 'lucide-react-native';
import {
  AdminActions, AdminButton, AdminConfirmBar, AdminEmpty, AdminError, AdminFacts, AdminField, AdminLoading, AdminNotice, AdminPanel, AdminRow, AdminScroll, AdminSwitch, StatusWord, adminLook, inWords,
  type AdminTone,
} from '../../../src/components/admin/AdminKit';
import { RabAdminScaffold, RabAdminStale } from '../../../src/components/rentabuddy/RabAdminScaffold';
import { brand } from '../../../src/theme/brand';
import { space } from '../../../src/theme/tokens';
import { ReasonPromptModal } from '../../../src/components/ReasonPromptModal';
import { supabase } from '../../../src/lib/supabase';
import { useOneAtATime } from '../../../src/hooks/useOneAtATime';
import { answerWithin, CHANGE_ANSWER_MS, READ_ANSWER_MS } from '../../../src/lib/answerWithin';

const API_BASE = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';

async function authHeaders(): Promise<Record<string, string>> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

type Answer<T> = { ok: true; data: T } | { ok: false; error: string; /** The server's word for a refusal. */ code?: string; /** A change that may have been made. */ uncertain?: boolean };
/** Every request ends. A change without an answer is neither made nor refused. */
function apiFetch<T>(path: string, opts: RequestInit = {}): Promise<Answer<T>> {
  const late: Answer<T> = opts.method ? { ok: false, error: 'no_answer', uncertain: true } : { ok: false, error: 'network_error' };
  return answerWithin(opts.method ? CHANGE_ANSWER_MS : READ_ANSWER_MS, (signal) => send<T>(path, { ...opts, signal }, late), late);
}

/** For the changes that only read their list again: says when one was refused or got no answer. */
async function change(path: string, opts: RequestInit): Promise<Answer<unknown>> {
  const r = await apiFetch<unknown>(path, opts);
  if (!r.ok) Alert.alert(...changeNotice(r, 'Not saved', 'Please try again.'));
  return r;
}

async function send<T>(path: string, opts: RequestInit, late: Answer<T>): Promise<Answer<T>> {
  try {
    const headers = await authHeaders();
    if (opts.signal?.aborted) return late; // never send a late request
    const res = await fetch(`${API_BASE}${path}`, { ...opts, headers: { ...headers, ...(opts.headers as any) } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok && (res.status === 502 || res.status === 504) && !(body as any)?.message) return late;
    if (!res.ok) return { ok: false, error: (body as any)?.message ?? `HTTP ${res.status}`, code: (body as any)?.error };
    return { ok: true, data: body as T };
  } catch (e: any) {
    return opts.method ? late : { ok: false, error: e?.message ?? 'network_error' };
  }
}

type CityStatus = 'disabled' | 'waitlist_only' | 'buddy_applications_open' | 'internal_testing' | 'beta_testing' | 'public_mvp' | 'paused' | 'suspended';

const STATUS_LOOK: Record<CityStatus, { tone: AdminTone; icon?: LucideIcon }> = {
  disabled:               { tone: 'off' },
  waitlist_only:          { tone: 'wait' },
  buddy_applications_open:{ tone: 'on', icon: UserPlus },
  internal_testing:       { tone: 'on', icon: FlaskConical },
  beta_testing:           { tone: 'on', icon: FlaskConical },
  public_mvp:             { tone: 'good', icon: Globe },
  paused:                 { tone: 'bad', icon: Pause },
  suspended:              { tone: 'bad' },
};

const STATUS_LABEL: Record<CityStatus, string> = {
  disabled:               'Disabled',
  waitlist_only:          'Waitlist only',
  buddy_applications_open:'Applications open',
  internal_testing:       'Internal test',
  beta_testing:           'Beta',
  public_mvp:             'Live',
  paused:                 'Paused',
  suspended:              'Suspended',
};

/** Where a paused city can go back to, least open first. */
const RESUME_TO = ['waitlist_only', 'buddy_applications_open', 'internal_testing', 'beta_testing', 'public_mvp'] as const;

type Tab = 'cities' | 'beta' | 'qa' | 'controls' | 'audit';

const CityState = ({ status }: { status: CityStatus }) => <StatusWord {...STATUS_LOOK[status]} label={STATUS_LABEL[status] ?? inWords(String(status))} />;

// ── City Rollout Board ────────────────────────────────────────────────────────

function CityBoard() {
  const [cities, setCities] = useState<any[]>([]);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [newCity, setNewCity] = useState('');
  const [adding, setAdding] = useState(false);
  const [overrideCity, setOverrideCity] = useState<string | null>(null);
  const [overrideReason, setOverrideReason] = useState('');
  const [resuming, setResuming] = useState<{ id: string; to?: CityStatus; ask?: true } | null>(null); // the override is for this Resume. `ask`: the server does not know where to
  const unanswered = useRef(new Map<string, string>()); // of every city whose override got no answer: the reason that was sent, for the next try there
  const [cityMetrics, setCityMetrics] = useState<Record<string, any>>({});
  const [metricsLoading, setMetricsLoading] = useState<string | null>(null);
  const [metricsExpanded, setMetricsExpanded] = useState<string | null>(null);
  // Ref-based guard: prevents a second Alert confirm from firing a duplicate
  // POST while the first pause request is already in flight.
  const pausingRef = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    const r = await apiFetch<{ cities: any[] }>('/api/admin/rent-buddy/rollout/cities');
    setLoading(false);
    setFailed(!r.ok);
    if (r.ok) setCities(r.data.cities);
  }, []);

  useEffect(() => { load(); }, [load]);

  const once = useOneAtATime(); // the server moves the city one status further for every request
  const advance = (id: string, reason?: string) => once(async () => {
    const r = await apiFetch<any>(`/api/admin/rent-buddy/rollout/cities/${id}/advance-status`, {
      method: 'POST',
      body: JSON.stringify({ fromStatus: cities.find((c) => c.id === id)?.status, ...(reason && { overrideReason: reason }) }), // what is on the screen
    });
    if (!r.ok) {
      if ((r as any).error === 'qa_not_passed' || r.error?.includes('QA')) {
        askReason(id, null);
      } else {
        if (r.code === 'conflict') await load(); // a colleague moved it meanwhile
        if (noReply(r)) { if (reason) unanswered.current.set(id, reason); await load(); } // a second press would move the city one status further
        Alert.alert(...changeNotice(r, 'There was a problem', undefined, 'Rumazi did not answer, so the city may or may not have moved to its next status. Look at its status before you advance it.'));
      }
    } else {
      await load();
    }
    if (reason) setOverrideCity((open) => (open === id ? null : open)); // here, so that a press that was dropped closes nothing
  });

  const nameOf = (id: string): string => cities.find((c) => c.id === id)?.city ?? 'this city';
  /** Going live takes the checklist, or a reason. */
  function askReason(id: string, resume: { id: string; to?: CityStatus } | null) {
    Alert.alert('QA Not Passed', `All QA checklist items must be passed before ${nameOf(id)} goes live. Provide an override reason to bypass.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Override with reason',
        style: 'destructive',
        onPress: () => {
          setOverrideReason(unanswered.current.get(id) ?? ''); unanswered.current.delete(id);
          setResuming(resume); setOverrideCity(id);
        },
      },
    ]);
  }

  const pause = (id: string) => {
    // Ignore the call entirely while a pause POST is already in flight.
    if (pausingRef.current) return;
    Alert.alert(`Pause ${nameOf(id)}?`, 'New bookings there will be blocked. Existing confirmed bookings remain accessible.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Pause', style: 'destructive',
        onPress: async () => {
          // Guard against two stacked alerts both confirming before the first
          // POST completes.
          if (pausingRef.current) return;
          pausingRef.current = true;
          try {
            await change(`/api/admin/rent-buddy/rollout/cities/${id}/pause`, { method: 'POST', body: '{}' });
          } finally {
            pausingRef.current = false;
          }
          load();
        },
      },
    ]);
  };

  /** The city goes back to where it was before the pause: the server knows. `to` only where it does not. */
  const resume = (id: string, to?: CityStatus, reason?: string) => once(async () => {
    const r = await apiFetch(`/api/admin/rent-buddy/rollout/cities/${id}/resume`, { method: 'POST', body: JSON.stringify({ ...(to && { resumeStatus: to, chosen: true }), ...(reason && { overrideReason: reason }) }) });
    setResuming((was) => (was?.id === id ? null : was)); if (reason) setOverrideCity((open) => (open === id ? null : open));
    if (!r.ok && r.code === 'resume_status_needed') { setResuming({ id, ask: true }); return; }
    if (!r.ok && r.code === 'qa_not_passed') { askReason(id, { id, to }); return; }
    if (!r.ok) {
      if (noReply(r) && reason) unanswered.current.set(id, reason);
      Alert.alert(...changeNotice(r, 'Not saved', 'Please try again.'));
    }
    await load();
  });

  const fetchMetrics = useCallback(async (cityId: string) => {
    if (metricsExpanded === cityId) { setMetricsExpanded(null); return; }
    if (cityMetrics[cityId]) { setMetricsExpanded(cityId); return; }
    setMetricsLoading(cityId);
    const r = await apiFetch<any>(`/api/admin/rent-buddy/rollout/cities/${cityId}/metrics`);
    setMetricsLoading(null);
    if (r.ok) {
      setCityMetrics(prev => ({ ...prev, [cityId]: r.data }));
      setMetricsExpanded(cityId);
    } else {
      Alert.alert('Metrics Error', bookingErrorCopy(r.error, 'Could not load metrics.'));
    }
  }, [cityMetrics, metricsExpanded]);

  const addCity = async () => {
    if (!newCity.trim()) return;
    setAdding(true);
    const r = await change('/api/admin/rent-buddy/rollout/cities', { method: 'POST', body: JSON.stringify({ city: newCity.trim() }) });
    if (r.ok) setNewCity('');
    setAdding(false);
    load();
  };

  if (loading) return <AdminLoading label="Loading the cities" />;

  if (failed && !cities.length) return <AdminError title="Couldn't load the cities" onRetry={() => { void load(); }} />;

  return (
    <View style={look.stack}>
      <RabAdminStale show={failed} onRetry={() => { void load(); }} />
      {/* Add city */}
      <View style={look.add}>
        <AdminField box={look.addField} label="City to add" placeholder="Add city…" value={newCity} onChangeText={setNewCity} />
        <AdminButton label="Add" large icon={Plus} tone="primary" busy={adding} onPress={addCity} disabled={adding} />
      </View>

      {/* Override dialog */}
      {overrideCity && (
        <AdminPanel urgent>
          <AdminField label="QA override reason (required)" placeholder="Enter override justification…" value={overrideReason} onChangeText={setOverrideReason} multiline />
          <AdminConfirmBar actions={<>
            <AdminButton tone="clear" label="Cancel" onPress={() => { setOverrideCity(null); setOverrideReason(''); setResuming(null); }} />
            <AdminButton tone="paper" label="Confirm override"
              onPress={() => { if (overrideReason.trim()) void (resuming && resuming.id === overrideCity ? resume(overrideCity, resuming.to, overrideReason) : advance(overrideCity, overrideReason)); }}
              disabled={!overrideReason.trim()}
            />
          </>}>{cities.find((c) => c.id === overrideCity)?.city ?? 'This city'} goes on without a passed QA checklist.</AdminConfirmBar>
        </AdminPanel>
      )}

      {cities.map(city => {
        const open = expanded === city.id, metrics = metricsExpanded === city.id ? cityMetrics[city.id] : undefined, Chevron = open ? ChevronUp : ChevronDown;
        return (
          <AdminPanel key={city.id}>
            <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} aria-expanded={open} style={({ pressed }) => [look.city, pressed && look.pressed]} onPress={() => setExpanded(e => e === city.id ? null : city.id)}>
              <View style={look.cityWords}>
                <Text style={adminLook.title}>{city.city}{city.country ? `, ${city.country}` : ''}</Text>
                <CityState status={city.status} />
              </View>
              <Chevron size={22} color={brand.ink} strokeWidth={2.3} />
            </Pressable>

            {open && (
              <>
                {city.target_launch_date && (
                  <Text style={adminLook.meta}>Target launch: {city.target_launch_date}</Text>
                )}
                {city.notes && <Text style={adminLook.body}>{city.notes}</Text>}

                <AdminActions>
                  <AdminButton tone="primary" icon={ChevronRight} label="Advance" accessibilityLabel={`Advance. ${city.city}`} disabled={failed} onPress={() => { void advance(city.id); }} />
                  {city.status !== 'paused'
                    ? <AdminButton tone="danger" icon={Pause} label="Pause" accessibilityLabel={`Pause. ${city.city}`} onPress={() => pause(city.id)} />
                    : <AdminButton tone="primary" icon={Play} label="Resume" accessibilityLabel={`Resume. ${city.city}`} onPress={() => resume(city.id)} />}
                  <AdminButton icon={BarChart3} busy={metricsLoading === city.id} label={metricsLoading !== city.id && metricsExpanded === city.id ? 'Hide metrics' : 'Metrics'} accessibilityLabel={`${metricsLoading !== city.id && metricsExpanded === city.id ? 'Hide metrics' : 'Metrics'}. ${city.city}`} onPress={() => fetchMetrics(city.id)} />
                </AdminActions>

                {resuming?.ask && resuming.id === city.id && city.status === 'paused' && (
                  <View style={look.group}>
                    <Text style={adminLook.label}>Which status does the city go back to?</Text>
                    <AdminActions style={look.flat}>
                      {RESUME_TO.map((status) => <AdminButton key={status} label={STATUS_LABEL[status]} onPress={() => { void resume(city.id, status); }} />)}
                    </AdminActions>
                  </View>
                )}

                {metrics && (
                  <AdminPanel style={look.metrics}>
                    <Text accessibilityRole="header" style={adminLook.title}>City metrics</Text>
                    <StatusWord tone={metrics.graduationReady ? 'good' : 'bad'} icon={metrics.graduationReady ? Check : X} label={metrics.graduationReady ? 'Ready for graduation' : 'Not yet ready for graduation'} />

                    <Text style={adminLook.label}>Graduation checklist</Text>
                    {Object.entries(metrics.graduationChecklist ?? {}).map(([key, val]: [string, any]) => (
                      <StatusWord key={key} tone={val ? 'good' : 'bad'} icon={val ? Check : X} label={key} />
                    ))}
                    {metrics.ownBookingsLeftOut ? <AdminNotice tone="warn">You have bookings in this city. Disputes and safety reports on them are not shown to you, so the two checks about open disputes and critical flags stay red for you. Ask another administrator.</AdminNotice> : null}

                    <AdminFacts columns facts={[
                      ['Real bookings', metrics.bookings?.real ?? 0],
                      ['Test bookings', metrics.bookings?.test ?? 0],
                      ['Completed bookings', metrics.bookings?.completed ?? 0],
                      ['Revenue', `$${(metrics.revenue?.totalUsd ?? 0).toFixed(2)}`],
                      ['Average rating of released reviews', metrics.qualityMetrics?.avgRating != null ? Number(metrics.qualityMetrics.avgRating).toFixed(1) : 'Not known'],
                      ['Repeat rate', `${Math.round((metrics.qualityMetrics?.repeatRate ?? 0) * 100)}%`],
                    ]} />
                  </AdminPanel>
                )}
              </>
            )}
          </AdminPanel>
        );
      })}
      {cities.length === 0 && <AdminEmpty icon={Globe} message="No cities configured yet." />}
    </View>
  );
}

// ── Beta Access Manager ───────────────────────────────────────────────────────

function BetaManager() {
  const [entries, setEntries] = useState<any[]>([]);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [userId, setUserId] = useState('');
  const [city, setCity] = useState('');
  const [granting, setGranting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const r = await apiFetch<{ betaAccess: any[] }>('/api/admin/rent-buddy/beta-access');
    setLoading(false);
    setFailed(!r.ok);
    if (r.ok) setEntries(r.data.betaAccess);
  }, []);

  useEffect(() => { load(); }, [load]);

  const grant = async () => {
    if (!userId.trim() || !city.trim()) return;
    setGranting(true);
    const r = await change('/api/admin/rent-buddy/beta-access', {
      method: 'POST',
      body: JSON.stringify({ userId: userId.trim(), city: city.trim(), accessType: 'invited' }),
    });
    if (r.ok) { setUserId(''); setCity(''); }
    setGranting(false);
    load();
  };

  const revoke = async (entry: { id: string; user_id?: string | null; city?: string | null }) => {
    Alert.alert('Revoke beta access?', `${entry.user_id ? `User ${entry.user_id}` : 'This user'} will immediately lose beta access${entry.city ? ` in ${entry.city}` : ''}.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Revoke', style: 'destructive',
        onPress: async () => {
          await change(`/api/admin/rent-buddy/beta-access/${entry.id}/revoke`, { method: 'POST', body: '{}' });
          load();
        },
      },
    ]);
  };

  if (loading) return <AdminLoading label="Loading the beta access list" />;

  return (
    <View style={look.stack}>
      <AdminPanel>
        <Text accessibilityRole="header" style={adminLook.title}>Grant beta access</Text>
        <View style={adminLook.fields}>
          <AdminField box={adminLook.fieldHalf} label="User ID" placeholder="User ID" value={userId} onChangeText={setUserId} />
          <AdminField box={adminLook.fieldHalf} label="City" placeholder="City" value={city} onChangeText={setCity} />
        </View>
        <AdminActions>
          <AdminButton tone="main" icon={UserPlus} label={granting ? 'Granting…' : 'Grant access'} onPress={grant} disabled={granting || !userId.trim() || !city.trim()} />
        </AdminActions>
      </AdminPanel>

      {failed && !entries.length ? <AdminError title="Couldn't load the beta access list" onRetry={() => { void load(); }} /> : <RabAdminStale show={failed} onRetry={() => { void load(); }} />}
      <View>
        {entries.map(e => (
          <AdminRow key={e.id} title={<Text style={adminLook.bodyStrong} numberOfLines={1}>{e.user_id}</Text>} sub={`${e.city} · ${inWords(String(e.access_type))}`}
            status={<StatusWord state={e.status} tone={e.status === 'active' ? 'good' : 'bad'} />}
            right={e.status === 'active' ? <AdminButton tone="danger" icon={UserX} label="Revoke" accessibilityLabel={`Revoke. User ${String(e.user_id).slice(0, 8)}, ${e.city}`} onPress={() => revoke(e)} /> : undefined}
          />
        ))}
      </View>
      {!failed && entries.length === 0 && <AdminEmpty message="No beta access grants yet." />}
    </View>
  );
}

// ── Global Controls Panel ─────────────────────────────────────────────────────

function GlobalControlsPanel() {
  const [controls, setControls] = useState<any>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // Ref-based guard: prevents a second toggle (or a stacked Alert confirm)
  // from firing a duplicate PATCH while one is already in flight.
  const savingRef = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    const r = await apiFetch<{ controls: any }>('/api/admin/rent-buddy/global-controls');
    setLoading(false);
    setFailed(!r.ok);
    if (r.ok) setControls(r.data.controls);
  }, []);

  useEffect(() => { load(); }, [load]);

  const toggle = (field: string, val: boolean) => {
    // Ignore the flip entirely while a save is already in flight.
    if (savingRef.current) return;
    const msg = val ? `Enable "${field.replace(/_/g, ' ')}"?` : `Disable "${field.replace(/_/g, ' ')}"?`;
    Alert.alert('Confirm', msg, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Confirm',
        style: val ? 'destructive' : 'default',
        onPress: async () => {
          // Guard against two stacked alerts both confirming before the first
          // PATCH completes.
          if (savingRef.current) return;
          savingRef.current = true;
          setSaving(true);
          try {
            await change('/api/admin/rent-buddy/global-controls', { method: 'PATCH', body: JSON.stringify({ [field]: val }) });
          } finally {
            savingRef.current = false;
            setSaving(false);
          }
          load();
        },
      },
    ]);
  };

  if (!loading && failed && !controls) return <AdminError title="Couldn't load the global controls" onRetry={() => { void load(); }} />;
  if (loading || !controls) return <AdminLoading label="Loading the global controls" />;

  const CONTROLS = [
    { field: 'all_bookings_paused',   label: 'Pause ALL bookings',       desc: 'Blocks all new bookings globally. Existing confirmed bookings stay accessible.' },
    { field: 'applications_paused',   label: 'Pause Buddy applications',  desc: 'Prevents new Buddy applications globally.' },
    { field: 'cash_balance_paused',   label: 'Pause cash balance',        desc: 'Blocks deposit+cash payment mode globally.' },
    { field: 'nightlife_paused',      label: 'Pause nightlife category',  desc: 'Blocks nightlife bookings globally.' },
    { field: 'force_full_in_app',     label: 'Force full in-app payment', desc: 'All bookings must use full in-app payment.' },
    { field: 'force_public_meetup',   label: 'Force public meetup',       desc: 'All meetups must be at public locations.' },
  ] as const;

  return (
    <View style={look.stack}>
      <RabAdminStale show={failed} onRetry={() => { void load(); }} />
      {CONTROLS.some((c) => !!controls[c.field]) ? <AdminNotice tone="stop" title="On for everybody">{CONTROLS.filter((c) => !!controls[c.field]).map((c) => c.label).join('\n')}</AdminNotice> : null}
      {saving && <ActivityIndicator accessible accessibilityLabel="Saving" color={brand.ink} />}
      {CONTROLS.map(c => (
        <AdminPanel key={c.field}>
          <AdminSwitch stops label={c.label} hint={c.desc} value={!!controls[c.field]} onValueChange={(val) => toggle(c.field, val)} disabled={saving} />
        </AdminPanel>
      ))}
    </View>
  );
}

// ── QA Checklist Panel ────────────────────────────────────────────────────────

/** The checklist carries the id of the city's rollout, not the name of the city. */
const rolloutOf = (checklist: { city_rollout_id?: string | null } | undefined) => `City rollout ${checklist?.city_rollout_id ? `${checklist.city_rollout_id.slice(0, 8)}…` : 'not known'}`;

function QAPanel() {
  const [checklists, setChecklists] = useState<any[]>([]);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  // Cross-platform failure-reason prompt (Alert.prompt is iOS-only — a
  // silent no-op on Android/web).
  const [failTarget, setFailTarget] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const r = await apiFetch<{ checklists: any[] }>('/api/admin/rent-buddy/qa/checklists');
    setLoading(false);
    setFailed(!r.ok);
    if (r.ok) setChecklists(r.data.checklists);
  }, []);

  useEffect(() => { load(); }, [load]);

  const markPassed = async (id: string) => {
    await change(`/api/admin/rent-buddy/qa/checklists/${id}/mark-passed`, { method: 'POST', body: '{}' });
    load();
  };

  const failInFlight = useRef(false);

  const markFailed = (id: string) => {
    if (failInFlight.current) return; // in-flight guard: don't reopen the prompt mid-request
    setFailTarget(id);
  };

  const submitFailure = async (reason: string) => {
    const id = failTarget;
    setFailTarget(null);
    if (!id || !reason || failInFlight.current) return;
    failInFlight.current = true;
    try {
      await change(`/api/admin/rent-buddy/qa/checklists/${id}/mark-failed`, { method: 'POST', body: JSON.stringify({ reason }) });
      load();
    } finally {
      failInFlight.current = false;
    }
  };

  if (loading) return <AdminLoading label="Loading the QA checklists" />;

  const ITEMS = [
    'policy_scan_passed', 'safety_flow_passed', 'booking_flow_passed', 'telegraph_passed',
    'trust_score_passed', 'payment_flow_passed', 'moderation_passed', 'waitlist_flow_passed', 'buddy_application_passed',
  ];

  return (
    <View style={look.stack}>
      {failed && !checklists.length ? <AdminError title="Couldn't load the QA checklists" onRetry={() => { void load(); }} /> : <RabAdminStale show={failed} onRetry={() => { void load(); }} />}
      {checklists.map(cl => (
        <AdminPanel key={cl.id}>
          <View style={look.head}>
            <Text accessibilityRole="header" style={adminLook.title}>{rolloutOf(cl)}</Text>
            <StatusWord state={cl.checklist_status} tone={cl.checklist_status === 'passed' ? 'good' : cl.checklist_status === 'failed' ? 'bad' : 'wait'} />
          </View>
          <AdminFacts columns facts={ITEMS.map(item => [inWords(item.replace(/_passed$/, '')), <StatusWord key={item} tone={cl[item] ? 'good' : 'off'} label={cl[item] ? 'Passed' : 'Not passed'} />] as const)} />
          <AdminActions>
            <AdminButton tone="primary" icon={Check} label="Mark all passed" accessibilityLabel={`Mark all passed. ${rolloutOf(cl)}`} onPress={() => markPassed(cl.id)} />
            <AdminButton tone="danger" icon={X} label="Mark failed" accessibilityLabel={`Mark failed. ${rolloutOf(cl)}`} onPress={() => markFailed(cl.id)} />
          </AdminActions>
        </AdminPanel>
      ))}
      {!failed && checklists.length === 0 && <AdminEmpty message="No QA checklists yet." detail="Create city rollouts first." />}

      <ReasonPromptModal
        visible={failTarget != null}
        title="Mark failed" about={failTarget ? rolloutOf(checklists.find((cl) => cl.id === failTarget)) : null}
        message="Enter failure reason:"
        confirmLabel="Mark failed"
        destructive
        onCancel={() => setFailTarget(null)}
        onSubmit={submitFailure}
      />
    </View>
  );
}

// ── Audit Log ─────────────────────────────────────────────────────────────────

function AuditLogPanel() {
  const [logs, setLogs] = useState<any[]>([]);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    const r = await apiFetch<{ logs: any[] }>('/api/admin/rent-buddy/audit-log');
    setLoading(false);
    setFailed(!r.ok);
    if (r.ok) setLogs(r.data.logs);
  }, []);

  useEffect(() => { load(); }, [load]);

  if (loading) return <AdminLoading label="Loading the audit log" />;

  return (
    <View>
      {failed && !logs.length ? <AdminError title="Couldn't load the audit log" onRetry={() => { void load(); }} /> : <RabAdminStale show={failed} onRetry={() => { void load(); }} />}
      {logs.map(log => (
        <AdminRow key={log.id} title={inWords(log.action)}
          sub={<>
            {(log.from_status || log.to_status) && (
              <View style={look.moved}>
                <Text style={adminLook.strong}>{STATUS_LABEL[log.from_status as CityStatus] ?? log.from_status ?? 'Nothing'}</Text>
                <ArrowRight size={16} color={brand.secondary} strokeWidth={2.4} />
                <Text style={adminLook.strong}>{STATUS_LABEL[log.to_status as CityStatus] ?? log.to_status ?? 'Nothing'}</Text>
              </View>
            )}
            {log.override_reason && <Text style={adminLook.body}>Override: {log.override_reason}</Text>}
            <Text style={adminLook.meta}>{dayTime(log.created_at)}</Text>
          </>}
        />
      ))}
      {!failed && logs.length === 0 && <AdminEmpty message="No audit log entries yet." />}
    </View>
  );
}

// ── Main Screen ───────────────────────────────────────────────────────────────

const TABS: ReadonlyArray<{ key: Tab; label: string }> = [
  { key: 'cities',   label: 'Cities' },
  { key: 'beta',     label: 'Beta' },
  { key: 'qa',       label: 'QA' },
  { key: 'controls', label: 'Controls' },
  { key: 'audit',    label: 'Audit' },
];

import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';
import { bookingErrorCopy, changeNotice, noReply } from '../../../src/services/rentABuddyBookingErrors'; import { dayTime } from '../../../src/lib/dateTime/dayTime.ts';

export default function AdminRolloutDashboard() {
  useRequireAdmin();
  const [tab, setTab] = useState<Tab>('cities');
  const [refreshing, setRefreshing] = useState(false);

  return (
    <RabAdminScaffold title="Rollout dashboard" tabs={TABS} activeTab={tab} onTab={(key) => setTab(key as Tab)}>
      <AdminScroll
        refreshControl={<RefreshControl refreshing={refreshing} tintColor={brand.orange} onRefresh={async () => { setRefreshing(true); setRefreshing(false); }} />}
        showsVerticalScrollIndicator={false}
      >
        {tab === 'cities'   && <CityBoard />}
        {tab === 'beta'     && <BetaManager />}
        {tab === 'qa'       && <QAPanel />}
        {tab === 'controls' && <GlobalControlsPanel />}
        {tab === 'audit'    && <AuditLogPanel />}
      </AdminScroll>
    </RabAdminScaffold>
  );
}

const look = StyleSheet.create({
  stack: { gap: space.md },
  add: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: space.sm },
  addField: { flexGrow: 1, flexShrink: 1, flexBasis: 190 },
  city: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 44 },
  cityWords: { flex: 1, minWidth: 0, gap: 3 },
  pressed: { opacity: 0.7 },
  metrics: { backgroundColor: brand.paper, borderRadius: 18 },
  group: { gap: space.sm },
  flat: { marginTop: 0 },
  head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: space.md, rowGap: 2 },
  moved: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm },
});
