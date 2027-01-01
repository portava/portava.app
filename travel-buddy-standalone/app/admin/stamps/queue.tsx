/**
 * Admin — Stamp Studio catalog queue.
 * Filterable/paginated list of all catalog entries.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, RefreshControl, Text } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { ImageOff, RefreshCw, TriangleAlert } from 'lucide-react-native';
import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';
import { AdminEmpty, AdminFilters, AdminLine, AdminLoading, AdminNotice, AdminPage, AdminRow, AdminRowHead, AdminSearch, StatusWord, StatusWords, adminLook, inWords } from '../../../src/components/admin/AdminKit';
import { brand } from '../../../src/theme/brand';
import { getAdminStampCatalog, type CatalogListEntry } from '../../../src/services/adminStamps';

const STATUS_FILTERS = ['', 'pending_artwork', 'review_required', 'approved', 'rejected'] as const;

const COLUMNS = [{ label: 'Type', share: 0.9 }, { label: 'Country', share: 0.6 }, { label: 'Earners', share: 0.6, end: true }] as const;

export default function StampQueueScreen() {
  useRequireAdmin();

  const params = useLocalSearchParams<{ status?: string }>();
  const [entries, setEntries]       = useState<CatalogListEntry[]>([]);
  const [loading, setLoading]       = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [searching, setSearching]   = useState(false);
  const [search, setSearch]         = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [status, setStatus]         = useState<string>(params.status ?? '');
  const [total, setTotal]           = useState(0);
  const [error, setError]           = useState<string | null>(null);

  // Debounce the search value so the API is only called after the user
  // stops typing for 350 ms — not on every individual keystroke.
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 350);
    return () => clearTimeout(timer);
  }, [search]);

  const load = useCallback(async (reset = true) => {
    setSearching(true);
    const res = await getAdminStampCatalog({
      page: 1,
      limit: 100,
      status: status || undefined,
      search: debouncedSearch || undefined,
    });
    if (res.ok) {
      setError(null);
      const raw = Array.isArray(res.data.entries) ? res.data.entries : [];
      const valid = raw.filter((e: unknown) => {
        if (
          e !== null &&
          typeof e === 'object' &&
          typeof (e as Record<string, unknown>).id === 'string' &&
          typeof (e as Record<string, unknown>).status === 'string'
        ) {
          return true;
        }
        console.warn('[StampQueue] dropped malformed catalog entry:', e);
        return false;
      });
      setEntries(valid as CatalogListEntry[]);
      setTotal(res.data.total ?? 0);
    } else {
      setError('Failed to load catalog. Please try again.');
    }
    setSearching(false);
    setLoading(false);
    setRefreshing(false);
  }, [status, debouncedSearch]);

  useEffect(() => { load(); }, [load]);

  const onRefresh = useCallback(() => { setRefreshing(true); load(); }, [load]);

  const renderEntry = ({ item }: { item: CatalogListEntry }) => (
    <AdminRow
      onPress={() => router.push(`/admin/stamps/${item.id}` as any)}
      title={item.display_name}
      cells={[{ ...COLUMNS[0], value: inWords(String(item.stamp_type)) }, { ...COLUMNS[1], value: item.country_code }, { ...COLUMNS[2], value: item.earn_count ?? 0, strong: true }]}
      status={<StatusWords>
        {(item.queue_status === 'queued' || item.queue_status === 'processing') && (
          <StatusWord tone="on" icon={RefreshCw} label={item.queue_status === 'processing' ? 'Regenerating' : 'Queued'} testID={`regen-badge-${item.id}`} />
        )}
        {item.status === 'review_required' && typeof item.last_error === 'string' && item.last_error.startsWith('candidate_shortfall') && (
          <StatusWord tone="bad" icon={ImageOff} label="Degraded" />
        )}
        <StatusWord state={item.status} />
      </StatusWords>}
      sub={item.cleanup_error ? <>
        <AdminLine tone="bad">Orphaned storage files</AdminLine>
        {item.cleanup_error_paths && item.cleanup_error_paths.length > 0 ? (
          <Text style={adminLook.code} numberOfLines={3}>
            {item.cleanup_error_paths.join('\n')}
          </Text>
        ) : null}
      </> : undefined}
    />
  );

  return (
    <AdminPage title="Catalog queue" subtitle={loading || (error && !total) ? undefined : `${total} in this list`} onBack={() => returnToPreviousScreen('/admin/stamps')}
      top={<>
        <AdminSearch label="Search by name" placeholder="Search by name…" value={search} onChangeText={setSearch} />
        <AdminFilters choices={STATUS_FILTERS.map((key) => ({ key, label: key ? inWords(key) : 'All' }))} value={status} onChange={setStatus} />
        {searching && !loading && !refreshing ? (
          <ActivityIndicator accessible accessibilityLabel="Searching" size="small" color={brand.ink} testID="catalog-queue-search-spinner" />
        ) : null}
        {error ? <AdminNotice tone="bad" icon={TriangleAlert} alert testID="catalog-queue-error">{error}</AdminNotice> : null}
      </>}
    >
      {loading ? <AdminLoading label="Loading the catalog" /> : (
        <FlatList keyboardShouldPersistTaps="handled"
          testID="catalog-queue-list"
          style={searching && !refreshing ? { opacity: 0.45 } : undefined}
          data={entries}
          keyExtractor={(item) => item.id}
          renderItem={renderEntry}
          contentContainerStyle={adminLook.table}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={brand.orange} />}
          ListHeaderComponent={entries.length > 0 ? <AdminRowHead title="Entry" cells={COLUMNS} status="Status" opens /> : null}
          ListEmptyComponent={error ? null : <AdminEmpty inList message="No entries found" />}
        />
      )}
    </AdminPage>
  );
}
