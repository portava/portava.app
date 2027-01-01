/**
 * Admin — Geocode Cache management screen.
 *
 * Lists city_country_geocode_cache rows. Admins can delete a row to force
 * re-resolution on the next lookup. When a deletion returns xx_entries_pending > 0
 * an inline warning banner appears with a one-click "Repair now" action that
 * re-issues the DELETE with repair_catalog=true so affected catalog entries are
 * re-keyed immediately.
 *
 * Requires admin role.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, FlatList, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { PencilLine, Trash2, Wrench } from 'lucide-react-native';
import { AdminActions, AdminButton, AdminEmpty, AdminError, AdminField, AdminLoading, AdminNotice, AdminPage, AdminRow, AdminSearch, AdminSheet, adminLook, useAdminWide } from '../../src/components/admin/AdminKit';
import { brand } from '../../src/theme/brand';
import { useRequireAdmin } from '../../src/hooks/useRequireAdmin';
import { staffErrorCopy } from '../../src/lib/errorCopy';
import {
  getGeocodeCacheRows,
  deleteGeocodeCacheRow,
  putGeocodeCacheRow,
  type GeocodeCacheRow,
} from '../../src/services/adminGeocode';
import {
  createGeocodeCacheWarningMachine,
  type PendingWarning,
} from '../../src/lib/geocodeCacheWarnings';

const COLUMNS = [{ label: 'Country', share: 1 }, { label: 'Changed', share: 1.1 }] as const;

// ── Component ──────────────────────────────────────────────────────────────────

export default function AdminGeocodeCacheScreen() {
  useRequireAdmin();

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<GeocodeCacheRow[]>([]);
  const [search, setSearch] = useState('');
  const [deletingKeys, setDeletingKeys] = useState<Set<string>>(new Set());

  // Warning-state machine: delete/PUT/repair all flow through it so banner
  // state is managed consistently. React state mirrors machine.getWarnings().
  const [machine] = useState(() =>
    createGeocodeCacheWarningMachine(deleteGeocodeCacheRow, putGeocodeCacheRow),
  );
  // Inline warnings for city keys whose deletion/correction left xx_entries_pending > 0.
  const [warnings, setWarnings] = useState<PendingWarning[]>([]);
  const syncWarnings = useCallback(() => {
    setWarnings([...machine.getWarnings()]);
  }, [machine]);

  // Inline country-code correction state.
  const [correcting, setCorrecting] = useState<{
    cityKey: string;
    countryCode: string;
    country: string;
  } | null>(null);
  const [correctingBusy, setCorrectingBusy] = useState(false);

  // ── Data loading ─────────────────────────────────────────────────────────────

  const load = useCallback(async (q?: string) => {
    setError(null);
    const res = await getGeocodeCacheRows(q);
    setLoading(false);
    setRefreshing(false);
    if (!res.ok) {
      setError(staffErrorCopy(res.error, 'Failed to load geocode cache'));
      return;
    }
    setRows(res.data.rows ?? []);
  }, []);

  useEffect(() => { load(); }, [load]);

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    load(search.trim() || undefined);
  }, [load, search]);

  // Debounced search: re-fetch from server when the query changes.
  useEffect(() => {
    const timer = setTimeout(() => {
      load(search.trim() || undefined);
    }, 350);
    return () => clearTimeout(timer);
  }, [search, load]);

  // ── Delete ───────────────────────────────────────────────────────────────────

  function confirmDelete(row: GeocodeCacheRow) {
    Alert.alert(
      'Delete cache row',
      `Remove "${row.city_key}" from the geocode cache? The next lookup will re-resolve via Nominatim.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: () => performDelete(row.city_key) },
      ],
    );
  }

  async function performDelete(cityKey: string, repairCatalog = false) {
    setDeletingKeys((prev) => new Set(prev).add(cityKey));
    const res = await machine.performDelete(cityKey, repairCatalog);
    setDeletingKeys((prev) => {
      const next = new Set(prev);
      next.delete(cityKey);
      return next;
    });

    if (!res.ok) {
      Alert.alert('Delete failed', staffErrorCopy(res.error, 'Please try again.'));
      return;
    }

    // Remove the row from the list on success.
    setRows((prev) => prev.filter((r) => r.city_key !== cityKey));
    syncWarnings();
  }

  async function handleCorrect() {
    if (!correcting) return;
    const { cityKey, countryCode, country } = correcting;
    setCorrectingBusy(true);
    const res = await machine.performPut(cityKey, { country_code: countryCode, country });
    setCorrectingBusy(false);

    if (!res.ok) {
      Alert.alert('Correction failed', staffErrorCopy(res.error, 'Please try again.'));
      return;
    }

    // Update the row in the list with the corrected country data.
    setRows((prev) =>
      prev.map((r) =>
        r.city_key === cityKey
          ? { ...r, country_code: res.data.country_code, country: res.data.country }
          : r,
      ),
    );

    // Warning banner appears when xx_entries_pending > 0 (repair_catalog not sent).
    syncWarnings();
    setCorrecting(null);
  }

  async function handleRepairNow(cityKey: string) {
    // The machine flags the warning as repairing synchronously before the
    // network call — sync immediately so the button shows a spinner.
    const pending = machine.handleRepairNow(cityKey);
    syncWarnings();

    const res = await pending;
    syncWarnings();

    if (!res.ok) {
      Alert.alert('Repair failed', staffErrorCopy(res.error, 'Please try again.'));
    }
  }

  // ── Rendering ─────────────────────────────────────────────────────────────────

  function renderRow({ item }: { item: GeocodeCacheRow }) {
    return (
      <CacheRow item={item} deleting={deletingKeys.has(item.city_key)} onDelete={() => confirmDelete(item)}
        onCorrect={() => setCorrecting({
          cityKey: item.city_key,
          countryCode: item.country_code,
          country: item.country,
        })}
      />
    );
  }

  const shut = () => setCorrecting(null);
  return (
    <AdminPage title="Geocode cache" onBack={() => returnToPreviousScreen('/admin/stamps')}
      top={<>
        <AdminSearch label="Search city key" placeholder="Search city key…" value={search} onChangeText={setSearch} testID="geocode-search" />
        {/* XX-entries-pending warning banners */}
        {warnings.length > 0 && (
          <View style={look.warnings} testID="xx-warnings">
            {warnings.map((w) => (
              <AdminNotice key={w.cityKey} tone="warn" testID={`xx-warning-${w.cityKey}`}
                action={<AdminButton tone="primary" icon={Wrench} label="Repair now" busy={w.repairing} onPress={() => handleRepairNow(w.cityKey)} disabled={w.repairing} testID={`repair-btn-${w.cityKey}`} />}
              >
                <Text style={look.warning} testID={`xx-warning-text-${w.cityKey}`}>
                  {w.count} catalog {w.count === 1 ? 'entry is' : 'entries are'} still showing XX for "{w.cityKey}". Re-delete with 'Repair catalog' to fix {w.count === 1 ? 'it' : 'them'} now.
                </Text>
              </AdminNotice>
            ))}
          </View>
        )}
      </>}
    >
      {loading ? <AdminLoading label="Loading the cache" />
        : error ? <AdminError message={error} onRetry={() => load()} retryLabel="Retry" testID="geocode-cache-error" /> : (
        <FlatList keyboardShouldPersistTaps="handled"
          data={rows}
          keyExtractor={(r) => r.city_key}
          renderItem={renderRow}
          contentContainerStyle={adminLook.table}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={brand.orange} />
          }
          ListEmptyComponent={<AdminEmpty inList message={search.trim() ? 'No rows match that search.' : 'Geocode cache is empty.'} />}
          testID="geocode-cache-list"
        />
      )}

      {/* Country correction */}
      <AdminSheet visible={correcting !== null} title="Correct the country" subtitle={correcting?.cityKey} closeLabel="Close the form" onClose={shut} testID="correct-modal"
        foot={<AdminActions>
          <AdminButton dismiss large label="Cancel" onPress={shut} testID="correct-cancel-btn" style={look.wide} />
          <AdminButton large tone="main" label="Save" busy={correctingBusy} onPress={handleCorrect} disabled={correctingBusy} testID="correct-save-btn" style={look.wide} />
        </AdminActions>}
      >
        <AdminField draft label="Country code" hint="Two letters, such as FR."
          value={correcting?.countryCode ?? ''}
          onChangeText={(v) =>
            setCorrecting((p) => p ? { ...p, countryCode: v.toUpperCase() } : p)
          }
          placeholder="Country code (e.g. FR)"
          autoCapitalize="characters"
          maxLength={2}
          testID="correct-country-code-input"
        />
        <AdminField draft label="Country name"
          value={correcting?.country ?? ''}
          onChangeText={(v) =>
            setCorrecting((p) => p ? { ...p, country: v } : p)
          }
          placeholder="Country name (e.g. France)"
          testID="correct-country-input"
        />
      </AdminSheet>
    </AdminPage>
  );
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function formatDate(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  } catch {
    return iso;
  }
}

/** One city of the cache. Its two buttons stand at the end of the line on a desk, and under the words on a phone. */
function CacheRow({ item, deleting, onCorrect, onDelete }: { item: GeocodeCacheRow; deleting: boolean; onCorrect: () => void; onDelete: () => void }) {
  const wide = useAdminWide(), changed = item.updated_at ? formatDate(item.updated_at) : wide ? 'on a day not known' : 'Not known';
  const buttons = (
    <View style={look.buttons}>
      <AdminButton icon={PencilLine} label="Correct" accessibilityLabel={`Correct ${item.city_key}`} testID={`correct-btn-${item.city_key}`} onPress={onCorrect} />
      <AdminButton tone="danger" icon={Trash2} label="Delete" accessibilityLabel={`Delete ${item.city_key}`} busy={deleting} onPress={onDelete} disabled={deleting} testID={`delete-btn-${item.city_key}`} />
    </View>
  );
  return (
    <AdminRow testID={`geocode-row-${item.city_key}`} title={item.city_key}
      cells={[
        { ...COLUMNS[0], value: `${item.country_code} · ${item.country}` },
        { ...COLUMNS[1], value: `${wide ? 'Changed ' : ''}${changed}` }, // a desk writes no name before a value
      ]}
      right={wide ? buttons : undefined}
    >{wide ? null : buttons}</AdminRow>
  );
}

const look = StyleSheet.create({
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, flexShrink: 1 },
  warnings: { gap: 10 },
  warning: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.15, color: brand.ink },
  wide: { flexGrow: 1 },
});
