import React from 'react';
import { FlatList, Pressable, RefreshControl, Text } from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { Check, MapPin, PartyPopper, Repeat, TrendingUp, UserRound, type LucideIcon } from 'lucide-react-native';
import { AdminActions, AdminButton, AdminEmpty, AdminError, AdminLoading, AdminPage, AdminRecord, StatusWord, adminLook } from '../../src/components/admin/AdminKit';
import { brand } from '../../src/theme/brand';
import { fetchGamingFlags, markGamingFlagReviewed, type TrustReview } from '../../src/services/trustAdmin';
import { ReportQueueGate, queueErrorTitle, useReportQueue, type ReportQueueProps } from '../../src/screens/admin/reportQueue.tsx';
import type { OwnedApiContext } from '../../src/services/ownedApiRequest.ts';
import { ReasonPromptModal } from '../../src/components/ReasonPromptModal'; import { dayOnly } from '../../src/lib/dateTime/dayTime.ts';

const PATTERN_LABELS: Record<string, { words: string; icon: LucideIcon }> = {
  rapid_jump:      { words: 'Rapid score jump', icon: TrendingUp },
  checkin_cluster: { words: 'Check-in cluster', icon: MapPin },
  mutual_upvote:   { words: 'Mutual upvote ring', icon: Repeat },
};

function patternOf(item: TrustReview) {
  const pattern = item.metadata?.pattern;
  const known = typeof pattern === 'string' && Object.prototype.hasOwnProperty.call(PATTERN_LABELS, pattern) ? PATTERN_LABELS[pattern] : undefined;
  return { known, label: known?.words ?? (typeof pattern === 'string' && pattern ? pattern : 'Suspected gaming') };
}
const flagWords = (item: TrustReview) => `${patternOf(item).label}, user ${item.user_id.slice(0, 8)}…`;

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
  const { known, label } = patternOf(item), about = flagWords(item);
  const count = item.metadata?.count;

  return (
    <Pressable accessible={false} onPress={onView}>
      <AdminRecord
        title={label} meta={dayOnly(item.created_at)}
        status={typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? <StatusWord tone="bad" icon={known?.icon} label={count === 1 ? 'Once' : `${count} times`} /> : undefined}
        actions={<AdminActions>
          <AdminButton tone="primary" icon={UserRound} label="View user" accessibilityLabel={`View user. ${about}`} onPress={onView} />
          <AdminButton icon={Check} label={pending ? 'Saving…' : 'Mark reviewed'} accessibilityLabel={`${pending ? 'Saving' : 'Mark reviewed'}. ${about}`} onPress={onDismiss} disabled={pending} />
        </AdminActions>}
      >
        <Text style={adminLook.code} numberOfLines={1}>{item.user_id}</Text>
      </AdminRecord>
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
    <AdminPage title="Gaming flags" subtitle={loading || error ? undefined : `${total} suspected account${total !== 1 ? 's' : ''}`} onBack={() => returnToPreviousScreen('/profile/edit/connected')}>
      {loading ? <AdminLoading label="Loading the flags" />
        : error ? <AdminError message={error} title={queueErrorTitle(error)} onRetry={() => load()} retryLabel="Retry" testID="gaming-flags-error" />
        : flags.length === 0 ? <AdminEmpty icon={PartyPopper} message="No active gaming flags" /> : (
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
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={brand.orange} />}
          contentContainerStyle={adminLook.list}
        />
      )}

      <ReasonPromptModal
        visible={prompt != null}
        title="Mark as reviewed" about={prompt ? flagWords(prompt.report) : null}
        message="Add an optional note for this decision:"
        placeholder="Optional note"
        confirmLabel="Mark reviewed"
        requireValue={false}
        onCancel={cancelPrompt}
        onSubmit={submitReview}
      />
    </AdminPage>
  );
}
