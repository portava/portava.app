/**
 * Admin — Feature flags screen.
 * Lists all rows from GET /api/admin/feature-flags and lets admins toggle
 * each flag on/off via PATCH /api/admin/feature-flags/:flag.
 * Tapping a flag row opens a bottom sheet with the full change history
 * from GET /api/admin/feature-flags/:flag/history.
 * Requires admin role (enforced server-side by requireAdmin middleware).
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, RefreshControl, Text, View } from 'react-native';
import { SavingSwitch } from '../../src/components/ui/SavingSwitch.tsx';
import { router } from 'expo-router';
import { ArrowRight, History, OctagonAlert } from 'lucide-react-native';
import { adminGet, adminPatch } from '../../src/services/adminApi';
import { useSession } from '../../src/context/SessionContext';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../src/services/messagingOwnerRequest.ts';
import { useRequireAdmin } from '../../src/hooks/useRequireAdmin';
import {
  AdminChecking, AdminEmpty, AdminError, AdminLoading, AdminNotice, AdminPage, AdminRow, AdminSearch, AdminSheet, StatusWord, adminLook, switchLook,
} from '../../src/components/admin/AdminKit';
import { brand } from '../../src/theme/brand';
import {
  resolveAdminGate,
  applyToggleResult,
  applyLoadResult,
  applyHistoryLoadResult,
  getActiveKillSwitches,
} from '../../src/screens/admin/featureFlags.machine';
import { KILL_SWITCH_LABELS } from '../../src/constants/killSwitches';
import type { FeatureFlag, FlagHistoryEntry } from '../../src/screens/admin/featureFlags.machine'; import { spokenValue } from '../../src/lib/spokenValue.ts'; import { dayOnly } from '../../src/lib/dateTime/dayTime.ts';

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) +
    ' ' + d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

// ── Flag history bottom sheet ─────────────────────────────────────────────────

const OnOff = ({ value }: { value: boolean }) => <StatusWord tone={value ? 'good' : 'off'} label={value ? 'On' : 'Off'} />;

function HistoryEntry({ entry }: { entry: FlagHistoryEntry }) {
  return (
    <AdminRow
      title={<View style={look.change}>
        <OnOff value={entry.old_enabled} />
        <ArrowRight size={17} color={brand.secondary} strokeWidth={2.4} />
        <OnOff value={entry.new_enabled} />
      </View>}
      sub={`${formatDateTime(entry.changed_at)}${entry.changed_by_name ? ` · ${entry.changed_by_name}` : ''}`}
    />
  );
}

function FlagHistorySheet({
  flagName, operator, onDenied, onClose,
}: {
  flagName: string;
  operator: MessagingOwnerRequest;
  onDenied: () => void;
  onClose: () => void;
}) {
  const revision = useRef(0);
  React.useLayoutEffect(() => () => { revision.current++; }, []);
  const [loading, setLoading] = useState(false);
  const [entries, setEntries] = useState<FlagHistoryEntry[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const ticket = ++revision.current;
    const isCurrent = () => revision.current === ticket && operator.isCurrent();
    setLoading(true);
    setError(null);
    const res = await adminGet<{ flag: string; history: FlagHistoryEntry[] }>(
      `/api/admin/feature-flags/${encodeURIComponent(flagName)}/history`,
      { session: { owner: operator, isCurrent }, treat403AsForbidden: true },
    );
    if (!isCurrent()) return;
    if (!res.ok && (res.denied || res.error === 'forbidden')) { onDenied(); return; }
    const verified = res.ok && res.data?.flag === flagName && Array.isArray(res.data.history)
      && res.data.history.every(row => row?.flag === flagName);
    const result = applyHistoryLoadResult(verified ? res : { ok:false, error:'Could not verify flag history.' });
    setEntries(result.entries);
    setError(result.error);
    setLoading(false);
  }, [operator, flagName, onDenied]);

  useEffect(() => { void load(); }, [load]);

  return (
    <AdminSheet visible title="Change history" subtitle={flagName || undefined} closeLabel="Close flag history" onClose={onClose}>
      {loading ? <AdminLoading label="Loading the history" rows={3} />
        : error ? <AdminError title="The history could not be loaded" message={error} testID="flag-history-error" retryLabel="Retry" onRetry={flagName ? () => void load() : undefined} />
        : entries.length === 0 ? <AdminEmpty icon={History} message="No changes recorded yet." detail="History is written the first time a flag is toggled." />
        : <View>{entries.map((entry) => <HistoryEntry key={entry.id} entry={entry} />)}</View>}
    </AdminSheet>
  );
}

// ── Flag row ──────────────────────────────────────────────────────────────────

function FlagRow({
  item,
  onToggle,
  toggling,
  disabled,
  onViewHistory,
}: {
  item: FeatureFlag;
  onToggle: (flag: string, enabled: boolean) => void;
  toggling: boolean;
  disabled: boolean;
  onViewHistory: (flag: string) => void;
}) {
  const lc = item.last_change;
  return (
    <AdminRow
      title={item.flag} onPress={() => onViewHistory(item.flag)}
      accessibilityLabel={`View history for ${item.flag}`} accessibilityValue={spokenValue([item.description, lc ? `Changed ${lc.changed_by_name ? `by ${lc.changed_by_name}, ` : ''}${formatDateTime(lc.changed_at)}` : item.updated_at && `Updated ${dayOnly(item.updated_at)}`].filter(Boolean).join(', '))}
      sub={<>
        {!!item.description && (
          <Text style={look.what} numberOfLines={2}>{item.description}</Text>
        )}
        {lc ? (
          <Text style={adminLook.meta}>
            {lc.changed_by_name ? `${lc.changed_by_name} · ` : ''}
            {formatDateTime(lc.changed_at)}
          </Text>
        ) : !!item.updated_at && (
          <Text style={adminLook.meta}>
            Updated {dayOnly(item.updated_at)}
          </Text>
        )}
      </>}
      right={<View style={look.state}>
        <SavingSwitch
          accessibilityLabel={item.flag}
          accessibilityState={{ checked: item.enabled, disabled }} busy={toggling}
          value={item.enabled}
          onValueChange={(v) => onToggle(item.flag, v)}
          disabled={disabled}
          {...switchLook}
        />
        <Text style={[look.word, item.enabled && look.on]}>{item.enabled ? 'On' : 'Off'}</Text>
      </View>}
    />
  );
}

// ── Kill-switch banner ────────────────────────────────────────────────────────

function KillSwitchBanner({ activeFlags }: { activeFlags: string[] }) {
  if (activeFlags.length === 0) return null;
  return (
    <AdminNotice tone="stop" icon={OctagonAlert} title={activeFlags.length === 1 ? 'Kill switch active' : `${activeFlags.length} kill switches active`}>
      {activeFlags.map((flag) => (
        <Text key={flag} style={look.kill}>{KILL_SWITCH_LABELS[flag] ?? flag}</Text>
      ))}
    </AdminNotice>
  );
}

// ── Screen ────────────────────────────────────────────────────────────────────

export default function FeatureFlagsScreen() {
  'use no memo'; const { isAuthed, role, userId } = useSession();
  const adminLoading = useRequireAdmin();
  const scope = usePrivateSurfaceKey();
  const gate = resolveAdminGate({ adminLoading, isAuthed, role });
  if (gate === 'pending') return <AdminChecking />;
  if (gate !== 'allow') return null;
  const owner = captureMessagingOwnerRequest();
  if (!owner || owner.ownerId !== userId) return <AdminPage title="Feature flags" onBack={() => router.replace('/admin/console' as never)}>
    <AdminError title="Not verified" message="Reopen feature flags to verify your sign-in." />
  </AdminPage>;
  return <FlagList key={scope} initialOwner={owner} />;
}

function FlagList({ initialOwner }: { initialOwner: MessagingOwnerRequest }) {
  const [operator] = useState(initialOwner);
  const revision = useRef(0);
  const active = useRef(false);
  const writing = useRef(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [flags, setFlags]           = useState<FeatureFlag[]>([]);
  const [loading, setLoading]       = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError]           = useState<string | null>(null);
  const [togglingFlag, setTogglingFlag] = useState<string | null>(null);

  // History sheet state
  const [historyFlag, setHistoryFlag] = useState<string | null>(null);

  // Search / filter state
  const [query, setQuery] = useState('');

  const clearList = useCallback((message: string | null) => {
    revision.current++;
    writing.current = false;
    setTogglingFlag(null);
    setHistoryFlag(null);
    setFlags([]);
    setQuery('');
    setError(message);
    setLoading(!message);
    setRefreshing(false);
    setNotice(null);
  }, []);

  const onDenied = useCallback(() => clearList('Admin access could not be verified.'), [clearList]);

  const load = useCallback(async (silent = false) => {
    if (!active.current || !operator.isCurrent()) return;
    const ticket = ++revision.current;
    const isCurrent = () => active.current && operator.isCurrent() && revision.current === ticket;
    if (!silent) setLoading(true);
    setError(null);
    const res = await adminGet<{ flags: FeatureFlag[] }>('/api/admin/feature-flags', {
      session: {owner:operator, isCurrent}, treat403AsForbidden:true,
    });
    if (!isCurrent()) return;
    if (!res.ok && (res.denied || res.error === 'forbidden')) { onDenied(); return; }
    const { flags: loaded, error: loadError } = applyLoadResult(res);
    const names = new Set<string>();
    if (!Array.isArray(loaded) || !loaded.every(row => {
      if (typeof row?.flag !== 'string' || !row.flag.trim() || row.flag === '.' || row.flag === '..'
        || typeof row.enabled !== 'boolean' || names.has(row.flag)) return false;
      names.add(row.flag);
      return true;
    })) {
      clearList(loadError || 'Could not verify feature flags.');
      return;
    }
    setFlags(loaded);
    setLoading(false);
    setRefreshing(false);
  }, [operator, clearList, onDenied]);

  usePrivateFocusEffect(useCallback(() => {
    active.current = true;
    void load();
    return () => { active.current = false; clearList(null); };
  }, [load, clearList]));

  const handleToggle = useCallback(async (flag: string, enabled: boolean) => {
    if (writing.current || !active.current || !operator.isCurrent() || refreshing ||
        !flags.some(row => row.flag === flag && row.enabled !== enabled)) return;
    writing.current = true;
    const ticket = ++revision.current;
    const isCurrent = () => active.current && operator.isCurrent() && revision.current === ticket;
    setTogglingFlag(flag);
    setNotice(null);
    const res = await adminPatch<{ flag: FeatureFlag }>(
      `/api/admin/feature-flags/${encodeURIComponent(flag)}`,
      { enabled }, {session:{owner:operator, isCurrent}, treat403AsForbidden:true},
    );
    if (!isCurrent()) return;
    if (!res.ok && (res.denied || res.error === 'forbidden')) { onDenied(); return; }
    writing.current = false;
    setTogglingFlag(null);
    if (res.ok && res.data?.flag?.flag === flag && res.data.flag.enabled === enabled) {
      setFlags(prev => applyToggleResult(prev, flag, enabled, res).flags);
      return;
    }
    // A lost response may still have committed. Never send a second write
    // automatically or invert an old row as a substitute for reading it.
    setNotice('Change not confirmed. Check the refreshed settings before trying again.');
    await load();
  }, [flags, operator, refreshing, onDenied, load]);

  const onRefresh = useCallback(() => {
    if (writing.current || refreshing) return;
    setRefreshing(true);
    setNotice(null);
    void load(true);
  }, [load, refreshing]);

  const handleViewHistory = useCallback((flag: string) => {
    setHistoryFlag(flag);
  }, []);

  const handleCloseHistory = useCallback(() => {
    setHistoryFlag(null);
  }, []);

  // ── Derived ─────────────────────────────────────────────────────────────────

  const activeKillSwitches = getActiveKillSwitches(flags);

  const filteredFlags = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return flags;
    return flags.filter(
      (f) =>
        f.flag.toLowerCase().includes(q) ||
        (f.description ?? '').toLowerCase().includes(q),
    );
  }, [flags, query]);

  // ── Render ──────────────────────────────────────────────────────────────────

  const on = flags.filter((flag) => flag.enabled).length;
  return (
    <AdminPage
      title="Feature flags" subtitle={flags.length ? `${flags.length} flags · ${on} on` : undefined}
      onBack={() => router.canGoBack() ? router.back() : router.replace('/' as any)}
      top={<>
        <KillSwitchBanner activeFlags={activeKillSwitches} />
        <AdminSearch value={query} onChangeText={setQuery} label="Search feature flags" placeholder="Search flags…" />
        {notice && !loading ? <AdminNotice tone="bad"><Text accessibilityRole="alert" style={adminLook.error}>{notice}</Text></AdminNotice> : null}
      </>}
    >
      {loading ? <AdminLoading label="Loading the flags" />
        : error ? <AdminError title="The flags could not be loaded" message={error} testID="feature-flags-error" retryLabel="Retry" onRetry={() => load()} />
        : (
        <FlatList keyboardShouldPersistTaps="handled"
          data={filteredFlags}
          keyExtractor={(f) => f.flag}
          contentContainerStyle={adminLook.table}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              tintColor={brand.orange}
            />
          }
          ListEmptyComponent={<AdminEmpty inList message={query.trim().length > 0 ? `No flags match "${query.trim()}".` : 'No feature flags found.'} />}
          renderItem={({ item }) => (
            <FlagRow
              item={item}
              onToggle={handleToggle}
              toggling={togglingFlag === item.flag}
              disabled={refreshing || togglingFlag !== null}
              onViewHistory={handleViewHistory}
            />
          )}
        />
      )}

      {/* Flag history sheet */}
      {historyFlag && (
        <FlagHistorySheet
          key={historyFlag}
          flagName={historyFlag}
          operator={operator}
          onDenied={onDenied}
          onClose={handleCloseHistory}
        />
      )}
    </AdminPage>
  );
}

const look = {
  change: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  what: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.ink },
  state: { alignItems: 'center', gap: 3, minWidth: 52 },
  word: { fontSize: 13, lineHeight: 17, fontWeight: '700', color: brand.secondary },
  on: { color: brand.ink },
  kill: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.15, color: brand.paper },
} as const;
