/**
 * Admin: AI visuals Dashboard.
 *
 * Three tabs: Overview (stats + kill-switches), Pending Review, History.
 * Gated by admin role + ai_visual_admin_review_enabled feature flag.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { SavingSwitch } from '../../../src/components/ui/SavingSwitch.tsx';
import { useFocusEffect } from 'expo-router'; import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { Ban, Check, ChevronDown, ChevronUp, History, RefreshCw, Trash2, X } from 'lucide-react-native';
import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';
import { ListNotRefreshed } from '../../../src/components/ui/ListNotRefreshed';
import {
  AdminActions, AdminBars, AdminButton, AdminEmpty, AdminError, AdminFacts, AdminFigures, AdminFilters, AdminLoading, AdminNotice, AdminPage, AdminPanel, AdminRow, AdminRowHead, AdminScroll, AdminSearch, AdminSection, AdminSheet, StatusWord, adminLook, inWords, switchLook, type AdminTone,
} from '../../../src/components/admin/AdminKit';
import { AdminPicture, AdminThumb } from '../../../src/components/admin/AdminPicture';
import { brand } from '../../../src/theme/brand';
import { space } from '../../../src/theme/tokens'; import { staffErrorCopy } from '../../../src/lib/errorCopy';
import {
  getVisualStats,
  getPendingReview,
  getVisualHistory,
  verifyVisual,
  disableVisual,
  regenerateVisual,
  blockVisualEntity,
  deleteVisual,
  toggleVisualFlag,
  type VisualStats,
  type AdminVisual,
} from '../../../src/services/adminVisuals';

// ── Helpers ────────────────────────────────────────────────────────────────────

function fmt(n: number): string {
  return n.toLocaleString();
}

function fmtDuration(ms: number | null): string {
  if (ms === null) return 'Not known';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return 'Not known';
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) +
    ' ' + d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

function timeAgo(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  const s  = Math.floor(ms / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

type TabKey = 'overview' | 'pending' | 'history';

// ── Kill-switch toggle ────────────────────────────────────────────────────────

function KillSwitchRow({
  label,
  flagKey,
  value,
  onToggle,
  busy,
}: {
  label: string;
  flagKey: string;
  value: boolean;
  onToggle: (flag: string, next: boolean) => void;
  busy: boolean;
}) {
  const handleChange = (next: boolean) => {
    if (!next) {
      Alert.alert(
        'Disable feature?',
        `Turning off "${label}" will prevent new AI visuals from being generated. Continue?`,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Disable', style: 'destructive', onPress: () => onToggle(flagKey, false) },
        ],
      );
    } else {
      onToggle(flagKey, true);
    }
  };

  return (
    <View style={look.switchRow}>
      <View style={look.switchWords}>
        <Text style={adminLook.bodyStrong}>{label}</Text>
        <Text style={adminLook.code}>{flagKey}</Text>
      </View>
      {busy && (
        <ActivityIndicator size="small" color={brand.ink} />
      )}
      <Text style={adminLook.strong}>{value ? 'On' : 'Off'}</Text>
      <SavingSwitch
        accessibilityLabel={label}
        value={value}
        disabled={busy} busy={busy}
        onValueChange={handleChange}
        {...switchLook}
      />
    </View>
  );
}

// ── Visual detail sheet ───────────────────────────────────────────────────────

/** `uncertain`: no answer came, so it may or may not have been done. */
type Action = (id: string) => Promise<{ ok: boolean; uncertain?: boolean }>;

function VisualDetailSheet({
  visual,
  visible,
  unsure,
  busy,
  onAct,
  onClose,
  onVerify,
  onDisable,
  onRegenerate,
  onBlockEntity,
  onDelete,
}: {
  visual: AdminVisual | null;
  visible: boolean;
  /** Its last action got no answer: what stands in the sheet was read before it. */
  unsure: boolean;
  /** The action on this visual that waits for its answer. */
  busy: string | null;
  /** Runs an action. The sheet stays open when it failed. */
  onAct: (id: string, key: string, fn: Action) => Promise<void>;
  onClose: () => void;
  onVerify:      Action;
  onDisable:     Action;
  onRegenerate:  Action;
  onBlockEntity: Action;
  onDelete:      Action;
}) {
  const [expanded, setExpanded] = useState(false);

  if (!visual) return null;

  const imageUrl = visual.source_image_url ?? visual.sourceImageUrl ?? null;
  const prompt   = visual.final_prompt ?? visual.finalPrompt ?? null;
  const snapshot = visual.input_snapshot ?? visual.inputSnapshot ?? null;

  const act = (key: string, fn: Action) => { void onAct(visual.id, key, fn); };

  const failure = visual.failure_code ?? visual.failureCode, attempts = visual.attempt_count ?? visual.attemptCount ?? 0;

  return (
    <AdminSheet visible={visible} title="Visual detail" onClose={onClose}
      foot={
        <AdminActions style={look.foot}>
          {visual.status === 'ready' && !visual.verifiedAt && (
            <AdminButton tone="primary" icon={Check} label="Mark verified" onPress={() => act('verify', onVerify)} disabled={!!busy} busy={busy === 'verify'} />
          )}
          <AdminButton icon={RefreshCw} label="Regenerate" onPress={() => act('regen', onRegenerate)} disabled={!!busy} busy={busy === 'regen'} />
          <AdminButton tone="danger" icon={Ban} label="Disable" accessibilityLabel="Disable visual" onPress={() => act('disable', onDisable)} disabled={!!busy} busy={busy === 'disable'} />
          <AdminButton tone="danger" icon={X} label="Block entity" disabled={!!busy} busy={busy === 'block'}
            onPress={() =>
              Alert.alert('Block entity?', 'This will block all visuals for this entity and prevent future generation.', [
                { text: 'Cancel', style: 'cancel' },
                {
                  text: 'Block entity',
                  style: 'destructive',
                  onPress: () => act('block', onBlockEntity),
                },
              ])
            } />
          <AdminButton tone="danger" icon={Trash2} label="Delete" disabled={!!busy} busy={busy === 'delete'}
            onPress={() =>
              Alert.alert('Delete visual?', 'This permanently removes the record.', [
                { text: 'Cancel', style: 'cancel' },
                {
                  text: 'Delete',
                  style: 'destructive',
                  onPress: () => act('delete', onDelete),
                },
              ])
            } />
        </AdminActions>
      }
    >
      {unsure ? <AdminNotice tone="warn" polite testID="visual-unsure">The last change got no answer, so it may already be done. What stands here was read before it. Close this sheet to see the list, which is read again.</AdminNotice> : null}
      {/* Image */}
      {!!imageUrl && <AdminPicture uri={imageUrl} label="Generated visual" />}

      {/* Meta */}
      <AdminFacts selectable facts={[
        ['Entity', `${inWords(visual.entity_type)} / ${visual.entity_id}`],
        ['Purpose', inWords(visual.purpose ?? '')],
        ['Status', <VisualStatus key="status" status={visual.status} />],
        ['Provider', `${visual.provider}${visual.model ? ` / ${visual.model}` : ''}`],
        ['Style', inWords(visual.style ?? '')],
        ['Attempts', attempts],
        ['Generated', fmtDate(visual.generated_at ?? visual.generatedAt)],
        ['Verified', visual.verifiedAt ? fmtDate(visual.verifiedAt) : 'Not yet'],
        !!failure && ['Failure', [failure, visual.failure_message ?? visual.failureMessage].filter(Boolean).join(': '), 'bad'],
      ]} />

      {/* Derivative URLs */}
      {!!visual.derivativeUrls && (
        <AdminSection title="Derivative URLs">
          <AdminFacts selectable facts={Object.entries(visual.derivativeUrls).map(([key, url]) => url ? [inWords(key), url] as const : null)} />
        </AdminSection>
      )}

      {/* Prompt (admin-only) */}
      {!!prompt && (
        <AdminSection title="Prompt snapshot" right={<AdminButton icon={expanded ? ChevronUp : ChevronDown} label={expanded ? 'Hide' : 'Show'} accessibilityLabel={expanded ? 'Hide the prompt snapshot' : 'Show the prompt snapshot'} onPress={() => setExpanded((v) => !v)} />}>
          {expanded && (
            <Text style={adminLook.body} selectable>
              {prompt}
            </Text>
          )}
        </AdminSection>
      )}

      {/* Input snapshot (admin-only) */}
      {!!snapshot && expanded && (
        <AdminSection title="Input snapshot">
          <Text style={adminLook.code} selectable>
            {JSON.stringify(snapshot, null, 2)}
          </Text>
        </AdminSection>
      )}
    </AdminSheet>
  );
}

// ── Pending row ────────────────────────────────────────────────────────────────

function PendingRow({
  visual,
  onPress,
}: {
  visual: AdminVisual;
  onPress: () => void;
}) {
  'use no memo'; const thumb = visual.source_image_url ?? visual.sourceImageUrl ?? null;
  return (
    <AdminRow onPress={onPress} lead={<AdminThumb uri={thumb} />}
      title={visual.placeName ?? visual.entity_id}
      sub={[visual.placeCategory && inWords(visual.placeCategory), timeAgo(visual.created_at ?? visual.createdAt)].filter(Boolean).join(' · ')}
    />
  );
}

// ── History row ────────────────────────────────────────────────────────────────

const STATUS_TONES: Record<string, AdminTone> = { ready: 'good', failed: 'bad', blocked: 'bad', replaced: 'off', queued: 'wait', generating: 'on' };
const VisualStatus = ({ status }: { status: string }) => <StatusWord tone={STATUS_TONES[status] ?? 'off'} label={inWords(status)} />;
const HISTORY_COLUMNS = [{ label: 'Purpose' }, { label: 'Provider' }, { label: 'Made', share: 1.1 }] as const;

function HistoryRow({
  visual,
  onPress,
}: {
  visual: AdminVisual;
  onPress: () => void;
}) {
  return (
    <AdminRow onPress={onPress}
      title={`${inWords(visual.entity_type)} · ${visual.entity_id.slice(0, 8)}…`}
      status={<VisualStatus status={visual.status} />}
      cells={[
        { ...HISTORY_COLUMNS[0], value: inWords(visual.purpose ?? '') },
        { ...HISTORY_COLUMNS[1], value: visual.provider },
        { ...HISTORY_COLUMNS[2], value: fmtDate(visual.created_at ?? visual.createdAt) },
      ]}
    />
  );
}

// ── Overview tab ───────────────────────────────────────────────────────────────

function OverviewTab({
  stats,
  oldSince,
  loading,
  refreshing,
  onRefresh,
  flagBusy,
  onToggleFlag,
}: {
  stats: VisualStats | null;
  /** When the figures on the screen were read, once a later request has failed. */
  oldSince: string | null;
  loading: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  flagBusy: Record<string, boolean>;
  onToggleFlag: (flag: string, next: boolean) => void;
}) {
  if (loading) return <AdminLoading label="Loading the overview" />;

  // Zeros and switches that look off would be read as facts.
  if (!stats) return <AdminError message="The overview could not be loaded, so the switches cannot be shown." onRetry={onRefresh} retryLabel="Retry" />;

  const provider = { healthy: ['good', 'Healthy'], degraded: ['wait', 'Degraded'] }[stats.providerStatus as string] as [AdminTone, string] | undefined ?? ['bad', inWords(stats.providerStatus)] as [AdminTone, string];
  return (
    <AdminScroll refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={brand.orange} />}>
      {oldSince ? (
        <AdminNotice tone="warn" polite testID="visuals-stats-old" action={<AdminButton icon={RefreshCw} label="Try again" onPress={() => { if (!refreshing) onRefresh(); }} busy={refreshing} />}>
          {`The last request failed. These figures and switches are from ${fmtDate(oldSince)}.`}
        </AdminNotice>
      ) : null}

      {/* Provider status banner */}
      <AdminPanel>
        <AdminFacts columns facts={[
          ['Provider', <StatusWord key="provider" tone={provider[0]} label={provider[1]} />],
          ['Queue', `${fmt(stats.queueDepth)} job${stats.queueDepth !== 1 ? 's' : ''}`],
        ]} />
      </AdminPanel>

      {/* Stats grid */}
      <AdminFigures figures={[
        { label: 'Today', value: fmt(stats.generationsToday ?? 0), note: 'generations' },
        { label: 'This week', value: fmt(stats.generationsWeek ?? 0), note: 'generations' },
        { label: 'Success', value: fmt(stats.byStatus.success ?? 0) },
        { label: 'Failed', value: fmt(stats.byStatus.failed ?? 0) },
        { label: 'Blocked', value: fmt(stats.byStatus.blocked ?? 0) },
        { label: 'Reused', value: fmt(stats.byStatus.reused ?? 0) },
        { label: 'Average attempts', value: String(stats.avgAttemptsPerSuccess ?? 'Not known'), note: 'per success' },
        { label: 'Estimated cost', value: `$${(stats.estimatedCostThisMonth ?? 0).toFixed(2)}`, note: `this month, $${(stats.costPerImage ?? 0.04).toFixed(2)} an image` },
        { label: 'Average duration', value: fmtDuration(stats.avgGenerationDurationMs ?? null) },
        { label: 'Made again', value: `${((stats.regenerationRate ?? 0) * 100).toFixed(1)}%` },
      ]} />

      {/* Kill switches */}
      <AdminSection title="Kill switches" note="Toggle these flags to enable or disable AI visual generation globally. Changes take effect on the next generation request.">
        <AdminPanel>
          <KillSwitchRow
            label="AI provider"
            flagKey="ai_visual_provider_enabled"
            value={stats.providerEnabled ?? false}
            onToggle={onToggleFlag}
            busy={!!flagBusy['ai_visual_provider_enabled']}
          />
          <KillSwitchRow
            label="Event headers"
            flagKey="ai_event_headers_enabled"
            value={stats.eventHeadersEnabled ?? false}
            onToggle={onToggleFlag}
            busy={!!flagBusy['ai_event_headers_enabled']}
          />
          <KillSwitchRow
            label="Place headers"
            flagKey="ai_place_headers_enabled"
            value={stats.placeHeadersEnabled ?? false}
            onToggle={onToggleFlag}
            busy={!!flagBusy['ai_place_headers_enabled']}
          />
        </AdminPanel>
      </AdminSection>

      {/* By entity type */}
      {stats.byType && Object.keys(stats.byType).length > 0 && (
        <AdminSection title="By entity type">
          <AdminBars rows={Object.entries(stats.byType).map(([type, count]) => ({ label: inWords(type), value: count, words: fmt(count) }))} />
        </AdminSection>
      )}

      {/* Top styles */}
      {stats.topStyles && stats.topStyles.length > 0 && (
        <AdminSection title="Top styles">
          <AdminBars rows={stats.topStyles.map(({ style, count }) => ({ label: inWords(style), value: count, words: fmt(count) }))} />
        </AdminSection>
      )}
    </AdminScroll>
  );
}

// ── Pending Review tab ─────────────────────────────────────────────────────────

/** Reads a list again after an action on one of its visuals, so that it does not go on showing what was. */
function useReadAgain(changes: number, read: () => void) {
  const seen = useRef(changes);
  useEffect(() => { if (seen.current !== changes) { seen.current = changes; read(); } }, [changes, read]);
}

function PendingReviewTab({
  onSelect,
  changes,
}: {
  onSelect: (v: AdminVisual) => void;
  changes: number;
}) {
  const [visuals, setVisuals] = useState<AdminVisual[]>([]);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loadingMore, setLoadingMore] = useState(false);

  const turn = useRef(0), again = useRef(false), wanted = useRef(false); // `again`: the first page is read once more under the rows, and the next one waits, `wanted`

  const load = useCallback(async function read(p = 1, append = false, quiet = false): Promise<void> {
    if (append && again.current) { wanted.current = true; return; }
    const mine = ++turn.current; again.current = quiet;
    if (!append && !quiet) setLoading(true);
    const res = await getPendingReview({ page: p, limit: 30 });
    if (mine !== turn.current) return; // a newer read took its place
    const next = wanted.current; again.current = wanted.current = false;
    if (res.ok) {
      setVisuals((prev) => append ? [...prev, ...res.data.visuals] : res.data.visuals);
      setTotal(res.data.total);
      setPage(p);
    }
    setFailed(!res.ok);
    setLoading(false);
    setRefreshing(false);
    setLoadingMore(false); if (res.ok && next && res.data.total > p * 30) { setLoadingMore(true); void read(p + 1, true); }
  }, []);

  useEffect(() => { load(1); }, [load]);
  useReadAgain(changes, useCallback(() => { void load(1, false, true); }, [load]));

  const onRefresh = () => { setRefreshing(true); load(1); };

  const loadMore = () => {
    if (loadingMore || visuals.length >= total) return;
    setLoadingMore(true);
    load(page + 1, true);
  };

  if (loading) return <AdminLoading label="Loading the visuals" />;

  return (
    <FlatList
      data={visuals}
      keyExtractor={(v) => v.id}
      renderItem={({ item }) => <PendingRow visual={item} onPress={() => onSelect(item)} />}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={brand.orange} />}
      onEndReached={loadMore}
      onEndReachedThreshold={0.3}
      contentContainerStyle={adminLook.table}
      ListHeaderComponent={failed && visuals.length > 0 ? <ListNotRefreshed onRetry={onRefresh} /> : null}
      ListEmptyComponent={failed ? <AdminError inList message="The visuals awaiting review could not be loaded." onRetry={() => { void load(1); }} retryLabel="Retry" />
        : <AdminEmpty inList message="No visuals awaiting review" />}
      ListFooterComponent={
        loadingMore ? <ActivityIndicator color={brand.ink} style={{ margin: space.md }} /> : null
      }
    />
  );
}

// ── History tab ────────────────────────────────────────────────────────────────

const ENTITY_TYPES = ['event', 'place', 'trip', 'city_guide', 'group', 'content'];
const STATUSES     = ['queued', 'generating', 'ready', 'failed', 'blocked', 'replaced'];

function HistoryTab({ onSelect, changes }: { onSelect: (v: AdminVisual) => void; changes: number }) {
  const [visuals, setVisuals]     = useState<AdminVisual[]>([]);
  const [failed, setFailed]       = useState(false);
  const [loading, setLoading]     = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [total, setTotal]         = useState(0);
  const [page, setPage]           = useState(1);
  const [loadingMore, setLoadingMore] = useState(false);

  const [entityType, setEntityType] = useState<string>('');
  const [entityId, setEntityId]     = useState('');
  const [status, setStatus]         = useState<string>('');
  const [search, setSearch]         = useState('');
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const turn = useRef(0), again = useRef(false), wanted = useRef(false); // as in the list of the pending ones

  const load = useCallback(async function read(p = 1, append = false, quiet = false): Promise<void> {
    if (append && again.current) { wanted.current = true; return; }
    const mine = ++turn.current; again.current = quiet;
    if (!append && !quiet) setLoading(true);
    const res = await getVisualHistory({
      page: p,
      limit: 30,
      entityType: entityType || undefined,
      entityId:   entityId   || undefined,
      status:     status     || undefined,
    });
    if (mine !== turn.current) return; // a newer read took its place: a late answer brings no rows of another filter
    const next = wanted.current; again.current = wanted.current = false;
    if (res.ok) {
      setVisuals((prev) => append ? [...prev, ...res.data.visuals] : res.data.visuals);
      setTotal(res.data.total);
      setPage(p);
    } else if (!append && !quiet) { // the rows on screen may belong to another filter
      setVisuals([]);
      setTotal(0);
    }
    setFailed(!res.ok);
    setLoading(false);
    setRefreshing(false);
    setLoadingMore(false); if (res.ok && next && res.data.total > p * 30) { setLoadingMore(true); void read(p + 1, true); }
  }, [entityType, entityId, status]);

  useEffect(() => { load(1); }, [load]);
  useReadAgain(changes, useCallback(() => { void load(1, false, true); }, [load]));

  const onRefresh = () => { setRefreshing(true); load(1); };

  const loadMore = () => {
    if (loadingMore || visuals.length >= total) return;
    setLoadingMore(true);
    load(page + 1, true);
  };

  return (
    <View style={{ flex: 1 }}>
      {/* Filters */}
      <View style={look.filters}>
        <AdminFilters label="Made for" choices={ENTITY_TYPES.map((key) => ({ key, label: inWords(key) }))} value={entityType} onChange={(key) => setEntityType((prev) => prev === key ? '' : key)} />
        <AdminFilters label="Status" choices={STATUSES.map((key) => ({ key, label: inWords(key) }))} value={status} onChange={(key) => setStatus((prev) => prev === key ? '' : key)} />
        {/* Entity ID search */}
        <AdminSearch label="Filter by entity ID" placeholder="Filter by entity ID" value={search}
          onChangeText={(v) => {
            setSearch(v);
            if (searchTimer.current) clearTimeout(searchTimer.current);
            searchTimer.current = setTimeout(() => {
              setEntityId(v.trim());
            }, 400);
          }}
          onClear={() => { setSearch(''); setEntityId(''); }} />
      </View>

      {loading ? <AdminLoading label="Loading the history" /> : (
        <FlatList keyboardShouldPersistTaps="handled"
          data={visuals}
          keyExtractor={(v) => v.id}
          renderItem={({ item }) => <HistoryRow visual={item} onPress={() => onSelect(item)} />}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={brand.orange} />}
          onEndReached={loadMore}
          onEndReachedThreshold={0.3}
          contentContainerStyle={adminLook.table}
          ListHeaderComponent={failed && visuals.length === 0 ? null : <>
            <Text style={adminLook.meta}>{fmt(total)} total</Text>
            {failed ? <ListNotRefreshed onRetry={onRefresh} /> : null}
            {visuals.length > 0 ? <AdminRowHead title="Entity" cells={HISTORY_COLUMNS} status="Status" opens /> : null}
          </>}
          ListEmptyComponent={failed ? <AdminError inList message="The history could not be loaded." onRetry={() => { void load(1); }} retryLabel="Retry" />
            : <AdminEmpty inList icon={History} message="No results" />}
          ListFooterComponent={
            loadingMore ? <ActivityIndicator color={brand.ink} style={{ margin: space.md }} /> : null
          }
        />
      )}
    </View>
  );
}

// ── Main screen ────────────────────────────────────────────────────────────────

export default function AdminVisualsScreen() {
  useRequireAdmin();

  const [tab, setTab] = useState<TabKey>('overview');
  const [stats, setStats]       = useState<VisualStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(true);
  const [statsRefreshing, setStatsRefreshing] = useState(false);
  const statsReadAt = useRef<string | null>(null), statsTurn = useRef(0);
  const [statsOldSince, setStatsOldSince] = useState<string | null>(null);
  const [flagBusy, setFlagBusy] = useState<Record<string, boolean>>({});

  const [selectedVisual, setSelectedVisual] = useState<AdminVisual | null>(null);
  const [sheetVisible, setSheetVisible]     = useState(false);
  const openedId = useRef<string | null>(null);
  const [acting, setActing] = useState<Record<string, string>>({}); // by visual: the action that waits for its answer
  const [changes, setChanges] = useState(0); // grows with every action that was done, or may have been
  const [unsure, setUnsure] = useState<string | null>(null); // the visual whose last action got no answer

  const loadStats = useCallback(async () => {
    const mine = ++statsTurn.current;
    const res = await getVisualStats();
    if (mine !== statsTurn.current) return; // a newer read took its place: a late answer turns no switch back, and makes no newer figure old
    if (res.ok) { setStats(res.data); statsReadAt.current = new Date().toISOString(); }
    setStatsOldSince(res.ok ? null : statsReadAt.current); // the old figures stay, and the page says from when they are
    setStatsLoading(false);
    setStatsRefreshing(false);
  }, []);

  useEffect(() => { loadStats(); }, [loadStats]);

  useFocusEffect(
    useCallback(() => {
      const id = setInterval(() => loadStats(), 60_000);
      return () => clearInterval(id);
    }, [loadStats]),
  );

  const onRefreshStats = () => { setStatsRefreshing(true); loadStats(); };

  const handleToggleFlag = useCallback(async (flag: string, next: boolean) => {
    setFlagBusy((prev) => ({ ...prev, [flag]: true }));
    const res = await toggleVisualFlag(flag, next);
    if (res.ok) {
      setStats((prev) =>
        prev
          ? {
              ...prev,
              providerEnabled:     flag === 'ai_visual_provider_enabled' ? next : prev.providerEnabled,
              eventHeadersEnabled: flag === 'ai_event_headers_enabled'   ? next : prev.eventHeadersEnabled,
              placeHeadersEnabled: flag === 'ai_place_headers_enabled'   ? next : prev.placeHeadersEnabled,
            }
          : prev,
      );
      statsTurn.current += 1; setStatsRefreshing(false); // no read that began before it may put the switch back
    } else {
      Alert.alert(res.uncertain ? 'No reply yet' : 'There was a problem', staffErrorCopy(res.error, 'Failed to toggle flag'));
      if (res.uncertain) await loadStats(); // the switch shows what was done
    }
    setFlagBusy((prev) => ({ ...prev, [flag]: false }));
  }, [loadStats]);

  const openVisual = (v: AdminVisual) => {
    openedId.current = v.id; setUnsure(null);
    setSelectedVisual(v);
    setSheetVisible(true);
  };

  const closeSheet = () => { openedId.current = null; setSheetVisible(false); };

  const act = async (id: string, key: string, fn: Action) => {
    setActing((prev) => ({ ...prev, [id]: key }));
    try {
      const done = await fn(id);
      if (done.ok || done.uncertain) setChanges((n) => n + 1);
      if (done.uncertain) setUnsure(id);
      if (done.ok && openedId.current === id) closeSheet(); // after a failure it stays, and so does the sheet of another visual
    } finally {
      setActing(({ [id]: _done, ...others }) => others);
    }
  };

  // Action handlers
  const failed = (res: { uncertain?: boolean }) => (res.uncertain ? 'No reply yet' : 'There was a problem');
  const handleVerify = useCallback(async (id: string) => {
    const res = await verifyVisual(id);
    if (!res.ok) Alert.alert(failed(res), staffErrorCopy(res.error, 'Failed to verify'));
    return res;
  }, []);

  const handleDisable = useCallback(async (id: string) => {
    const res = await disableVisual(id);
    if (!res.ok) Alert.alert(failed(res), staffErrorCopy(res.error, 'Failed to disable'));
    return res;
  }, []);

  const handleRegenerate = useCallback(async (id: string) => {
    const res = await regenerateVisual(id);
    if (!res.ok) Alert.alert(failed(res), staffErrorCopy(res.error, 'Failed to regenerate'));
    else if (res.data.status === 'no_reference_fallback') { // the server answered, and made nothing (routes/adminVisuals.ts)
      Alert.alert('Nothing was queued', 'No new picture is made of a real place without reference pictures.');
      return { ok: false };
    } else Alert.alert('Queued', 'Regeneration job has been queued.');
    return res;
  }, []);

  const handleBlockEntity = useCallback(async (id: string) => {
    const res = await blockVisualEntity(id);
    if (!res.ok) Alert.alert(failed(res), staffErrorCopy(res.error, 'Failed to block entity'));
    else Alert.alert('Blocked', 'Entity has been blocked from future generation.');
    return res;
  }, []);

  const handleDelete = useCallback(async (id: string) => {
    const res = await deleteVisual(id);
    if (!res.ok) Alert.alert(failed(res), staffErrorCopy(res.error, 'Failed to delete'));
    return res;
  }, []);

  const TABS: { key: TabKey; label: string }[] = [
    { key: 'overview', label: 'Overview' },
    { key: 'pending',  label: 'Pending review' },
    { key: 'history',  label: 'History' },
  ];

  return (
    <AdminPage title="AI visuals" onBack={() => returnToPreviousScreen('/profile/edit/connected')}
      top={<AdminFilters role="tab" choices={TABS} value={tab} onChange={setTab} />}
    >
      {/* Content */}
      <View style={{ flex: 1 }}>
        {tab === 'overview' && (
          <OverviewTab
            stats={stats}
            oldSince={statsOldSince}
            loading={statsLoading}
            refreshing={statsRefreshing}
            onRefresh={onRefreshStats}
            flagBusy={flagBusy}
            onToggleFlag={handleToggleFlag}
          />
        )}
        {tab === 'pending' && (
          <PendingReviewTab onSelect={openVisual} changes={changes} />
        )}
        {tab === 'history' && (
          <HistoryTab onSelect={openVisual} changes={changes} />
        )}
      </View>

      {/* Detail sheet. A prompt that was opened is folded again for the next visual. */}
      <VisualDetailSheet
        key={selectedVisual?.id}
        visual={selectedVisual}
        visible={sheetVisible} unsure={!!unsure && unsure === selectedVisual?.id}
        busy={(selectedVisual && acting[selectedVisual.id]) ?? null}
        onAct={act}
        onClose={closeSheet}
        onVerify={handleVerify}
        onDisable={handleDisable}
        onRegenerate={handleRegenerate}
        onBlockEntity={handleBlockEntity}
        onDelete={handleDelete}
      />
    </AdminPage>
  );
}

const look = StyleSheet.create({
  foot: { marginTop: 0 },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 54 },
  switchWords: { flex: 1, minWidth: 0 },
  filters: { width: '100%', maxWidth: 1100, alignSelf: 'center', paddingHorizontal: 20, paddingBottom: space.sm, gap: space.sm },
});
