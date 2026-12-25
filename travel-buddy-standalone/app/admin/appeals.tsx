/**
 * Admin — Appeals: what people say against a decision, and the evidence they gave.
 *
 * It reads the queue and opens evidence. An appeal is decided with PATCH /api/appeals/:id, which has no screen.
 */
import React from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ReportQueueGate, useReportQueue, type ReportQueueProps } from '../../src/screens/admin/reportQueue.tsx';
import { AdminEmpty, AdminError, AdminHeader, AdminLoading, adminStyles as a } from '../../src/components/admin/AdminConsoleParts';
import { AppealEvidence } from '../../src/components/admin/AppealEvidence';
import { APPEAL_STATES, fetchAppealQueue, type AppealFilter, type QueuedAppeal } from '../../src/services/appealsAdmin';
import { color, radius, space, type as t } from '../../src/theme/tokens';

const FILTERS: readonly AppealFilter[] = [...APPEAL_STATES, 'all'];
const inWords = (code: string) => { const words = code.replace(/_/g, ' '); return words.charAt(0).toUpperCase() + words.slice(1); };
const who = ({ appellant: { displayName, handle } }: QueuedAppeal) => [displayName, handle && `@${handle}`].filter(Boolean).join(' · ') || 'Account without a profile';

export default function AdminAppealsScreen() {
  return <ReportQueueGate queue={AppealQueue} />;
}

function AppealQueue({ operator }: ReportQueueProps) {
  const insets = useSafeAreaInsets();
  const { reports: appeals, total, loading, refreshing, error, statusFilter, setStatusFilter, load, onRefresh, onLoadMore } =
    useReportQueue<QueuedAppeal, AppealFilter, never>(operator, fetchAppealQueue, 'submitted');

  return (
    <View style={[a.screen, { paddingTop: insets.top }]}>
      <AdminHeader title="Appeals" subtitle={loading || error ? undefined : `${total} ${total === 1 ? 'appeal' : 'appeals'}`} />
      <View style={s.filters}>
        {FILTERS.map((f) => (
          <Pressable key={f} style={[s.chip, statusFilter === f && s.chipOn]} onPress={() => setStatusFilter(f)} accessibilityRole="button"
            accessibilityState={{ selected: statusFilter === f }} testID={`appeals-filter-${f}`}>
            <Text style={[s.chipText, statusFilter === f && s.chipTextOn]}>{inWords(f)}</Text>
          </Pressable>
        ))}
      </View>
      {loading && !refreshing ? <AdminLoading testID="appeals-loading" />
        : error ? <View style={a.body}><AdminError message={error} onRetry={() => { void load(); }} testID="appeals-error" /></View>
        : (
          <FlatList
            data={appeals}
            keyExtractor={(appeal) => appeal.id}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
            onEndReached={onLoadMore}
            onEndReachedThreshold={0.3}
            contentContainerStyle={a.body}
            ListEmptyComponent={<AdminEmpty message={statusFilter === 'all' ? 'No appeals.' : `No appeals are ${inWords(statusFilter).toLowerCase()}.`} testID="appeals-empty" />}
            renderItem={({ item: appeal }) => (
              <View style={a.card} testID={`appeal-${appeal.id}`}>
                <Text style={a.cardTitle}>{inWords(appeal.targetType)}</Text>
                <Text style={a.meta}>{who(appeal)} · {new Date(appeal.createdAt).toLocaleDateString()} · {inWords(appeal.status)}</Text>
                <Text style={s.reason}>{appeal.reason}</Text>
                {appeal.resolutionNote ? <Text style={a.meta}>Moderator note: {appeal.resolutionNote}</Text> : null}
                <Text style={a.label}>Evidence</Text>
                <AppealEvidence appeal={appeal} />
              </View>
            )}
          />
        )}
    </View>
  );
}

const s = StyleSheet.create({
  filters: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, paddingHorizontal: space.lg, paddingBottom: space.md },
  chip: { minHeight: 44, justifyContent: 'center', paddingHorizontal: space.md, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  chipOn: { backgroundColor: color.deep, borderColor: color.deep },
  chipText: { ...t.small, color: color.ink },
  chipTextOn: { color: color.onInk, fontWeight: '700' },
  reason: { ...t.body, color: color.ink },
});
