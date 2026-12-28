/**
 * Admin — Media Review Dashboard.
 *
 * Five tabs:
 *  • Processing Failures — stuck / errored media items
 *  • Reported            — posts flagged by users
 *  • Wrong Place         — wrong-place reports for Gems
 *  • Gems Pending        — Gems submissions awaiting review
 *  • AI Provenance       — AI-generated / illustrative items
 *
 * Follows the same pattern as app/admin/place-images/index.tsx.
 * Requires admin role (enforced server-side).
 */
import { MemoryMediaBindingsPanel } from '../../../src/components/admin/MemoryMediaBindingsPanel';
import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
    Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Modal, DraftDismiss, DraftInput } from '../../../src/components/ui/Modal.tsx'; import { FormScrollView } from '../../../src/components/ui/FormScrollView.tsx';
import { CachedImage } from '../../../src/components/CachedImage'; import { ErrorState } from '../../../src/components/ui/ErrorState'; import { ListNotRefreshed } from '../../../src/components/ui/ListNotRefreshed';
import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle,
  ChevronRight,
  Flag,
  Image as ImageIcon,
  MapPin,
  Video,
  X,
  XCircle,
  Zap,
} from 'lucide-react-native';
import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';
import { color, radius, space, type as t } from '../../../src/theme/tokens'; import { staffErrorCopy } from '../../../src/lib/errorCopy';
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
  type AiProvenanceItem,
} from '../../../src/services/adminMedia'; import type { DelayedPostStatus } from '../../../src/services/posts';

// ── Types ─────────────────────────────────────────────────────────────────────

type TabKey = 'failures' | 'in_review' | 'reported' | 'wrong_place' | 'gems_pending' | 'ai_provenance' | 'memory_originals';

const TABS: { key: TabKey; label: string }[] = [
  { key: 'memory_originals', label: 'Memory originals' },
  { key: 'failures',     label: 'Processing' }, { key: 'in_review', label: 'Under review' },
  { key: 'reported',     label: 'Reported' },
  { key: 'wrong_place',  label: 'Wrong Place' },
  { key: 'gems_pending', label: 'Gems' },
  { key: 'ai_provenance',label: 'AI Labels' },
];

// ── Helpers ───────────────────────────────────────────────────────────────────

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString(undefined, {
    month: 'short', day: 'numeric', year: 'numeric',
  });
}

function statusColor(s: string): string {
  switch (s) {
    case 'failed': case 'error': return '#EF4444';
    case 'processing': case 'pending': case 'queued': return '#F59E0B';
    case 'approved': case 'ready': return '#10B981';
    case 'rejected': return '#6B7280';
    case 'flagged': return '#8B5CF6';
    default: return '#9CA3AF';
  }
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
  const insets = useSafeAreaInsets();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) { setReason(''); setBusy(null); }
  }, [visible]);

  if (!itemId) return null;

  async function act(chosen: 'approve' | 'reject' | 'flag' | 'takeDown') {
    if (!itemId) return; const action = chosen === 'takeDown' ? 'approve' : chosen; // a post taken down is a report that was handled
    if (chosen !== 'approve' && !reason.trim()) {
      Alert.alert('Reason required', target === 'report' ? 'Please enter a reason first.' : 'Please enter a reason before rejecting or flagging.');
      return;
    }
    setBusy(chosen);
    try { if (chosen === 'takeDown' && !(await takeDown())) return;
      const res = await moderateMediaItem(itemId, action, {
        target,
        reason: reason.trim() || undefined,
      });
      if (!res.ok) {
        Alert.alert(chosen === 'takeDown' ? 'The post is down, the report is still open' : 'Error', staffErrorCopy(res.error, 'The decision was not saved.'));
        return;
      }
      const finish = () => { onDone(); onClose(); }, unseen = action === 'approve' ? whyOthersDoNotSeeIt(res.data.postStatus) : null;
      if (unseen) Alert.alert('Approved', unseen, [{ text: 'OK', onPress: finish }]); else finish(); // the sheet stays until then: iOS drops a notice shown while one is closing
    } finally {
      setBusy(null);
    }
  } async function takeDown(): Promise<boolean> { // the same decision as "Reject" on the post itself: audited, and its author is told why
    const post = await moderateMediaItem(reportedPost!, 'reject', { target: 'post', reason: reason.trim() }); if (!post.ok) Alert.alert('Error', staffErrorCopy(post.error, 'The post was not taken down.')); return post.ok; }
  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <DraftDismiss accessible={false} style={sc.backdrop} onPress={onClose} />
      <View style={[sc.sheet, { paddingBottom: insets.bottom + space.md }]}>
        <View style={sc.sheetHeader}>
          <Text style={sc.sheetTitle} numberOfLines={1}>{title}</Text>
          <DraftDismiss accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={10} style={sc.closeBtn}>
            <X size={20} color={color.ink} />
          </DraftDismiss>
        </View>

        <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets style={{ flex: 1 }} contentContainerStyle={{ padding: space.md, gap: space.md }}>
          <Text style={sc.sectionLabel}>{target === 'report' ? (reportedPost ? 'Reason (required, except for Handled). If you take the post down, the author is shown it.' : 'Reason (required, except for Handled)') : target === 'post' ? 'Reason (required for reject / flag). If you reject, the author is shown it.' : 'Reason (required for reject / flag)'}</Text>
          <DraftInput
            style={sc.input}
            value={reason}
            onChangeText={setReason}
            placeholder="Enter moderation reason…" accessibilityLabel="Moderation reason"
            placeholderTextColor={color.mute}
            multiline
            numberOfLines={3}
          />

          <View style={sc.actionsRow}>
            <Pressable accessibilityRole="button" accessibilityLabel={target === 'report' ? 'Handled' : 'Approve'} accessibilityState={{ busy: busy === 'approve' }}
              style={[sc.actionBtn, sc.actionGreen, busy === 'approve' && sc.actionBusy]}
              onPress={() => act('approve')}
              disabled={!!busy}
            >
              {busy === 'approve'
                ? <ActivityIndicator size="small" color="#fff" />
                : <><CheckCircle size={14} color="#fff" /><Text style={sc.actionBtnText}>{target === 'report' ? 'Handled' : 'Approve'}</Text></>
              }
            </Pressable>

            <Pressable accessibilityRole="button" accessibilityLabel={target === 'report' ? 'Dismiss' : 'Reject'} accessibilityState={{ busy: busy === 'reject' }}
              style={[sc.actionBtn, target === 'report' ? sc.actionGrey : sc.actionRed, busy === 'reject' && sc.actionBusy]}
              onPress={() => act('reject')}
              disabled={!!busy}
            >
              {busy === 'reject'
                ? <ActivityIndicator size="small" color="#fff" />
                : <><XCircle size={14} color="#fff" /><Text style={sc.actionBtnText}>{target === 'report' ? 'Dismiss' : 'Reject'}</Text></>
              }
            </Pressable>

            <Pressable accessibilityRole="button" accessibilityLabel="Escalate" accessibilityState={{ busy: busy === 'flag' }}
              style={[sc.actionBtn, sc.actionOrange, busy === 'flag' && sc.actionBusy]}
              onPress={() => act('flag')}
              disabled={!!busy}
            >
              {busy === 'flag'
                ? <ActivityIndicator size="small" color="#fff" />
                : <><Flag size={14} color="#fff" /><Text style={sc.actionBtnText}>Escalate</Text></>
              }
            </Pressable>
          </View>{target === 'report' ? <Text style={sc.cardMeta}>{`These decide about the report only. ${reportedPost ? 'The post' : 'The gem'} stays as it is.`}</Text> : null}{target === 'report' && reportedPost ? <View style={sc.actionsRow}><Pressable accessibilityRole="button" accessibilityLabel="Take the post down" accessibilityState={{ busy: busy === 'takeDown' }} style={[sc.actionBtn, sc.actionRed, busy === 'takeDown' && sc.actionBusy]} onPress={() => act('takeDown')} disabled={!!busy}>{busy === 'takeDown' ? <ActivityIndicator size="small" color="#fff" /> : <><XCircle size={14} color="#fff" /><Text style={sc.actionBtnText}>Take the post down</Text></>}</Pressable></View> : null}
        </FormScrollView>
      </View>
    </Modal>
  );
}

// ── Processing Failures tab ───────────────────────────────────────────────────

function FailuresTab() {
  const [items, setItems] = useState<MediaProcessingFailure[]>([]); const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selected, setSelected] = useState<MediaProcessingFailure | null>(null);
  const [sheetVisible, setSheetVisible] = useState(false);

  const load = useCallback(async (isRefresh = false) => {
    if (!isRefresh) setLoading(true);
    const res = await getMediaProcessingFailures({ limit: 50 });
    if (res.ok) setItems(res.data.items); setFailed(!res.ok);
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  if (loading) {
    return <View style={sc.center}><ActivityIndicator color={color.ink} /></View>;
  }

  return (
    <>
      <FlatList
        data={items}
        keyExtractor={(i) => i.id}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(true); }} />}
        ListHeaderComponent={failed && items.length > 0 ? <ListNotRefreshed onRetry={() => { void load(true); }} /> : null}
        ListEmptyComponent={failed ? <ErrorState message="The processing failures could not be loaded." onRetry={() => { void load(); }} /> : <Text style={sc.empty}>No processing failures</Text>}
        renderItem={({ item }) => (
          <Pressable accessibilityRole="button"
            style={sc.card}
            onPress={() => { setSelected(item); setSheetVisible(true); }}
          >
            <View style={sc.thumbWrap}>
              {item.thumbnail_url
                ? <CachedImage source={{ uri: item.thumbnail_url }} style={sc.thumb} resizeMode="cover" fallbackLabel="" />
                : <View style={[sc.thumb, sc.thumbFallback]}>
                    {item.media_type === 'video'
                      ? <Video size={20} color={color.mute} />
                      : <ImageIcon size={20} color={color.mute} />
                    }
                  </View>
              }
            </View>
            <View style={sc.cardBody}>
              <Text style={sc.cardTitle} numberOfLines={1}>{item.post_id}</Text>
              <View style={sc.badgeRow}>
                <View style={[sc.chip, { backgroundColor: statusColor(item.processing_status) }]}>
                  <Text style={sc.chipText}>{item.processing_status}</Text>
                </View>
                <View style={sc.chip}>
                  <Text style={sc.chipText}>{item.media_type}</Text>
                </View>
              </View>
              <Text style={sc.cardDate}>{fmtDate(item.created_at)}</Text>
            </View>
            <ChevronRight size={16} color={color.mute} />
          </Pressable>
        )}
      />
      <ModerateSheet
        visible={sheetVisible}
        title={`Processing failure: ${selected?.post_id?.slice(0, 8) ?? ''}…`}
        itemId={selected?.post_id ?? null}
        target="post"
        onClose={() => setSheetVisible(false)}
        onDone={() => { void load(); }}
      />
    </>
  );
}

// ── Reported tab ──────────────────────────────────────────────────────────────

function ReportedTab() {
  const [items, setItems] = useState<MediaReport[]>([]); const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selected, setSelected] = useState<MediaReport | null>(null);
  const [sheetVisible, setSheetVisible] = useState(false);

  const load = useCallback(async (isRefresh = false) => {
    if (!isRefresh) setLoading(true);
    const res = await getMediaReported({ limit: 50 }); // no status: the server's default is every UNRESOLVED report (open + in_review); 'open' alone hid the in_review ones
    if (res.ok) setItems(res.data.items); setFailed(!res.ok);
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  if (loading) {
    return <View style={sc.center}><ActivityIndicator color={color.ink} /></View>;
  }

  return (
    <>
      <FlatList
        data={items}
        keyExtractor={(i) => i.id}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(true); }} />}
        ListHeaderComponent={failed && items.length > 0 ? <ListNotRefreshed onRetry={() => { void load(true); }} /> : null}
        ListEmptyComponent={failed ? <ErrorState message="The reported items could not be loaded." onRetry={() => { void load(); }} /> : <Text style={sc.empty}>No reported items</Text>}
        renderItem={({ item }) => (
          <Pressable accessibilityRole="button"
            style={sc.card}
            onPress={() => { setSelected(item); setSheetVisible(true); }}
          >
            <View style={sc.thumbWrap}>
              {item.primaryMedia?.thumbnail_url
                ? <CachedImage source={{ uri: item.primaryMedia.thumbnail_url }} style={sc.thumb} resizeMode="cover" fallbackLabel="" />
                : <View style={[sc.thumb, sc.thumbFallback]}><Flag size={20} color={color.mute} /></View>
              }
            </View>
            <View style={sc.cardBody}>
              <Text style={sc.cardTitle} numberOfLines={1}>{item.reason_code}</Text>
              {!!item.reason_detail && (
                <Text style={sc.cardMeta} numberOfLines={2}>{item.reason_detail}</Text>
              )}
              <View style={sc.badgeRow}>
                <View style={[sc.chip, { backgroundColor: statusColor(item.status) }]}>
                  <Text style={sc.chipText}>{item.status}</Text>
                </View>
              </View>
              <Text style={sc.cardDate}>{fmtDate(item.created_at)}</Text>
            </View>
            <ChevronRight size={16} color={color.mute} />
          </Pressable>
        )}
      />
      <ModerateSheet
        visible={sheetVisible}
        title={`Report: ${selected?.reason_code?.slice(0, 30) ?? ''}…`}
        itemId={selected?.id ?? null} reportedPost={selected?.target_type === 'post' ? selected.target_id : null}
        target="report"
        onClose={() => setSheetVisible(false)}
        onDone={() => { void load(); }}
      />
    </>
  );
}

// ── Wrong Place tab ───────────────────────────────────────────────────────────

function WrongPlaceTab() {
  const [items, setItems] = useState<WrongPlaceReport[]>([]); const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selected, setSelected] = useState<WrongPlaceReport | null>(null);
  const [sheetVisible, setSheetVisible] = useState(false);

  const load = useCallback(async (isRefresh = false) => {
    if (!isRefresh) setLoading(true);
    const res = await getMediaWrongPlace({ limit: 50 }); // no status: every UNRESOLVED report (open + in_review), as the Reported tab
    if (res.ok) setItems(res.data.items); setFailed(!res.ok);
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  if (loading) {
    return <View style={sc.center}><ActivityIndicator color={color.ink} /></View>;
  }

  return (
    <>
      <FlatList
        data={items}
        keyExtractor={(i) => i.id}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(true); }} />}
        ListHeaderComponent={failed && items.length > 0 ? <ListNotRefreshed onRetry={() => { void load(true); }} /> : null}
        ListEmptyComponent={failed ? <ErrorState message="The wrong-place reports could not be loaded." onRetry={() => { void load(); }} /> : <Text style={sc.empty}>No wrong-place reports</Text>}
        renderItem={({ item }) => (
          <Pressable accessibilityRole="button"
            style={sc.card}
            onPress={() => { setSelected(item); setSheetVisible(true); }}
          >
            <View style={sc.thumbWrap}>
              <View style={[sc.thumb, sc.thumbFallback]}><MapPin size={20} color={color.mute} /></View>
            </View>
            <View style={sc.cardBody}>
              <Text style={sc.cardTitle} numberOfLines={1}>{item.target_id}</Text>
              <Text style={sc.cardMeta} numberOfLines={2}>{item.reason_code}{item.reason_detail ? ` — ${item.reason_detail}` : ''}</Text>
              <View style={sc.badgeRow}>
                <View style={[sc.chip, { backgroundColor: statusColor(item.status) }]}>
                  <Text style={sc.chipText}>{item.status}</Text>
                </View>
              </View>
              <Text style={sc.cardDate}>{fmtDate(item.created_at)}</Text>
            </View>
            <ChevronRight size={16} color={color.mute} />
          </Pressable>
        )}
      />
      <ModerateSheet
        visible={sheetVisible}
        title="Wrong-place report"
        itemId={selected?.id ?? null}
        target="report"
        onClose={() => setSheetVisible(false)}
        onDone={() => { void load(); }}
      />
    </>
  );
}

// ── Gems Pending tab ──────────────────────────────────────────────────────────

function GemsPendingTab() {
  const [items, setItems] = useState<GemPendingItem[]>([]); const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selected, setSelected] = useState<GemPendingItem | null>(null);
  const [sheetVisible, setSheetVisible] = useState(false);

  const load = useCallback(async (isRefresh = false) => {
    if (!isRefresh) setLoading(true);
    const res = await getMediaGemsPending({ limit: 50 });
    if (res.ok) setItems(res.data.items); setFailed(!res.ok);
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  if (loading) {
    return <View style={sc.center}><ActivityIndicator color={color.ink} /></View>;
  }

  return (
    <>
      <FlatList
        data={items}
        keyExtractor={(i) => i.id}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(true); }} />}
        ListHeaderComponent={failed && items.length > 0 ? <ListNotRefreshed onRetry={() => { void load(true); }} /> : null}
        ListEmptyComponent={failed ? <ErrorState message="The pending Gems submissions could not be loaded." onRetry={() => { void load(); }} /> : <Text style={sc.empty}>No pending Gems submissions</Text>}
        renderItem={({ item }) => (
          <Pressable accessibilityRole="button"
            style={sc.card}
            onPress={() => { setSelected(item); setSheetVisible(true); }}
          >
            <View style={sc.thumbWrap}>
              {item.image_url
                ? <CachedImage source={{ uri: item.image_url }} style={sc.thumb} resizeMode="cover" fallbackLabel="" />
                : <View style={[sc.thumb, sc.thumbFallback]}><Zap size={20} color={color.mute} /></View>
              }
            </View>
            <View style={sc.cardBody}>
              <Text style={sc.cardTitle} numberOfLines={1}>{item.name}</Text>
              <Text style={sc.cardMeta}>{item.city} · {item.category}</Text>
              {item.description && (
                <Text style={sc.cardMeta} numberOfLines={2}>{item.description}</Text>
              )}
              <Text style={sc.cardDate}>{fmtDate(item.created_at)}</Text>
            </View>
            <ChevronRight size={16} color={color.mute} />
          </Pressable>
        )}
      />
      <ModerateSheet
        visible={sheetVisible}
        title={`Gem: ${selected?.name ?? selected?.id?.slice(0, 12) ?? ''}…`}
        itemId={selected?.id ?? null}
        target="hidden_gem"
        onClose={() => setSheetVisible(false)}
        onDone={() => { void load(); }}
      />
    </>
  );
}

// ── AI Provenance tab ─────────────────────────────────────────────────────────

function AiProvenanceTab() {
  const [items, setItems] = useState<AiProvenanceItem[]>([]); const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selected, setSelected] = useState<AiProvenanceItem | null>(null);
  const [sheetVisible, setSheetVisible] = useState(false);

  const load = useCallback(async (isRefresh = false) => {
    if (!isRefresh) setLoading(true);
    const res = await getMediaAiProvenance({ limit: 50 });
    if (res.ok) setItems(res.data.items); setFailed(!res.ok);
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  if (loading) {
    return <View style={sc.center}><ActivityIndicator color={color.ink} /></View>;
  }

  return (
    <>
      <FlatList
        data={items}
        keyExtractor={(i) => i.id}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(true); }} />}
        ListHeaderComponent={failed && items.length > 0 ? <ListNotRefreshed onRetry={() => { void load(true); }} /> : null}
        ListEmptyComponent={failed ? <ErrorState message="The AI-provenance items could not be loaded." onRetry={() => { void load(); }} /> : <Text style={sc.empty}>No AI-provenance flagged items</Text>}
        renderItem={({ item }) => (
          <Pressable accessibilityRole="button"
            style={sc.card}
            onPress={() => { setSelected(item); setSheetVisible(true); }}
          >
            <View style={sc.thumbWrap}>
              {(item.thumbnail_url ?? item.source_url)
                ? <CachedImage source={{ uri: (item.thumbnail_url ?? item.source_url)! }} style={sc.thumb} resizeMode="cover" fallbackLabel="" />
                : <View style={[sc.thumb, sc.thumbFallback]}><AlertTriangle size={20} color={color.mute} /></View>
              }
            </View>
            <View style={sc.cardBody}>
              <Text style={sc.cardTitle} numberOfLines={1}>
                {item.entity_type ?? item.media_type ?? 'media'} · {(item.entity_id ?? item.post_id ?? item.id).slice(0, 8)}…
              </Text>
              <View style={sc.badgeRow}>
                {item.image_source_type && (
                  <View style={[sc.chip, { backgroundColor: '#8B5CF6' }]}>
                    <Text style={sc.chipText}>{item.image_source_type}</Text>
                  </View>
                )}
                {item.accuracy_status && (
                  <View style={[sc.chip, { backgroundColor: '#6366F1' }]}>
                    <Text style={sc.chipText}>{item.accuracy_status}</Text>
                  </View>
                )}
                {item.disclaimer_required && (
                  <View style={[sc.chip, { backgroundColor: '#F59E0B' }]}>
                    <Text style={sc.chipText}>disclaimer</Text>
                  </View>
                )}
              </View>
              <Text style={sc.cardDate}>{fmtDate(item.created_at)}</Text>
            </View>
            <ChevronRight size={16} color={color.mute} />
          </Pressable>
        )}
      />
      <ModerateSheet
        visible={sheetVisible}
        title="AI Provenance item"
        itemId={selected?.post_id ?? selected?.entity_id ?? selected?.id ?? null}
        target={selected?.entity_type ? 'post' : 'post_media'}
        onClose={() => setSheetVisible(false)}
        onDone={() => { void load(); }}
      />
    </>
  );
}

// ── Root screen ───────────────────────────────────────────────────────────────

export default function AdminMediaScreen() {
  const insets = useSafeAreaInsets();
  const [activeTab, setActiveTab] = useState<TabKey>('failures');

  useRequireAdmin();

  return (
    <View style={[sc.root, { paddingTop: insets.top }]}>
      {/* Header */}
      <View style={sc.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => returnToPreviousScreen('/profile/edit/connected')} hitSlop={12} style={sc.backBtn}>
          <ArrowLeft size={22} color={color.ink} />
        </Pressable>
        <Text style={sc.headerTitle}>Media Review</Text>
        <View style={{ width: 36 }} />
      </View>

      {/* Tab bar */}
      <ScrollView keyboardShouldPersistTaps="handled"
        horizontal
        showsHorizontalScrollIndicator={false}
        style={sc.tabBar}
        contentContainerStyle={sc.tabBarContent}
      >
        {TABS.map((tab) => (
          <Pressable accessibilityRole="tab" accessibilityState={{ selected: activeTab === tab.key }}
            key={tab.key}
            style={[sc.tabItem, activeTab === tab.key && sc.tabItemActive]}
            onPress={() => setActiveTab(tab.key)}
          >
            <Text style={[sc.tabLabel, activeTab === tab.key && sc.tabLabelActive]}>
              {tab.label}
            </Text>
          </Pressable>
        ))}
      </ScrollView>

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
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const sc = StyleSheet.create({
  root:        { flex: 1, backgroundColor: color.paper },
  header:      { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.md, paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: color.haze },
  backBtn:     { width: 36, height: 36, justifyContent: 'center' },
  headerTitle: { flex: 1, textAlign: 'center', ...t.heading, color: color.ink },

  tabBar:        { flexGrow: 0, flexShrink: 0, borderBottomWidth: 1, borderBottomColor: color.haze },
  tabBarContent: { paddingHorizontal: space.md, gap: space.sm, flexDirection: 'row', paddingVertical: space.xs },
  tabItem:       { paddingHorizontal: space.md, paddingVertical: space.xs, borderRadius: radius.pill, backgroundColor: color.haze },
  tabItemActive: { backgroundColor: color.ink },
  tabLabel:      { ...t.small, color: color.mute },
  tabLabelActive:{ ...t.small, color: color.paper },

  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  empty:  { textAlign: 'center', ...t.body, color: color.mute, marginTop: space.xl },

  card:      { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.md, paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: color.haze },
  thumbWrap: { width: 60, height: 60, borderRadius: radius.sm, overflow: 'hidden' },
  thumb:     { width: 60, height: 60 },
  thumbFallback: { backgroundColor: color.haze, justifyContent: 'center', alignItems: 'center' },
  cardBody:  { flex: 1, gap: 2 },
  cardTitle: { ...t.bodyStrong, color: color.ink },
  cardMeta:  { ...t.small, color: color.mute },
  cardDate:  { ...t.small, color: color.faint },

  badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
  chip:     { backgroundColor: '#6B7280', borderRadius: radius.pill, paddingHorizontal: 6, paddingVertical: 2 },
  chipText: { ...t.stamp, color: '#fff', fontSize: 10 },

  // Moderate sheet
  backdrop:    { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet:       { position: 'absolute', bottom: 0, left: 0, right: 0, backgroundColor: color.paper, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, maxHeight: '80%' as any },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', padding: space.md, borderBottomWidth: 1, borderBottomColor: color.haze },
  sheetTitle:  { flex: 1, ...t.heading, color: color.ink },
  closeBtn:    { width: 32, height: 32, justifyContent: 'center', alignItems: 'center' },
  sectionLabel:{ ...t.small, color: color.mute, textTransform: 'uppercase' as const, letterSpacing: 0.5, marginBottom: 4 },
  input:       { borderWidth: 1, borderColor: color.haze, borderRadius: radius.sm, padding: space.sm, ...t.body, color: color.ink, backgroundColor: color.paper, minHeight: 80, textAlignVertical: 'top' as const },
  actionsRow:  { flexDirection: 'row', gap: space.sm },
  actionBtn:   { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, paddingVertical: space.sm, borderRadius: radius.sm },
  actionBusy:  { opacity: 0.6 },
  actionGreen: { backgroundColor: '#10B981' },
  actionRed:   { backgroundColor: '#EF4444' }, actionGrey: { backgroundColor: '#6B7280' },
  actionOrange:{ backgroundColor: '#F59E0B' },
  actionBtnText: { ...t.bodyStrong, color: '#fff' },
});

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

// ── Under review tab ──────────────────────────────────────────────────────────
// Declared at the end so that no cited line above moves.

function InReviewTab() {
  const [items, setItems] = useState<PostInReview[]>([]);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selected, setSelected] = useState<PostInReview | null>(null);

  const load = useCallback(async (isRefresh = false) => {
    if (!isRefresh) setLoading(true);
    const res = await getPostsInReview({ limit: 50 });
    if (res.ok) setItems(res.data.items);
    setFailed(!res.ok);
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  if (loading) {
    return <View style={sc.center}><ActivityIndicator color={color.ink} /></View>;
  }

  return (
    <>
      <FlatList
        data={items}
        keyExtractor={(i) => i.id}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(true); }} />}
        ListHeaderComponent={failed && items.length > 0 ? <ListNotRefreshed onRetry={() => { void load(true); }} /> : null}
        ListEmptyComponent={failed ? <ErrorState message="The posts under review could not be loaded." onRetry={() => { void load(); }} /> : <Text style={sc.empty}>No posts under review</Text>}
        renderItem={({ item }) => (
          <Pressable style={sc.card} accessibilityRole="button" onPress={() => setSelected(item)}>
            <View style={sc.thumbWrap}>
              {item.primaryMedia?.thumbnail_url
                ? <CachedImage source={{ uri: item.primaryMedia.thumbnail_url }} style={sc.thumb} resizeMode="cover" fallbackLabel="" />
                : <View style={[sc.thumb, sc.thumbFallback]}><Flag size={20} color={color.mute} /></View>
              }
            </View>
            <View style={sc.cardBody}>
              <Text style={sc.cardTitle} numberOfLines={6}>{item.content?.trim() || 'No words, only photos or videos'}</Text>
              <Text style={sc.cardMeta} numberOfLines={2}>
                {item.heldBy === 'moderator' ? item.reason ?? 'Flagged by a moderator' : 'Held by the server: many posts at one place within a day'}
              </Text>
              <Text style={sc.cardDate}>{fmtDate(item.created_at)}</Text>
            </View>
            <ChevronRight size={16} color={color.mute} />
          </Pressable>
        )}
      />
      <ModerateSheet
        visible={selected !== null}
        title="Post under review"
        itemId={selected?.id ?? null}
        target="post"
        onClose={() => setSelected(null)}
        onDone={() => { void load(); }}
      />
    </>
  );
}
