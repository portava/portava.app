/**
 * Admin — Place mismatch reports queue.
 *
 * Lists reports submitted by users who think a post has been tagged to the
 * wrong place.  Admins can:
 *   • Accept  — nulls canonical_place_id so the post is re-resolved automatically.
 *   • Reject  — closes the report with no change to the post.
 *
 * Resolved reports are visible on a second tab.
 *
 * Requires admin role (enforced by useRequireAdmin hook + server-side).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, FlatList, RefreshControl, Text } from 'react-native';
import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { Check, X } from 'lucide-react-native';
import { AdminActions, AdminButton, AdminEmpty, AdminError, AdminFacts, AdminFilters, AdminLoading, AdminMore, AdminPage, AdminRecord, StatusWord, adminLook, excerpt } from '../../src/components/admin/AdminKit';
import { ListNotRefreshed } from '../../src/components/ui/ListNotRefreshed'; import { brand } from '../../src/theme/brand';
import { useSession } from '../../src/context/SessionContext';
import { useRequireAdmin } from '../../src/hooks/useRequireAdmin'; import { staffErrorCopy } from '../../src/lib/errorCopy';
import {
  listPlaceMismatchReports,
  resolvePlaceMismatchReport,
  type PlaceMismatchReport,
} from '../../src/services/adminPlaceMismatch'; import { dayOnly } from '../../src/lib/dateTime/dayTime.ts';

// ── Tab helpers ────────────────────────────────────────────────────────────────

const TABS = [
  { key: 'pending',  label: 'Pending' },
  { key: 'resolved', label: 'Resolved' },
] as const;

type Tab = (typeof TABS)[number]['key'];

// ── Row component ──────────────────────────────────────────────────────────────

interface RowProps {
  item: PlaceMismatchReport;
  tab: Tab;
  onAccept: (item: PlaceMismatchReport) => void;
  onReject: (item: PlaceMismatchReport) => void;
  actioning: string | null;
}

function ReportRow({ item, tab, onAccept, onReject, actioning }: RowProps) {
  const busy = actioning === item.id;
  const about = `${item.post_content ? `Post: ${excerpt(item.post_content)}` : `Post ${item.post_id.slice(0, 8)}`}${item.place_name ? `, place: ${item.place_name}` : ''}`;

  return (
    <AdminRecord
      title={item.post_content
        ? <Text accessibilityRole="header" style={adminLook.title} numberOfLines={2}>{item.post_content.slice(0, 80) + (item.post_content.length > 80 ? '…' : '')}</Text>
        : <Text style={adminLook.code}>{item.post_id.slice(0, 8)}…</Text>}
      status={tab === 'resolved' && item.resolved_action ? (
        <StatusWord tone={item.resolved_action === 'accept' ? 'good' : 'bad'} icon={item.resolved_action === 'accept' ? Check : X} label={item.resolved_action === 'accept' ? 'Accepted' : 'Rejected'} />
      ) : null}
      side={<AdminFacts facts={[
        (item.place_name ?? item.reported_place_id) && ['Place', item.place_name ?? `${item.reported_place_id!.slice(0, 8)}…`],
        ['Reporter', item.reporter_id ? `${item.reporter_id.slice(0, 8)}…` : 'unknown'],
        ['Reported', dayOnly(item.created_at)],
        item.resolved_at && ['Resolved', dayOnly(item.resolved_at)],
      ]} />}
      actions={tab === 'pending' ? (
        <AdminActions>
          <AdminButton tone="primary" icon={Check} label="Accept" accessibilityLabel={`Accept report. ${about}`} busy={busy} disabled={busy} onPress={() => onAccept(item)} />
          <AdminButton icon={X} label="Reject" accessibilityLabel={`Reject report. ${about}`} disabled={busy} onPress={() => onReject(item)} />
        </AdminActions>
      ) : undefined}
    >
      {item.reason ? (
        <Text style={adminLook.body} numberOfLines={3}>{item.reason}</Text>
      ) : null}
    </AdminRecord>
  );
}

// ── Screen ─────────────────────────────────────────────────────────────────────

const PAGE_SIZE = 50;

export default function PlaceMismatchReportsScreen() {
  useRequireAdmin();
  const { isAuthed, loading: sessionLoading } = useSession();

  const [tab, setTab]               = useState<Tab>('pending');
  const [reports, setReports]       = useState<PlaceMismatchReport[]>([]);
  const [total, setTotal]           = useState(0);
  const [loading, setLoading]       = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError]           = useState<string | null>(null);
  const [cursor, setCursor]         = useState<string | undefined>(undefined);
  const [hasMore, setHasMore]       = useState(false);
  const [actioning, setActioning]   = useState<string | null>(null);
  // What got no answer while rows were on the screen: a refresh, or the next page. The rows stay, and the list says so.
  const [stale, setStale] = useState(false), [cut, setCut] = useState(false), [adding, setAdding] = useState(false);
  const turn = useRef(0), firstPage = useRef(false), wanted = useRef<string | undefined>(undefined); // while the first page is read, the next one waits: `wanted` is where it starts

  // ── Data loading ─────────────────────────────────────────────────────────────

  const load = useCallback(async function read(how: 'open' | 'refresh' | 'more' = 'open', before?: string): Promise<void> {
    if (!isAuthed) return;
    if (how === 'more' && firstPage.current) { wanted.current = before; setAdding(true); return; }
    const mine = ++turn.current; firstPage.current = how !== 'more';
    if (how === 'open') { wanted.current = undefined; setLoading(true); setRefreshing(false); } else if (how === 'more') setAdding(true);
    const answer = await listPlaceMismatchReports({ status: tab, limit: PAGE_SIZE, before })
      .then((data) => ({ data }), (failed: Error & { temporary?: true }) => ({ failed }));
    if (mine !== turn.current) return; // a newer read, or the other tab, took its place
    const next = wanted.current; wanted.current = undefined; firstPage.current = false;
    setLoading(false); setRefreshing(false); setAdding(false);
    if ('failed' in answer) {
      if (answer.failed.temporary && how !== 'open') { if (how === 'more') setCut(true); else setStale(true); if (next) void read('more', next); }
      else setError(staffErrorCopy(answer.failed, 'Failed to load reports'));
      return;
    }
    const { data } = answer, last = data.reports[data.reports.length - 1]?.id, more = data.reports.length === PAGE_SIZE;
    setCut(false); setError(null); if (how !== 'more') setStale(false);
    setReports((prev) => how === 'more' ? [...prev, ...data.reports] : data.reports);
    setTotal(data.total);
    setCursor(last ?? before);
    setHasMore(more);
    if (next && more) void read('more', last); // the end of the list was reached meanwhile, and the list says that only once
  }, [isAuthed, tab]);

  useEffect(() => {
    if (sessionLoading || !isAuthed) return;
    setReports([]); setCursor(undefined); setHasMore(false); setStale(false); setCut(false); setError(null);
    void load();
    return () => { turn.current += 1; };
  }, [load, isAuthed, sessionLoading]);

  const onRefresh = () => { setRefreshing(true); void load('refresh'); };

  const onLoadMore = () => {
    if (hasMore && !loading && !adding && !cut) void load('more', cursor); // after a failure only on "Try again"
  };

  // ── Actions ───────────────────────────────────────────────────────────────────

  const handleAction = useCallback(
    async (report: PlaceMismatchReport, action: 'accept' | 'reject') => {
      const reportId = report.id;
      const label = action === 'accept' ? 'accept' : 'reject';

      const postSnippet = report.post_content
        ? `"${report.post_content.slice(0, 60)}${report.post_content.length > 60 ? '…' : ''}"`
        : null;
      const placeLabel = report.place_name ?? null;

      const contextLine =
        postSnippet && placeLabel
          ? `Post: ${postSnippet}\nPlace: ${placeLabel}\n\n`
          : postSnippet
          ? `Post: ${postSnippet}\n\n`
          : placeLabel
          ? `Place: ${placeLabel}\n\n`
          : '';

      const actionDetail =
        action === 'accept'
          ? "This will clear the post\u2019s place assignment so it can be re-resolved automatically."
          : 'The report will be closed with no change to the post.';

      const message = `${contextLine}${actionDetail}`;

      Alert.alert(
        `${label.charAt(0).toUpperCase() + label.slice(1)} report?`,
        message,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: label.charAt(0).toUpperCase() + label.slice(1),
            style: action === 'accept' ? 'default' : 'destructive',
            onPress: async () => {
              setActioning(reportId);
              try {
                await resolvePlaceMismatchReport(reportId, action);
                // Optimistically remove from the pending list
                setReports((prev) => prev.filter((r) => r.id !== reportId));
                setTotal((t) => Math.max(0, t - 1));
              } catch (e: any) {
                Alert.alert('There was a problem', staffErrorCopy(e, 'Failed to resolve report'));
              } finally {
                setActioning(null);
              }
            },
          },
        ],
      );
    },
    [],
  );

  // ── Render ────────────────────────────────────────────────────────────────────

  return (
    <AdminPage title="Place mismatch reports" subtitle={loading || error ? undefined : `${total} ${tab}`} onBack={() => returnToPreviousScreen('/profile/edit/connected')}
      top={<AdminFilters role="tab" choices={TABS} value={tab} onChange={setTab} />}
    >
      {loading && !refreshing ? <AdminLoading label="Loading the reports" /> : error ? (
        <AdminError message={error} retryLabel="Retry"
          onRetry={() => { void load(); }}
        />
      ) : (
        <FlatList
          data={reports}
          keyExtractor={(r) => r.id}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={brand.orange} />
          }
          onEndReached={onLoadMore}
          onEndReachedThreshold={0.3}
          contentContainerStyle={adminLook.list}
          ListHeaderComponent={stale && reports.length > 0 ? <ListNotRefreshed onRetry={onRefresh} /> : null}
          ListFooterComponent={<AdminMore what="reports" loading={adding} failed={cut} onRetry={() => { void load('more', cursor); }} />}
          ListEmptyComponent={stale ? <AdminError inList message="Failed to load reports" retryLabel="Retry" onRetry={() => { void load(); }} /> : <AdminEmpty inList message={`No ${tab} reports`} />}
          renderItem={({ item }) => (
            <ReportRow
              item={item}
              tab={tab}
              onAccept={(item) => handleAction(item, 'accept')}
              onReject={(item) => handleAction(item, 'reject')}
              actioning={actioning}
            />
          )}
        />
      )}
    </AdminPage>
  );
}
