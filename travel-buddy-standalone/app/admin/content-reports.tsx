/**
 * Admin — Content reports queue.
 * Lists and resolves reports from the legacy content queue.
 * Requires admin role (enforced by useRequireAdmin hook + server-side).
 */
import React from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { fetchAdminReports, resolveReport, dismissReport, type ContentReport } from '../../src/services/reportsAdmin';
import { ReportQueueGate, useReportQueue, type ReportQueueProps } from '../../src/screens/admin/reportQueue.tsx';
import { ReasonPromptModal } from '../../src/components/ReasonPromptModal';

const ACTIONABLE_STATUSES = new Set(['open', 'in_review']);

const STATUS_FILTERS = ['open', 'in_review', 'resolved', 'dismissed', 'all'] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number];

const SEVERITY_COLOR: Record<string, string> = {
  high:   '#EF4444',
  normal: '#6B7280',
  low:    '#9CA3AF',
};

const TYPE_EMOJI: Record<string, string> = {
  user:    '👤',
  profile: '👤',
  message: '💬',
  thread:  '🧵',
  trip:    '✈️',
  post:    '📝',
  place:   '📍',
  event:   '📅',
};

export default function ContentReportsScreen() {
  return <ReportQueueGate queue={ContentQueue} />;
}

function ContentQueue({ operator }: ReportQueueProps) {
  const { reports, total, loading, refreshing, error, statusFilter, actioningId, prompt, ask, cancelPrompt,
    decide, setStatusFilter, load, onRefresh, onLoadMore } =
    useReportQueue<ContentReport, StatusFilter, 'resolve' | 'dismiss'>(operator, fetchAdminReports, 'open');

  return (
    <View style={s.container}>
      <View style={s.header}>
        <Pressable accessibilityRole="button" onPress={() => returnToPreviousScreen('/profile/edit/connected')} style={s.backBtn}>
          <Text style={s.backText}>← Back</Text>
        </Pressable>
        <Text style={s.title}>Content Reports</Text>
        <Text style={s.subtitle}>{total} total</Text>
        {/* The in-app Report button files into moderation_reports, which this
            legacy list does not read; that queue has its own screen. */}
        <Pressable onPress={() => router.push('/admin/moderation-reports' as any)} accessibilityRole="button" testID="content-reports-open-user-queue">
          <Text style={s.backText}>User reports (in-app Report button) →</Text>
        </Pressable>
      </View>

      <View style={s.filters}>
        <FlatList
          data={STATUS_FILTERS as unknown as StatusFilter[]}
          horizontal
          showsHorizontalScrollIndicator={false}
          keyExtractor={(f) => `sf-${f}`}
          contentContainerStyle={s.filterRow}
          renderItem={({ item: f }) => (
            <Pressable accessibilityRole="button" accessibilityState={{ selected: statusFilter === f }}
              style={[s.chip, statusFilter === f && s.chipActive]}
              onPress={() => setStatusFilter(f)}
            >
              <Text style={[s.chipText, statusFilter === f && s.chipTextActive]}>
                {f === 'in_review' ? 'In Review' : f.charAt(0).toUpperCase() + f.slice(1)}
              </Text>
            </Pressable>
          )}
        />
      </View>

      {loading && !refreshing ? (
        <View style={s.centered}>
          <ActivityIndicator size="large" color="#3B82F6" />
        </View>
      ) : error ? (
        <View
          style={s.centered}
          testID="content-reports-error"
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
        >
          <Text style={s.errorText}>{error}</Text>
          <Pressable accessibilityRole="button" style={s.retryBtn} onPress={() => { void load(); }}>
            <Text style={s.retryText}>Retry</Text>
          </Pressable>
        </View>
      ) : (
        <FlatList
          data={reports}
          keyExtractor={(r) => r.id}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
          onEndReached={onLoadMore}
          onEndReachedThreshold={0.3}
          contentContainerStyle={s.list}
          ListEmptyComponent={
            <View style={s.centered}>
              <Text style={s.emptyText}>No reports</Text>
            </View>
          }
          renderItem={({ item: r }) => (
            <View style={s.row}>
              <Text style={s.emoji}>{TYPE_EMOJI[r.target_type] ?? '📋'}</Text>
              <View style={s.rowBody}>
                <View style={s.rowTop}>
                  <Text style={s.reason}>{r.reason_code.replace(/_/g, ' ')}</Text>
                  <View style={[s.badge, { backgroundColor: `${SEVERITY_COLOR[r.severity] ?? '#6B7280'}22` }]}>
                    <Text style={[s.badgeText, { color: SEVERITY_COLOR[r.severity] ?? '#6B7280' }]}>
                      {r.severity}
                    </Text>
                  </View>
                </View>
                <Text style={s.target}>{r.target_type} · {r.target_id?.slice(0, 8) ?? 'unknown'}…</Text>
                {r.reason_detail ? (
                  <Text style={s.detail} numberOfLines={2}>{r.reason_detail}</Text>
                ) : null}
                <Text style={s.meta}>{new Date(r.created_at).toLocaleDateString()} · {r.status} · reporter: {r.reporter_id?.slice(0, 8) ?? 'unknown'}…</Text>
                {ACTIONABLE_STATUSES.has(r.status) && (
                  <View style={s.rowActions}>
                    {actioningId === r.id ? (
                      <ActivityIndicator accessible accessibilityLabel="Saving the decision" size="small" color="#3B82F6" />
                    ) : (
                      <>
                        <Pressable accessibilityRole="button" style={s.resolveBtn} onPress={() => ask(r, 'resolve')} testID={`resolve-report-${r.id}`}>
                          <Text style={s.resolveBtnText}>Resolve</Text>
                        </Pressable>
                        <Pressable accessibilityRole="button" style={s.dismissBtn} onPress={() => ask(r, 'dismiss')} testID={`dismiss-report-${r.id}`}>
                          <Text style={s.dismissBtnText}>Dismiss</Text>
                        </Pressable>
                      </>
                    )}
                  </View>
                )}
              </View>
            </View>
          )}
        />
      )}

      {prompt?.decision === 'resolve' ? (
        <ReasonPromptModal visible title="Resolve report"
          message="What action was taken? (e.g. content removed, user warned, no violation found)"
          placeholder="Action taken…" confirmLabel="Resolve"
          onCancel={cancelPrompt}
          onSubmit={value => { void decide(prompt.report, context => resolveReport(prompt.report.id, value, value, context), prompt); }}
        />
      ) : prompt?.decision === 'dismiss' ? (
        <ReasonPromptModal visible title="Dismiss report"
          message="Optional note for the audit trail." placeholder="Reason (optional)…"
          confirmLabel="Dismiss" requireValue={false} onCancel={cancelPrompt}
          onSubmit={value => { void decide(prompt.report, context => dismissReport(prompt.report.id, value || null, context), prompt); }}
        />
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  container:    { flex: 1, backgroundColor: '#F9FAFB' },
  header:       { paddingHorizontal: 16, paddingTop: 56, paddingBottom: 12, backgroundColor: '#FFFFFF', borderBottomWidth: 1, borderBottomColor: '#E5E7EB' },
  backBtn:      { marginBottom: 8 },
  backText:     { fontSize: 14, color: '#3B82F6' },
  title:        { fontSize: 22, fontWeight: '700', color: '#111827' },
  subtitle:     { fontSize: 13, color: '#6B7280', marginTop: 2 },
  filters:      { backgroundColor: '#FFFFFF', paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#E5E7EB' },
  filterRow:    { paddingHorizontal: 16, gap: 8 },
  chip:         { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 20, backgroundColor: '#F3F4F6', borderWidth: 1, borderColor: '#E5E7EB' },
  chipActive:   { backgroundColor: '#EFF6FF', borderColor: '#3B82F6' },
  chipText:     { fontSize: 13, color: '#6B7280' },
  chipTextActive: { color: '#3B82F6', fontWeight: '600' },
  list:         { padding: 16, gap: 10 },
  row:          { flexDirection: 'row', gap: 12, backgroundColor: '#FFFFFF', borderRadius: 10, padding: 12, borderWidth: 1, borderColor: '#E5E7EB' },
  emoji:        { fontSize: 20, paddingTop: 2 },
  rowBody:      { flex: 1, gap: 4 },
  rowTop:       { flexDirection: 'row', alignItems: 'center', gap: 8 },
  reason:       { fontSize: 14, fontWeight: '600', color: '#111827', textTransform: 'capitalize', flex: 1 },
  badge:        { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 },
  badgeText:    { fontSize: 11, fontWeight: '700', textTransform: 'uppercase' },
  target:       { fontSize: 12, color: '#6B7280' },
  detail:       { fontSize: 13, color: '#374151' },
  meta:         { fontSize: 11, color: '#9CA3AF' },
  rowActions:   { flexDirection: 'row', gap: 8, marginTop: 8 },
  resolveBtn:   { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 6, backgroundColor: '#10B981' },
  resolveBtnText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
  dismissBtn:   { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 6, backgroundColor: '#F3F4F6', borderWidth: 1, borderColor: '#E5E7EB' },
  dismissBtnText: { color: '#374151', fontSize: 12, fontWeight: '700' },
  centered:     { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  emptyText:    { fontSize: 15, color: '#6B7280' },
  errorText:    { fontSize: 15, color: '#EF4444', textAlign: 'center', marginBottom: 12 },
  retryBtn:     { paddingHorizontal: 20, paddingVertical: 8, backgroundColor: '#3B82F6', borderRadius: 8 },
  retryText:    { color: '#FFFFFF', fontWeight: '600' },
});
