/**
 * Admin — Stamp Studio duplicate catalog pairs.
 * Lists likely duplicate catalog entries (coordinate proximity or name
 * similarity) and lets an admin merge one entry into the other. Consumes the
 * typed StampDuplicatesResponse so server-side field renames surface as
 * compile errors instead of silent runtime breakage.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, FlatList, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { CopyCheck, Copy, MapPin, Merge } from 'lucide-react-native';
import { AdminActions, AdminButton, AdminEmpty, AdminError, AdminLoading, AdminPage, AdminRecord, StatusWord, adminLook, inWords, useAdminWide } from '../../../src/components/admin/AdminKit';
import { brand } from '../../../src/theme/brand';
import { space } from '../../../src/theme/tokens';
import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';
import { ListNotRefreshed } from '../../../src/components/ui/ListNotRefreshed';
import { staffErrorCopy } from '../../../src/lib/errorCopy';
import {
  getStampDuplicates,
  mergeCatalogEntry,
  type StampDuplicatePair,
  type StampDuplicateRow,
} from '../../../src/services/adminStamps';

/** Stable key for a pair — catalog ids are unique, order is server-defined. */
function pairKey(pair: StampDuplicatePair): string {
  return `${pair.a.id}:${pair.b.id}`;
}

function reasonLabel(reason: StampDuplicatePair['reason']): string {
  return reason === 'coordinate_proximity' ? 'Nearby coordinates' : 'Similar names';
}

/** One of the two, under the letter that the buttons use. */
function Entry({ letter, row }: { letter: 'A' | 'B'; row: StampDuplicateRow }) {
  return (
    <View style={look.entry}>
      <Text style={look.letter}>{letter}</Text>
      <View style={look.words}>
        <Text style={adminLook.title} numberOfLines={2}>{row.display_name}</Text>
        <Text style={adminLook.meta}>{inWords(String(row.stamp_type))} · {row.country_code} · {row.earn_count} earned</Text>
        <StatusWord state={row.status} />
        <Text style={adminLook.code} numberOfLines={1}>{row.canonical_location_key}</Text>
      </View>
    </View>
  );
}

/** Beside each other on a desk, where they are compared. */
function Pair({ pair, busy, onMerge }: { pair: StampDuplicatePair; busy: boolean; onMerge: (pair: StampDuplicatePair, source: StampDuplicateRow, target: StampDuplicateRow) => void }) {
  const near = pair.reason === 'coordinate_proximity', wide = useAdminWide();
  return (
    <AdminRecord title={<StatusWord tone="wait" icon={near ? MapPin : Copy} label={reasonLabel(pair.reason)} />}>
      <View style={[look.pair, wide && look.beside]}><Entry letter="A" row={pair.a} /><Entry letter="B" row={pair.b} /></View>
      <AdminActions>
        <AdminButton tone="danger" icon={Merge} label="Merge B into A" busy={busy} onPress={() => onMerge(pair, pair.b, pair.a)} disabled={busy} />
        <AdminButton tone="danger" icon={Merge} label="Merge A into B" busy={busy} onPress={() => onMerge(pair, pair.a, pair.b)} disabled={busy} />
      </AdminActions>
    </AdminRecord>
  );
}

export default function StampDuplicatesScreen() {
  useRequireAdmin();

  const [pairs, setPairs]           = useState<StampDuplicatePair[]>([]);
  const [loading, setLoading]       = useState(true);
  const [failed, setFailed]         = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [busyKey, setBusyKey]       = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await getStampDuplicates();
    if (res.ok) setPairs(res.data.duplicates ?? []);
    setFailed(!res.ok);
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const onRefresh = useCallback(() => { setRefreshing(true); load(); }, [load]);

  const onMerge = useCallback((pair: StampDuplicatePair, source: StampDuplicateRow, target: StampDuplicateRow) => {
    Alert.alert(
      'Merge entries?',
      `"${source.display_name}" will be merged into "${target.display_name}". Earned stamps are repointed and the source entry is removed.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Merge',
          style: 'destructive',
          onPress: async () => {
            const key = pairKey(pair);
            setBusyKey(key);
            const res = await mergeCatalogEntry(source.id, target.id);
            setBusyKey(null);
            if (res.ok) {
              setPairs((prev) =>
                prev.filter((p) => p.a.id !== source.id && p.b.id !== source.id)
              );
            } else {
              Alert.alert('There was a problem', staffErrorCopy(res.error, 'Failed to merge entries'));
            }
          },
        },
      ],
    );
  }, []);

  return (
    <AdminPage title="Duplicate entries" subtitle={loading || (failed && !pairs.length) ? undefined : pairs.length === 1 ? '1 pair' : `${pairs.length} pairs`} onBack={() => returnToPreviousScreen('/admin/stamps')}>
      {loading ? <AdminLoading label="Loading the duplicates" /> : (
        <FlatList
          testID="duplicate-pairs-list"
          data={pairs}
          keyExtractor={pairKey}
          renderItem={({ item }) => <Pair pair={item} busy={busyKey === pairKey(item)} onMerge={onMerge} />}
          contentContainerStyle={adminLook.list}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={brand.orange} />}
          ListHeaderComponent={failed && pairs.length > 0 ? <ListNotRefreshed onRetry={onRefresh} /> : null}
          ListEmptyComponent={failed
            ? <AdminError inList message="The duplicate entries could not be loaded." onRetry={() => { void load(); }} retryLabel="Retry" />
            : <AdminEmpty inList icon={CopyCheck} message="No duplicate pairs detected" />}
        />
      )}
    </AdminPage>
  );
}

const look = StyleSheet.create({
  pair: { gap: space.lg },
  beside: { flexDirection: 'row', gap: space.xl },
  entry: { flexDirection: 'row', flexGrow: 1, flexShrink: 1, flexBasis: 'auto', gap: space.md },
  letter: { fontSize: 32, lineHeight: 36, fontWeight: '900', letterSpacing: -1.2, color: brand.ink, minWidth: 26 },
  words: { flex: 1, minWidth: 0, gap: 3 },
});
