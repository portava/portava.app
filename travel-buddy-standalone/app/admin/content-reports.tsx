/**
 * Admin — Content reports queue.
 * Lists and resolves reports from the legacy content queue.
 * Requires admin role (enforced by useRequireAdmin hook + server-side).
 */
import React from 'react';
import { ActivityIndicator, FlatList, RefreshControl, Text } from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { ArrowUpRight, Check, X } from 'lucide-react-native';
import {
  AdminActions, AdminButton, AdminEmpty, AdminError, AdminFacts, AdminFilters, AdminLoading, AdminNotice, AdminPage, AdminRecord, StatusWord, adminLook, inWords,
} from '../../src/components/admin/AdminKit';
import { brand } from '../../src/theme/brand';
import { fetchAdminReports, resolveReport, dismissReport, type ContentReport } from '../../src/services/reportsAdmin';
import { ReportQueueGate, queueErrorTitle, useReportQueue, type ReportQueueProps } from '../../src/screens/admin/reportQueue.tsx';
import { ReasonPromptModal } from '../../src/components/ReasonPromptModal'; import { dayOnly } from '../../src/lib/dateTime/dayTime.ts';

const ACTIONABLE_STATUSES = new Set(['open', 'in_review']);

const STATUS_FILTERS = ['open', 'in_review', 'resolved', 'dismissed', 'all'] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number];

const reportWords = (r: ContentReport) => `${inWords(r.reason_code)}, ${inWords(r.target_type).toLowerCase()} ${r.target_id ? `${r.target_id.slice(0, 8)}…` : 'not known'}`;

export default function ContentReportsScreen() {
  return <ReportQueueGate queue={ContentQueue} />;
}

function ContentQueue({ operator }: ReportQueueProps) {
  const { reports, total, loading, refreshing, error, statusFilter, actioningId, prompt, ask, cancelPrompt,
    decide, setStatusFilter, load, onRefresh, onLoadMore } =
    useReportQueue<ContentReport, StatusFilter, 'resolve' | 'dismiss'>(operator, fetchAdminReports, 'open');

  return (
    <AdminPage
      title="Content reports" subtitle={(loading && !refreshing) || error ? undefined : `${total} total`} onBack={() => returnToPreviousScreen('/profile/edit/connected')}
      top={<>
        {/* The in-app Report button files into moderation_reports, which this
            legacy list does not read; that queue has its own screen. */}
        <AdminNotice action={<AdminButton label="User reports (in-app Report button)" icon={ArrowUpRight} tone="primary" onPress={() => router.push('/admin/moderation-reports' as any)} testID="content-reports-open-user-queue" />}>
          This is the older list. What people report in the app now has a queue of its own.
        </AdminNotice>
        <AdminFilters value={statusFilter} onChange={setStatusFilter} choices={STATUS_FILTERS.map((f) => ({ key: f, label: inWords(f) }))} />
      </>}
    >
      {loading && !refreshing ? <AdminLoading label="Loading the reports" />
        : error ? <AdminError message={error} title={queueErrorTitle(error, 'The reports could not be loaded')} retryLabel="Retry" onRetry={() => { void load(); }} testID="content-reports-error" />
        : (
        <FlatList
          data={reports}
          keyExtractor={(r) => r.id}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
          onEndReached={onLoadMore}
          onEndReachedThreshold={0.3}
          contentContainerStyle={adminLook.list}
          ListEmptyComponent={<AdminEmpty inList icon={Check} message="No reports" />}
          renderItem={({ item: r }) => (
            <AdminRecord
              title={inWords(r.reason_code)} status={<StatusWord raw state={r.status} testID={`report-status-${r.id}`} />}
              side={<AdminFacts facts={[
                ['Reported', `${inWords(r.target_type)} · ${r.target_id?.slice(0, 8) ?? 'unknown'}…`],
                ['Severity', <StatusWord key="severity" tone={r.severity === 'high' ? 'bad' : 'off'} label={inWords(r.severity)} />],
                ['Reporter', `${r.reporter_id?.slice(0, 8) ?? 'unknown'}…`],
                ['Filed', dayOnly(r.created_at)],
              ]} />}
              decision={ACTIONABLE_STATUSES.has(r.status) && (
                <AdminActions>
                  {actioningId === r.id ? (
                    <ActivityIndicator accessible accessibilityLabel="Saving the decision" size="small" color={brand.ink} />
                  ) : (
                    <>
                      <AdminButton label="Resolve" accessibilityLabel={`Resolve. ${inWords(r.reason_code)}, ${inWords(r.target_type)}`} icon={Check} tone="primary" onPress={() => ask(r, 'resolve')} testID={`resolve-report-${r.id}`} />
                      <AdminButton label="Dismiss" accessibilityLabel={`Dismiss. ${inWords(r.reason_code)}, ${inWords(r.target_type)}`} icon={X} onPress={() => ask(r, 'dismiss')} testID={`dismiss-report-${r.id}`} />
                    </>
                  )}
                </AdminActions>
              )}
            >
              {r.reason_detail ? (
                <Text style={adminLook.body} numberOfLines={2}>{r.reason_detail}</Text>
              ) : null}
            </AdminRecord>
          )}
        />
      )}

      {prompt?.decision === 'resolve' ? (
        <ReasonPromptModal visible title="Resolve report" about={reportWords(prompt.report)}
          message="What action was taken? (e.g. content removed, user warned, no violation found)"
          placeholder="Action taken…" confirmLabel="Resolve"
          onCancel={cancelPrompt}
          onSubmit={value => { void decide(prompt.report, context => resolveReport(prompt.report.id, value, value, context), prompt); }}
        />
      ) : prompt?.decision === 'dismiss' ? (
        <ReasonPromptModal visible title="Dismiss report" about={reportWords(prompt.report)}
          message="Optional note for the audit trail." placeholder="Reason (optional)…"
          confirmLabel="Dismiss" requireValue={false} onCancel={cancelPrompt}
          onSubmit={value => { void decide(prompt.report, context => dismissReport(prompt.report.id, value || null, context), prompt); }}
        />
      ) : null}
    </AdminPage>
  );
}
