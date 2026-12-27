import React from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft } from 'lucide-react-native';
import { fetchGamingFlags, markGamingFlagReviewed, type TrustReview } from '../../src/services/trustAdmin';
import { ReportQueueGate, useReportQueue, type ReportQueueProps } from '../../src/screens/admin/reportQueue.tsx';
import type { OwnedApiContext } from '../../src/services/ownedApiRequest.ts';
import { ReasonPromptModal } from '../../src/components/ReasonPromptModal';

const PATTERN_LABELS: Record<string, string> = {
  rapid_jump:      '📈 Rapid Score Jump',
  checkin_cluster: '📍 Check-in Cluster',
  mutual_upvote:   '🔄 Mutual Upvote Ring',
};

function FlagRow({
  item,
  onView,
  onDismiss,
  pending,
}: {
  item: TrustReview;
  onView: () => void;
  onDismiss: () => void;
  pending: boolean;
}) {
  const pattern = item.metadata?.pattern;
  const label = typeof pattern === 'string' && pattern
    ? (Object.prototype.hasOwnProperty.call(PATTERN_LABELS, pattern) ? PATTERN_LABELS[pattern] : pattern)
    : 'Suspected Gaming';
  const count = item.metadata?.count;

  return (
    <Pressable accessible={false} style={styles.row} onPress={onView} android_ripple={{ color: '#E5E7EB' }}>
      <View style={styles.rowTop}>
        <Text style={styles.patternLabel}>{label}</Text>
        {typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 && (
          <View style={styles.countBadge}>
            <Text style={styles.countText}>×{count}</Text>
          </View>
        )}
      </View>
      <Text style={styles.userId} numberOfLines={1}>{item.user_id}</Text>
      <Text style={styles.date}>{new Date(item.created_at).toLocaleDateString()}</Text>

      <View style={styles.actions}>
        <TouchableOpacity accessibilityRole="button" style={styles.viewBtn} onPress={onView}>
          <Text style={styles.viewBtnText}>View User</Text>
        </TouchableOpacity>
        <TouchableOpacity accessibilityRole="button" style={styles.dismissBtn} onPress={onDismiss} disabled={pending}>
          <Text style={styles.dismissBtnText}>{pending ? 'Saving…' : 'Mark Reviewed'}</Text>
        </TouchableOpacity>
      </View>
    </Pressable>
  );
}

export default function GamingFlagsScreen() {
  return <ReportQueueGate queue={FlagQueue}/>;
}

async function readFlags({page,limit}:{page:number;limit:number}, context:OwnedApiContext) {
  const result=await fetchGamingFlags(limit,page,context);
  return {reports:result.flags,total:result.total};
}
function FlagQueue({operator}:ReportQueueProps) {
  const insets = useSafeAreaInsets();
  const {reports:flags, total, loading, refreshing, error, load, onRefresh, onLoadMore,
    prompt, ask, cancelPrompt, decide, isCurrentRow, actioningId} =
    useReportQueue<TrustReview,'all','dismiss'>(operator,readFlags,'all');
  const onView=(item:TrustReview)=>{
    if (isCurrentRow(item)) router.push({pathname:'/admin/trust-detail' as any, params:{userId:item.user_id}});
  };
  const submitReview = (notes:string) => {
    if (!prompt) return;
    void decide(prompt.report, async context => {
      await markGamingFlagReviewed(prompt.report.id,notes || undefined,context);
      return {removed:true};
    },prompt);
  };

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" style={styles.backBtn} onPress={() => returnToPreviousScreen('/profile/edit/connected')} hitSlop={8}>
          <ArrowLeft size={20} color="#111827" />
        </Pressable>
        <Text style={styles.title}>Gaming Flags</Text>
        <Text style={styles.subtitle}>{total} suspected account{total !== 1 ? 's' : ''}</Text>
      </View>

      {loading ? (
        <View style={styles.centered}>
          <ActivityIndicator size="large" color="#EF4444" />
        </View>
      ) : error ? (
        <View style={styles.centered} testID="gaming-flags-error" accessibilityRole="alert" accessibilityLiveRegion="assertive">
          <Text style={styles.errorText}>{error}</Text>
          <TouchableOpacity accessibilityRole="button" style={styles.retryBtn} onPress={() => load()}>
            <Text style={styles.retryText}>Retry</Text>
          </TouchableOpacity>
        </View>
      ) : flags.length === 0 ? (
        <View style={styles.centered}>
          <Text style={styles.emptyIcon}>🎉</Text>
          <Text style={styles.emptyText}>No active gaming flags</Text>
        </View>
      ) : (
        <FlatList
          testID="gaming-flags-list"
          data={flags}
          keyExtractor={(f) => f.id}
          renderItem={({ item }) => (
            <FlagRow
              item={item}
              onView={() => onView(item)}
              onDismiss={() => ask(item, "dismiss")}
              pending={item.id===actioningId}
            />
          )}
          onEndReached={onLoadMore}
          onEndReachedThreshold={0.3}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
          ItemSeparatorComponent={() => <View style={styles.sep} />}
          contentContainerStyle={{ paddingBottom: 32 }}
        />
      )}

      <ReasonPromptModal
        visible={prompt != null}
        title="Mark as Reviewed"
        message="Add an optional note for this decision:"
        placeholder="Optional note"
        confirmLabel="Mark Reviewed"
        requireValue={false}
        onCancel={cancelPrompt}
        onSubmit={submitReview}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F9FAFB' },
  header:    { paddingHorizontal: 16, paddingTop: 20, paddingBottom: 12 },
  backBtn:   { padding: 4, marginBottom: 6 },
  title:     { fontSize: 22, fontWeight: '700', color: '#111827' },
  subtitle:  { fontSize: 13, color: '#6B7280', marginTop: 2 },

  row:        { backgroundColor: '#fff', padding: 16, margin: 1 },
  rowTop:     { flexDirection: 'row', alignItems: 'center', marginBottom: 4 },
  patternLabel: { fontSize: 15, fontWeight: '600', color: '#111827', flex: 1 },
  countBadge: { backgroundColor: '#FEE2E2', borderRadius: 12, paddingHorizontal: 8, paddingVertical: 2 },
  countText:  { fontSize: 12, color: '#EF4444', fontWeight: '700' },
  userId:     { fontSize: 12, color: '#6B7280' },
  date:       { fontSize: 11, color: '#9CA3AF', marginTop: 2 },

  actions:       { flexDirection: 'row', marginTop: 10, gap: 8 },
  viewBtn:       { flex: 1, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: '#3B82F6', alignItems: 'center' },
  viewBtnText:   { fontSize: 13, color: '#3B82F6', fontWeight: '600' },
  dismissBtn:    { flex: 1, paddingVertical: 8, borderRadius: 8, backgroundColor: '#F3F4F6', alignItems: 'center' },
  dismissBtnText:{ fontSize: 13, color: '#374151', fontWeight: '600' },

  sep:       { height: 1, backgroundColor: '#F3F4F6' },
  centered:  { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  errorText: { color: '#EF4444', textAlign: 'center', marginBottom: 12 },
  retryBtn:  { backgroundColor: '#3B82F6', paddingHorizontal: 20, paddingVertical: 10, borderRadius: 8 },
  retryText: { color: '#fff', fontWeight: '600' },
  emptyIcon: { fontSize: 40, marginBottom: 8 },
  emptyText: { color: '#9CA3AF', fontSize: 15 },
});
