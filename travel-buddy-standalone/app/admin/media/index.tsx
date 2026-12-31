/**
 * Admin: media review.
 *
 * Seven tabs:
 *  • Memory originals: older photo links of Memories that have no original yet
 *  • Processing:       stuck / errored media items
 *  • Under review:     posts that nobody but their author sees until somebody decides
 *  • Reported:         posts flagged by users
 *  • Wrong place:      wrong-place reports for Gems
 *  • Gems:             Gems submissions awaiting review
 *  • AI labels:        AI-generated / illustrative items
 *
 * Requires admin role (enforced server-side).
 */
import { MemoryMediaBindingsPanel } from '../../../src/components/admin/MemoryMediaBindingsPanel';
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, FlatList, RefreshControl, Text, View } from 'react-native';
import { ListNotRefreshed } from '../../../src/components/ui/ListNotRefreshed';
import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { Check, Eye, Flag, Gem, Image as ImageIcon, Info, MapPin, Sparkles, Video, X, type LucideIcon } from 'lucide-react-native';
import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';
import {
  AdminActions, AdminButton, AdminConfirmBar, AdminEmpty, AdminError, AdminField, AdminFilters, AdminLoading, AdminNotice, AdminPage, AdminRow, AdminSheet, StatusWord, StatusWords, adminLook, inWords,
} from '../../../src/components/admin/AdminKit';
import { AdminThumb } from '../../../src/components/admin/AdminPicture';
import { brand } from '../../../src/theme/brand'; import { staffErrorCopy } from '../../../src/lib/errorCopy';
import {
  getMediaProcessingFailures,
  getMediaReported, getPostsInReview,
  getMediaWrongPlace,
  getMediaGemsPending,
  getMediaAiProvenance,
  moderateMediaItem,
  type MediaProcessingFailure,
  type MediaReport, type PostInReview,
  type WrongPlaceReport,
  type GemPendingItem,
  type AiProvenanceItem, type AdminApiResult, type MediaPaginatedResponse,
} from '../../../src/services/adminMedia'; import type { DelayedPostStatus } from '../../../src/services/posts';

// ── Types ─────────────────────────────────────────────────────────────────────

type TabKey = 'failures' | 'in_review' | 'reported' | 'wrong_place' | 'gems_pending' | 'ai_provenance' | 'memory_originals';

const TABS: { key: TabKey; label: string }[] = [
  { key: 'memory_originals', label: 'Memory originals' },
  { key: 'failures',     label: 'Processing' }, { key: 'in_review', label: 'Under review' },
  { key: 'reported',     label: 'Reported' },
  { key: 'wrong_place',  label: 'Wrong place' },
  { key: 'gems_pending', label: 'Gems' },
  { key: 'ai_provenance',label: 'AI labels' },
];

// ── Helpers ───────────────────────────────────────────────────────────────────

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return 'Date not known';
  return new Date(iso).toLocaleDateString(undefined, {
    month: 'short', day: 'numeric', year: 'numeric',
  });
}

// ── Moderate sheet ────────────────────────────────────────────────────────────

function ModerateSheet({
  visible,
  title,
  itemId,
  target, reportedPost = null,
  onClose,
  onDone,
}: {
  visible: boolean;
  title: string;
  itemId: string | null; /** The post that the report `itemId` is about: it can be taken down here too. */ reportedPost?: string | null;
  target: 'post' | 'post_media' | 'hidden_gem' | 'report';
  onClose: () => void;
  onDone: () => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) { setReason(''); setBusy(null); }
  }, [visible]);

  if (!itemId) return null;

  async function act(chosen: 'approve' | 'reject' | 'flag' | 'takeDown') {
    if (!itemId) return; const action = chosen === 'takeDown' ? 'approve' : chosen; // a post taken down is a report that was handled
    if (chosen !== 'approve' && !reason.trim()) {
      Alert.alert('Reason required', target === 'report' ? 'Please enter a reason first.' : 'Please enter a reason before you reject or escalate.');
      return;
    }
    setBusy(chosen);
    try { if (chosen === 'takeDown' && !(await takeDown())) return;
      const res = await moderateMediaItem(itemId, action, {
        target,
        reason: reason.trim() || undefined,
      });
      if (!res.ok) {
        Alert.alert(chosen === 'takeDown' ? 'The post is down, the report is still open' : 'There was a problem', staffErrorCopy(res.error, 'The decision was not saved.'));
        return;
      }
      const finish = () => { onDone(); onClose(); }, unseen = action === 'approve' ? whyOthersDoNotSeeIt(res.data.postStatus) : null;
      if (unseen) Alert.alert('Approved', unseen, [{ text: 'OK', onPress: finish }]); else finish(); // the sheet stays until then: iOS drops a notice shown while one is closing
    } finally {
      setBusy(null);
    }
  } async function takeDown(): Promise<boolean> { // the same decision as "Reject" on the post itself: audited, and its author is told why
    const post = await moderateMediaItem(reportedPost!, 'reject', { target: 'post', reason: reason.trim() }); if (!post.ok) Alert.alert('There was a problem', staffErrorCopy(post.error, 'The post was not taken down.')); return post.ok; }
  const report = target === 'report';
  return (
    <AdminSheet visible={visible} title={title} onClose={onClose}
      foot={
        <AdminActions style={{ marginTop: 0 }}>
          <AdminButton tone="primary" icon={Check} label={report ? 'Handled' : 'Approve'} onPress={() => act('approve')} disabled={!!busy} busy={busy === 'approve'} />
          <AdminButton tone={report ? 'neutral' : 'danger'} icon={X} label={report ? 'Dismiss' : 'Reject'} onPress={() => act('reject')} disabled={!!busy} busy={busy === 'reject'} />
          <AdminButton icon={Flag} label="Escalate" onPress={() => act('flag')} disabled={!!busy} busy={busy === 'flag'} />
        </AdminActions>
      }
    >
      <AdminField draft value={reason} onChangeText={setReason} placeholder="Enter moderation reason…" accessibilityLabel="Moderation reason" multiline numberOfLines={3}
        label={report ? (reportedPost ? 'Reason (required, except for Handled). If you take the post down, the author is shown it.' : 'Reason (required, except for Handled)') : target === 'post' ? 'Reason (required for Reject and Escalate). If you reject, the author is shown it.' : 'Reason (required for Reject and Escalate)'} />
      {report ? <AdminNotice icon={Info}>{`These decide about the report only. ${reportedPost ? 'The post' : 'The gem'} stays as it is.`}</AdminNotice> : null}
      {target === 'hidden_gem' ? <AdminNotice tone="warn">Escalate hides the gem, the same as Reject: it is not published, and it leaves this list. The gem itself does not show that it was escalated.</AdminNotice> : target === 'post' ? <AdminNotice icon={Info}>After Escalate only the author sees the post, until somebody decides about it. It waits in the tab “Under review”.</AdminNotice> : null}
      {report && reportedPost ? (
        <AdminConfirmBar actions={<AdminButton tone="paper" icon={X} label="Take the post down" onPress={() => act('takeDown')} disabled={!!busy} busy={busy === 'takeDown'} />}>
          Only its author still sees the post, and the report is closed as handled.
        </AdminConfirmBar>
      ) : null}
    </AdminSheet>
  );
}

// ── A queue, and the sheet over the item that is open ─────────────────────────

/** One item in the words of its tab. */
interface Line { title: string; sub?: React.ReactNode; status?: React.ReactNode; picture?: string | null; icon: LucideIcon; lines?: number }
interface Decision { title: string; itemId: string | null; target: React.ComponentProps<typeof ModerateSheet>['target']; reportedPost?: string | null }

/** What the tabs have in common. `read` and the rest stand outside the components, so that a list is read once. */
function ReviewQueue<T extends { id: string; created_at: string }>({ read, failure, none, line, decision }: {
  read: () => Promise<AdminApiResult<MediaPaginatedResponse<T>>>; failure: string; none: string; line: (item: T) => Line; decision: (item: T) => Decision;
}) {
  const [items, setItems] = useState<T[]>([]); const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selected, setSelected] = useState<T | null>(null);
  const [sheetVisible, setSheetVisible] = useState(false);

  const load = useCallback(async (isRefresh = false) => {
    if (!isRefresh) setLoading(true);
    const res = await read();
    if (res.ok) setItems(res.data.items); setFailed(!res.ok);
    setLoading(false);
    setRefreshing(false);
  }, [read]);

  useEffect(() => { void load(); }, [load]);

  if (loading) return <AdminLoading label="Loading the queue" />;

  return (
    <>
      <FlatList
        data={items}
        keyExtractor={(i) => i.id}
        contentContainerStyle={adminLook.table}
        refreshControl={<RefreshControl refreshing={refreshing} tintColor={brand.orange} onRefresh={() => { setRefreshing(true); void load(true); }} />}
        ListHeaderComponent={failed && items.length > 0 ? <ListNotRefreshed onRetry={() => { void load(true); }} /> : null}
        ListEmptyComponent={failed ? <AdminError inList message={failure} onRetry={() => { void load(); }} retryLabel="Retry" /> : <AdminEmpty inList message={none} />}
        renderItem={({ item }) => {
          const { title, sub, status, picture, icon, lines = 2 } = line(item);
          return (
            <AdminRow onPress={() => { setSelected(item); setSheetVisible(true); }}
              lead={<AdminThumb uri={picture} icon={icon} />}
              title={<Text style={adminLook.title} numberOfLines={lines}>{title}</Text>}
              sub={<>
                {sub ? <Text style={adminLook.body} numberOfLines={3}>{sub}</Text> : null}
                <Text style={adminLook.meta}>{fmtDate(item.created_at)}</Text>
              </>}
              status={status} />
          );
        }}
      />
      {selected ? <ModerateSheet {...decision(selected)} visible={sheetVisible} onClose={() => setSheetVisible(false)} onDone={() => { void load(); }} /> : null}
    </>
  );
}

const readFailures = () => getMediaProcessingFailures({ limit: 50 });
const FailuresTab = () => (
  <ReviewQueue read={readFailures} failure="The processing failures could not be loaded." none="No processing failures"
    line={(item: MediaProcessingFailure) => ({
      title: item.post_id, lines: 3, sub: inWords(item.media_type), status: <StatusWord state={item.processing_status} />, picture: item.thumbnail_url, icon: item.media_type === 'video' ? Video : ImageIcon,
    })}
    decision={(item) => ({ title: `Processing failure: ${item.post_id.slice(0, 8)}…`, itemId: item.post_id, target: 'post' })} />
);

/** Who holds a post is said in its row. The oldest first: whoever waits longest is decided about first. */
const readInReview = () => getPostsInReview({ limit: 50 });
const InReviewTab = () => (
  <ReviewQueue read={readInReview} failure="The posts under review could not be loaded." none="No posts under review"
    line={(item: PostInReview) => ({
      title: item.content?.trim() || 'No words, only photos or videos', lines: 6,
      sub: item.heldBy === 'moderator' ? item.reason ?? 'Flagged by a moderator' : 'Held by the server: many posts at one place within a day',
      picture: item.primaryMedia?.thumbnail_url, icon: Eye,
    })}
    decision={(item) => ({ title: 'Post under review', itemId: item.id, target: 'post' })} />
);

const readReported = () => getMediaReported({ limit: 50 }); // no status: the server's default is every UNRESOLVED report (open + in_review); 'open' alone hid the in_review ones
const ReportedTab = () => (
  <ReviewQueue read={readReported} failure="The reported items could not be loaded." none="No reported items"
    line={(item: MediaReport) => ({
      title: inWords(item.reason_code), sub: item.reason_detail, status: <StatusWord state={item.status} />, picture: item.primaryMedia?.thumbnail_url, icon: Flag,
    })}
    decision={(item) => ({ title: `Report: ${inWords(item.reason_code)}`, itemId: item.id, target: 'report', reportedPost: item.target_type === 'post' ? item.target_id : null })} />
);

const readWrongPlace = () => getMediaWrongPlace({ limit: 50 }); // no status: every UNRESOLVED report (open + in_review), as the Reported tab
const WrongPlaceTab = () => (
  <ReviewQueue read={readWrongPlace} failure="The wrong-place reports could not be loaded." none="No wrong-place reports"
    line={(item: WrongPlaceReport) => ({
      title: item.target_id, lines: 3, sub: `${inWords(item.reason_code)}${item.reason_detail ? `: ${item.reason_detail}` : ''}`, status: <StatusWord state={item.status} />, icon: MapPin,
    })}
    decision={(item) => ({ title: 'Wrong-place report', itemId: item.id, target: 'report' })} />
);

const readGems = () => getMediaGemsPending({ limit: 50 });
const GemsPendingTab = () => (
  <ReviewQueue read={readGems} failure="The pending Gems submissions could not be loaded." none="No pending Gems submissions"
    line={(item: GemPendingItem) => ({
      title: item.name, sub: `${item.city} · ${inWords(item.category)}${item.description ? `\n${item.description}` : ''}`, picture: item.image_url, icon: Gem,
    })}
    decision={(item) => ({ title: `Gem: ${item.name ?? `${item.id.slice(0, 12)}…`}`, itemId: item.id, target: 'hidden_gem' })} />
);

const readAiLabels = () => getMediaAiProvenance({ limit: 50 });
const AiProvenanceTab = () => (
  <ReviewQueue read={readAiLabels} failure="The AI-provenance items could not be loaded." none="No AI-provenance flagged items"
    line={(item: AiProvenanceItem) => ({
      title: `${inWords(item.entity_type ?? item.media_type ?? 'media')} · ${(item.entity_id ?? item.post_id ?? item.id).slice(0, 8)}…`,
      sub: item.image_source_type ? inWords(item.image_source_type) : undefined,
      status: <StatusWords>
        {item.accuracy_status ? <StatusWord tone="on" icon={Sparkles} label={inWords(item.accuracy_status)} /> : null}
        {item.disclaimer_required ? <StatusWord tone="wait" label="Disclaimer" /> : null}
      </StatusWords>,
      picture: item.thumbnail_url ?? item.source_url, icon: Sparkles,
    })}
    decision={(item) => ({ title: 'AI provenance item', itemId: item.post_id ?? item.entity_id ?? item.id ?? null, target: item.entity_type ? 'post' : 'post_media' })} />
);

// ── Root screen ───────────────────────────────────────────────────────────────

export default function AdminMediaScreen() {
  const [activeTab, setActiveTab] = useState<TabKey>('failures');

  useRequireAdmin();

  return (
    <AdminPage title="Media review" onBack={() => returnToPreviousScreen('/profile/edit/connected')}
      top={<AdminFilters role="tab" choices={TABS} value={activeTab} onChange={setActiveTab} />}
    >
      {/* Content */}
      <View style={{ flex: 1 }}>
        {activeTab === 'memory_originals' && <MemoryMediaBindingsPanel />}
        {activeTab === 'failures'     && <FailuresTab />}
        {activeTab === 'in_review'    && <InReviewTab />}
        {activeTab === 'reported'     && <ReportedTab />}
        {activeTab === 'wrong_place'  && <WrongPlaceTab />}
        {activeTab === 'gems_pending' && <GemsPendingTab />}
        {activeTab === 'ai_provenance'&& <AiProvenanceTab />}
      </View>
    </AdminPage>
  );
}

// ── Approved, and still not seen ──────────────────────────────────────────────

/**
 * An approval says that nothing is wrong with a post. It does not send out one that waits or is a draft, nor
 * one that its author has cancelled. Both waits read the same on purpose: "until its author has left" would
 * tell the moderator that the author is still there. A draft may be one that its author has posted already,
 * with a photo that is still on its way, so it is only called a draft. Null: nothing to add to an ordinary approval.
 */
function whyOthersDoNotSeeIt(postStatus: DelayedPostStatus | undefined): string | null {
  switch (postStatus) {
    case 'pending_location_exit':
    case 'pending_delay':
      return 'This post is approved, but others do not see it yet, because its author chose to share it later.';
    case 'draft':
      return 'This post is approved, but others do not see it yet, because it is still a draft.';
    case 'canceled':
      return 'This post is approved, but others do not see it, because its author has cancelled it.';
    default:
      return null;
  }
}
