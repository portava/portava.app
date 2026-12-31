import React, { useCallback, useRef, useState } from 'react';
import { FlatList, RefreshControl, Text } from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { Gamepad2, Megaphone, PencilLine, CalendarDays, ShieldCheck, type LucideIcon } from 'lucide-react-native';
import { AdminEmpty, AdminError, AdminFilters, AdminLoading, AdminPage, AdminRow, AdminRowHead, StatusWord, adminLook, inWords } from '../../src/components/admin/AdminKit';
import { brand } from '../../src/theme/brand';
import { fetchReviews, type TrustReview } from '../../src/services/trustAdmin';
import { ReportQueueGate, useReportQueue, type ReportQueueProps } from '../../src/screens/admin/reportQueue.tsx';
import type { OwnedApiContext } from '../../src/services/ownedApiRequest.ts'; import { dayOnly } from '../../src/lib/dateTime/dayTime.ts';

const STATUS_FILTERS = ['all', 'open', 'in_progress', 'resolved', 'dismissed'] as const;
const TYPE_FILTERS   = ['all', 'gaming_suspected', 'appeal', 'event_review', 'admin_override'] as const;

type StatusFilter = (typeof STATUS_FILTERS)[number];
type TypeFilter   = (typeof TYPE_FILTERS)[number];

const TYPE_LABELS: Record<string, { words: string; icon: LucideIcon }> = {
  gaming_suspected: { words: 'Gaming', icon: Gamepad2 },
  appeal:           { words: 'Appeal', icon: Megaphone },
  admin_override:   { words: 'Admin override', icon: PencilLine },
  event_review:     { words: 'Event review', icon: CalendarDays },
};

const COLUMNS = [{ label: 'Opened', share: 0.8 }] as const;

function ReviewRow({ item, onPress }: { item: TrustReview; onPress: () => void }) {
  const type = TYPE_LABELS[item.review_type], Icon = type?.icon ?? ShieldCheck;
  return (
    <AdminRow
      onPress={onPress} title={type?.words ?? inWords(item.review_type)} sub={<Text style={adminLook.code} numberOfLines={1}>{item.user_id}</Text>}
      lead={<Icon size={22} color={brand.ink} strokeWidth={2.1} />} status={<StatusWord state={item.status} />}
      cells={[{ ...COLUMNS[0], value: dayOnly(item.created_at) }]}
    />
  );
}

export default function TrustReviewsScreen() {
  return <ReportQueueGate queue={ReviewQueue}/>;
}

function ReviewQueue({ operator }: ReportQueueProps) {
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const category = useRef<TypeFilter>('all');
  const read = useCallback(async (
    { page, limit, status }: { page: number; limit: number; status: StatusFilter },
    context: OwnedApiContext,
  ) => {
    const data = await fetchReviews({
      page, limit,
      status: status === 'all' ? undefined : status,
      type: category.current === 'all' ? undefined : category.current,
    }, context);
    return { reports: data.reviews, total: data.total };
  }, []);
  const { reports: reviews, total, loading, refreshing, error, statusFilter, setStatusFilter,
    load, onLoadMore, onRefresh, isCurrentRow } = useReportQueue<TrustReview, StatusFilter, never>(operator, read, 'all');
  function selectCategory(next: TypeFilter) {
    category.current = next;
    setTypeFilter(next);
    void load();
  }
  const onPressRow = (item:TrustReview) => {
    if (isCurrentRow(item)) router.push({pathname:'/admin/trust-detail' as any, params:{userId:item.user_id}});
  };

  return (
    <AdminPage
      title="Trust review queue" subtitle={loading || error ? undefined : `${total} matching item${total !== 1 ? 's' : ''}`} onBack={() => returnToPreviousScreen('/profile/edit/connected')}
      top={<>
        <AdminFilters choices={STATUS_FILTERS.map((key) => ({ key, label: key === 'all' ? 'Active' : inWords(key) }))} value={statusFilter} onChange={setStatusFilter} />
        <AdminFilters choices={TYPE_FILTERS.map((key) => ({ key, label: key === 'all' ? 'All types' : TYPE_LABELS[key]?.words ?? inWords(key) }))} value={typeFilter} onChange={selectCategory} />
      </>}
    >
      {loading && !refreshing ? <AdminLoading label="Loading the reviews" />
        : error ? <AdminError message={error} onRetry={() => load(1)} retryLabel="Retry" testID="trust-reviews-error" />
        : reviews.length === 0 ? <AdminEmpty message="No reviews match these filters" /> : (
        <FlatList
          data={reviews}
          keyExtractor={(r) => r.id}
          renderItem={({ item }) => <ReviewRow item={item} onPress={() => onPressRow(item)} />}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={brand.orange} />}
          onEndReached={onLoadMore}
          onEndReachedThreshold={0.3}
          ListHeaderComponent={<AdminRowHead title="Review" cells={COLUMNS} status="Status" opens />}
          contentContainerStyle={adminLook.table}
        />
      )}
    </AdminPage>
  );
}
