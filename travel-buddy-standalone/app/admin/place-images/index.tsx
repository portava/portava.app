/**
 * Admin: place images review & moderation.
 *
 * Two tabs:
 *  • Review queue: paginated cards of place images pending admin sign-off.
 *  • Reports: unresolved user wrong-place reports with quick actions.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, FlatList, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { Check, ChevronDown, Flag, Info, RefreshCw, ShieldCheck, X } from 'lucide-react-native';
import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';
import { ListNotRefreshed } from '../../../src/components/ui/ListNotRefreshed';
import {
  AdminActions, AdminButton, AdminConfirmBar, AdminEmpty, AdminError, AdminFacts, AdminField, AdminFilters, AdminLoading, AdminNotice, AdminPage, AdminPanel, AdminRecord, AdminRow, AdminSection, AdminSheet, StatusWord, StatusWords, adminLook, inWords, type AdminTone,
} from '../../../src/components/admin/AdminKit';
import { AdminPicture, AdminThumb } from '../../../src/components/admin/AdminPicture';
import { brand } from '../../../src/theme/brand';
import { space } from '../../../src/theme/tokens'; import { staffErrorCopy } from '../../../src/lib/errorCopy';
import {
  approvePlaceImage,
  downgradePlaceImage,
  getPlaceImageDetail,
  getPlaceImageQueue,
  getPlaceImageReports,
  rejectPlaceImage,
  replacePlaceImage,
  resolvePlaceImageReport,
  type PlaceImageDetail,
  type PlaceImageQueueItem,
  type PlaceImageReport,
} from '../../../src/services/adminPlaceImages';

type Tab = 'queue' | 'reports';

// ── Filter chips ──────────────────────────────────────────────────────────────

type FilterChipId = 'all' | 'needs_review' | 'has_reports' | 'ai_grounded' | 'unverified';

interface FilterChipDef {
  id: FilterChipId;
  label: string;
  /** Query params forwarded to GET /admin/place-images/queue */
  serverFilters: { accuracy_status?: string; image_source_type?: string; has_reports?: boolean };
  /**
   * Optional post-fetch predicate applied client-side when the backend has no
   * direct param for this concept (e.g. the compound needsReview flag).
   */
  clientFilter?: (item: PlaceImageQueueItem) => boolean;
}

const FILTER_CHIPS: FilterChipDef[] = [
  { id: 'all',          label: 'All',         serverFilters: {} },
  {
    id: 'needs_review', label: 'Needs review', serverFilters: {},
    // Mirrors isHighImportance() on the server: reference_grounded_ai images
    // whose accuracy has not been finalised (verified_real / reference_grounded).
    clientFilter: (item) => item.needsReview,
  },
  { id: 'has_reports',  label: 'Has reports',  serverFilters: { has_reports: true } },
  { id: 'ai_grounded',  label: 'AI-grounded',  serverFilters: { image_source_type: 'reference_grounded_ai' } },
  { id: 'unverified',   label: 'Unverified',   serverFilters: { accuracy_status: 'unverified' } },
];

// ── The accuracy of an image, in a word and its colour ────────────────────────

const ACCURACY: Record<string, AdminTone> = { verified_real: 'good', reference_grounded: 'on', illustrative_only: 'wait', rejected: 'bad' }; // the rest: unverified
const Accuracy = ({ status }: { status: string }) => <StatusWord tone={ACCURACY[status] ?? 'off'} label={inWords(status)} />;
const sourceWords = (source: string | null) => source ? inWords(source) : 'Source not known';

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return 'Not known';
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

// ── PlaceImageReviewCard ──────────────────────────────────────────────────────

function PlaceImageReviewCard({
  item,
  onPress,
}: {
  item: PlaceImageQueueItem;
  onPress: () => void;
}) {
  return (
    <AdminRow
      onPress={onPress}
      title={item.entity_id} sub={fmtDate(item.created_at)}
      lead={<AdminThumb uri={item.source_image_url ?? item.source_url ?? null} />}
      cells={[{ label: 'Source', value: sourceWords(item.image_source_type), share: 1.2 }]}
      status={<StatusWords>
        {item.needsReview && <StatusWord tone="wait" label="Needs review" />}
        <Accuracy status={item.accuracy_status} />
        {item.reportCount > 0 && <StatusWord tone="bad" icon={Flag} label={`${item.reportCount} report${item.reportCount !== 1 ? 's' : ''}`} />}
      </StatusWords>}
    />
  );
}

// ── PlaceImageReviewSheet ─────────────────────────────────────────────────────

function PlaceImageReviewSheet({
  visualId,
  visible,
  onClose,
  onActioned,
}: {
  visualId: string | null;
  visible: boolean;
  onClose: () => void;
  onActioned: (id: string) => void;
}) {
  const [detail, setDetail] = useState<PlaceImageDetail | null>(null);
  const [loading, setLoading] = useState(false), [failed, setFailed] = useState<string | null>(null), [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [replaceUrl, setReplaceUrl] = useState('');
  const [replaceType, setReplaceType] = useState('official');
  const [showReplace, setShowReplace] = useState(false);
  const [showRejectForm, setShowRejectForm] = useState(false);
  const [rejectReason, setRejectReason] = useState('');

  useEffect(() => {
    if (!visible || !visualId) { // nothing begun about this picture is there for the next one
      setDetail(null); setFailed(null); setShowReplace(false); setReplaceUrl(''); setReplaceType('official'); setShowRejectForm(false); setRejectReason('');
      return;
    }
    let asked = true; // a late answer about another picture is not shown over this one: Approve would be for the wrong one
    setLoading(true); setFailed(null);
    getPlaceImageDetail(visualId).then((res) => {
      if (!asked) return;
      if (res.ok) setDetail(res.data); else setFailed(staffErrorCopy(res.error, 'The image could not be loaded.'));
      setLoading(false);
    });
    return () => { asked = false; };
  }, [visible, visualId, attempt]);

  if (!visualId) return null;

  const visual = detail?.visual;

  async function act(key: string, fn: () => Promise<void>) {
    setBusy(key);
    try { await fn(); } finally { setBusy(null); }
  }

  async function handleApprove() {
    if (!visualId) return;
    await act('approve', async () => {
      const res = await approvePlaceImage(visualId);
      if (!res.ok) { Alert.alert('There was a problem', staffErrorCopy(res.error, 'The decision was not saved.')); return; }
      onActioned(visualId);
      onClose();
    });
  }

  function handleReject() {
    if (!visualId) return;
    setRejectReason('');
    setShowRejectForm(true);
  }

  async function handleConfirmReject() {
    if (!visualId) return;
    if (!rejectReason.trim()) { Alert.alert('Required', 'Please enter a reason for rejection.'); return; }
    await act('reject', async () => {
      const res = await rejectPlaceImage(visualId, rejectReason.trim());
      if (!res.ok) { Alert.alert('There was a problem', staffErrorCopy(res.error, 'The decision was not saved.')); return; }
      onActioned(visualId);
      onClose();
    });
  }

  async function handleDowngrade() {
    if (!visualId) return;
    Alert.alert(
      'Downgrade image',
      'Move from reference-grounded AI to generic illustration and add disclaimer?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Downgrade',
          style: 'destructive',
          onPress: async () => {
            await act('downgrade', async () => {
              const res = await downgradePlaceImage(visualId);
              if (!res.ok) { Alert.alert('There was a problem', staffErrorCopy(res.error, 'The image was not downgraded.')); return; }
              onActioned(visualId);
              onClose();
            });
          },
        },
      ],
    );
  }

  async function handleReplace() {
    if (!visualId || !replaceUrl.trim()) {
      Alert.alert('There was a problem', 'Please enter a valid image URL');
      return;
    }
    await act('replace', async () => {
      const res = await replacePlaceImage(visualId, replaceUrl.trim(), replaceType);
      if (!res.ok) { Alert.alert('There was a problem', staffErrorCopy(res.error, 'The image was not replaced.')); return; }
      onActioned(visualId);
      onClose();
    });
  }

  const picture = visual ? visual.source_image_url ?? visual.source_url : null;
  const shutReplace = () => { setReplaceUrl(''); setReplaceType('official'); setShowReplace(false); };

  return (
    <AdminSheet visible={visible} title="Image review" onClose={onClose}
      foot={loading || !visual ? null : (
        <AdminActions style={look.foot}>
          <AdminButton tone="primary" icon={Check} label="Approve" onPress={handleApprove} disabled={!!busy} busy={busy === 'approve'} />
          <AdminButton tone="danger" icon={X} label="Reject" onPress={handleReject} disabled={!!busy} busy={busy === 'reject'} />
          {visual.image_source_type === 'reference_grounded_ai' && (
            <AdminButton icon={ChevronDown} label="Downgrade" onPress={handleDowngrade} disabled={!!busy} busy={busy === 'downgrade'} />
          )}
          <AdminButton dismiss={showReplace} selected={showReplace} icon={RefreshCw} label="Replace" onPress={() => { if (showReplace) shutReplace(); else setShowReplace(true); }} disabled={!!busy} />
        </AdminActions>
      )}
    >
      {loading && <AdminLoading label="Loading the image" rows={2} />}
      {!loading && failed && <AdminError title="The image could not be loaded" message={failed} onRetry={() => setAttempt((n) => n + 1)} />}

      {!loading && visual && (
        <>
          {/* Reject form (cross-platform: no Alert.prompt) */}
          {showRejectForm && (
            <AdminPanel>
              <AdminField draft label="Reject the image" value={rejectReason} onChangeText={setRejectReason}
                placeholder="Reason for rejection (required)" accessibilityLabel="Reason for rejection (required)" multiline numberOfLines={3} autoFocus />
              <AdminConfirmBar actions={<>
                <AdminButton dismiss tone="clear" label="Cancel" onPress={() => setShowRejectForm(false)} disabled={!!busy} />
                <AdminButton tone="paper" label="Confirm reject" onPress={handleConfirmReject} disabled={!!busy} busy={busy === 'reject'} />
              </>}>The image is rejected with this reason.</AdminConfirmBar>
            </AdminPanel>
          )}

          {/* Replace form */}
          {showReplace && (
            <AdminPanel>
              <AdminField draft label="New image URL" value={replaceUrl} onChangeText={setReplaceUrl} placeholder="https://..." autoCapitalize="none" keyboardType="url" autoFocus />
              <AdminField draft label="Source type" value={replaceType} onChangeText={setReplaceType} placeholder="official" autoCapitalize="none" />
              <AdminActions>
                <AdminButton tone="primary" label="Confirm replace" onPress={handleReplace} disabled={!!busy} busy={busy === 'replace'} />
              </AdminActions>
            </AdminPanel>
          )}

          {/* Candidate image */}
          {!!picture && <AdminPicture uri={picture} label="Candidate place image" />}

          {/* Place data */}
          {detail?.place && (
            <AdminSection title="Canonical place">
              <AdminFacts selectable facts={[
                ['Name', detail.place.name],
                ['Category', inWords(detail.place.primary_category)],
                detail.place.city && ['City', detail.place.city],
                ['Place ID', detail.place.id],
              ]} />
            </AdminSection>
          )}

          {/* Provenance metadata */}
          <AdminSection title="Provenance">
            {visual.disclaimer_required && <AdminNotice tone="warn" icon={Info}>Disclaimer required</AdminNotice>}
            <AdminFacts selectable facts={[
              ['Source type', sourceWords(visual.image_source_type)],
              ['Accuracy status', <Accuracy key="accuracy" status={visual.accuracy_status} />],
              ['Generation method', visual.generation_method ? inWords(visual.generation_method) : 'Not known'],
              ['Generated with AI', visual.generated_with_ai ? 'Yes' : 'No'],
              ['Source provider', visual.source_provider ?? 'Not known'],
              ['Source URL', visual.source_url ?? 'Not known'],
              ['Canonical place ID', visual.canonical_place_id ?? 'None'],
              ['Verified by', visual.verified_by ?? 'Nobody yet'],
              ['Verified at', visual.verified_at ? fmtDate(visual.verified_at) : 'Not yet'],
            ]} />
          </AdminSection>

          {/* Reference images side-by-side */}
          {Array.isArray(visual.reference_asset_ids) && visual.reference_asset_ids.length > 0 && (
            <AdminSection title="Reference assets" count={visual.reference_asset_ids.length}>
              <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} style={look.lane} contentContainerStyle={look.references}>
                {(visual.reference_asset_ids as string[]).map((assetId, i) => (
                  <View key={assetId} style={look.reference}>
                    <Text style={adminLook.strong}>{`Reference ${i + 1}`}</Text>
                    <Text style={adminLook.code} numberOfLines={1}>{assetId}</Text>
                  </View>
                ))}
              </ScrollView>
            </AdminSection>
          )}

          {/* User reports */}
          {detail?.userReports && detail.userReports.length > 0 && (
            <AdminSection title="User reports" count={detail.userReports.length} style={look.tight}>
              {detail.userReports.map((r) => (
                <AdminRow key={r.id} title={inWords(r.report_reason)} sub={`${r.reporterHandle ? `@${r.reporterHandle}` : 'Anonymous'} · ${fmtDate(r.created_at)}`} status={<StatusWord state={r.status} />} />
              ))}
            </AdminSection>
          )}
        </>
      )}
    </AdminSheet>
  );
}

// ── ReportsTab ────────────────────────────────────────────────────────────────

function ReportsTab() {
  const [reports, setReports] = useState<PlaceImageReport[]>([]);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async (isRefresh = false) => {
    if (!isRefresh) setLoading(true);
    const res = await getPlaceImageReports({ status: 'pending', limit: 50 });
    if (res.ok) setReports(res.data.items);
    setFailed(!res.ok);
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  async function handleQuickAction(
    report: PlaceImageReport,
    action: 'image_rejected' | 'no_action',
  ) {
    const label = action === 'image_rejected' ? 'Reject image' : 'No action';
    Alert.alert(
      label,
      action === 'image_rejected'
        ? 'Reject the reported image and mark this report resolved?'
        : 'Mark this report resolved with no action taken?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: label,
          style: action === 'image_rejected' ? 'destructive' : 'default',
          onPress: async () => {
            setBusy(report.id);
            const res = await resolvePlaceImageReport(report.id, action);
            setBusy(null);
            if (!res.ok) { Alert.alert('There was a problem', staffErrorCopy(res.error, 'The report was not closed.')); return; }
            // Optimistic remove
            setReports((prev) => prev.filter((r) => r.id !== report.id));
          },
        },
      ],
    );
  }

  if (loading) return <AdminLoading label="Loading the reports" />;
  if (failed && reports.length === 0) return <AdminError message="The image reports could not be loaded." onRetry={() => { void load(); }} retryLabel="Retry" />;
  if (reports.length === 0) return <AdminEmpty icon={ShieldCheck} message="No unresolved reports" />;

  return (
    <FlatList
      data={reports}
      keyExtractor={(r) => r.id}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          tintColor={brand.orange}
          onRefresh={() => { setRefreshing(true); load(true); }}
        />
      }
      ListHeaderComponent={failed ? <ListNotRefreshed onRetry={() => { void load(true); }} /> : null}
      contentContainerStyle={adminLook.list}
      renderItem={({ item }) => (
        <AdminRecord
          title={inWords(item.report_reason)}
          meta={`${item.reporterHandle ? `@${item.reporterHandle}` : 'Anonymous'} · ${fmtDate(item.created_at)}`}
          status={<StatusWord state={item.status ?? 'pending'} />}
          actions={<AdminActions>
            <AdminButton tone="danger" icon={X} label="Reject image" onPress={() => handleQuickAction(item, 'image_rejected')} disabled={!!busy} busy={busy === item.id} />
            <AdminButton label="No action" onPress={() => handleQuickAction(item, 'no_action')} disabled={!!busy} />
          </AdminActions>}
        >
          <Text style={adminLook.code} selectable>{item.place_id}</Text>
          {item.priorReviewActions && (
            <Text style={adminLook.meta}>
              Prior action: {inWords(item.priorReviewActions.accuracyStatus)}
              {item.priorReviewActions.verifiedAt ? ` · ${fmtDate(item.priorReviewActions.verifiedAt)}` : ''}
            </Text>
          )}
        </AdminRecord>
      )}
    />
  );
}

// ── Main screen ───────────────────────────────────────────────────────────────

export default function PlaceImagesAdminScreen() {
  useRequireAdmin();

  const [tab, setTab] = useState<Tab>('queue');

  // Queue state
  const [queueItems, setQueueItems] = useState<PlaceImageQueueItem[]>([]);
  const [queueLoading, setQueueLoading] = useState(true);
  const [queueFailed, setQueueFailed] = useState(false);
  const [queueRefreshing, setQueueRefreshing] = useState(false);
  const [queueTotal, setQueueTotal] = useState(0);

  // Filter chip state
  const [activeChip, setActiveChip] = useState<FilterChipId>('all');

  // Sheet state
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);

  const loadQueue = useCallback(async (isRefresh = false) => {
    if (!isRefresh) setQueueLoading(true);
    const chipDef = FILTER_CHIPS.find((c) => c.id === activeChip) ?? FILTER_CHIPS[0];
    const res = await getPlaceImageQueue({ limit: 50, page: 1, ...chipDef.serverFilters });
    if (res.ok) {
      const items = chipDef.clientFilter
        ? res.data.items.filter(chipDef.clientFilter)
        : res.data.items;
      setQueueItems(items);
      setQueueTotal(chipDef.clientFilter ? items.length : res.data.pagination.total);
    } else if (!isRefresh) { // the images on screen may belong to another filter
      setQueueItems([]);
      setQueueTotal(0);
    }
    setQueueFailed(!res.ok);
    setQueueLoading(false);
    setQueueRefreshing(false);
  }, [activeChip]);

  useEffect(() => { loadQueue(); }, [loadQueue]);

  function handleChipPress(chipId: FilterChipId) {
    if (chipId === activeChip) return;
    // Setting state causes loadQueue's identity to change (activeChip dep),
    // which triggers the useEffect — no direct loadQueue call needed.
    setActiveChip(chipId);
  }

  function openSheet(id: string) {
    setSelectedId(id);
    setSheetOpen(true);
  }

  function closeSheet() {
    setSheetOpen(false);
    setSelectedId(null);
  }

  function handleActioned(id: string) {
    // Optimistic remove from queue
    setQueueItems((prev) => prev.filter((item) => item.id !== id));
    setQueueTotal((prev) => Math.max(0, prev - 1));
  }

  return (
    <AdminPage title="Place images" onBack={() => returnToPreviousScreen('/profile/edit/connected')}
      top={<>
        <AdminFilters role="tab" value={tab} onChange={setTab} choices={[
          { key: 'queue', label: `Review queue${queueTotal > 0 ? ` (${queueTotal})` : ''}` },
          { key: 'reports', label: 'Reports' },
        ]} />
        {tab === 'queue' ? <AdminFilters label="Show" choices={FILTER_CHIPS.map(({ id, label }) => ({ key: id, label }))} value={activeChip} onChange={handleChipPress} /> : null}
      </>}
    >
      {/* Content */}
      {tab === 'queue' ? (
        queueLoading ? <AdminLoading label="Loading the queue" />
        : queueFailed && queueItems.length === 0 ? <AdminError message="The image queue could not be loaded." onRetry={() => { void loadQueue(); }} retryLabel="Retry" />
        : queueItems.length === 0 ? <AdminEmpty message="No images pending review" />
        : (
          <FlatList
            data={queueItems}
            keyExtractor={(item) => item.id}
            refreshControl={
              <RefreshControl
                refreshing={queueRefreshing}
                tintColor={brand.orange}
                onRefresh={() => { setQueueRefreshing(true); loadQueue(true); }}
              />
            }
            ListHeaderComponent={queueFailed ? <ListNotRefreshed onRetry={() => { void loadQueue(true); }} /> : null}
            contentContainerStyle={adminLook.table}
            renderItem={({ item }) => (
              <PlaceImageReviewCard
                item={item}
                onPress={() => openSheet(item.id)}
              />
            )}
          />
        )
      ) : (
        <ReportsTab />
      )}

      {/* Detail sheet */}
      <PlaceImageReviewSheet
        visualId={selectedId}
        visible={sheetOpen}
        onClose={closeSheet}
        onActioned={handleActioned}
      />
    </AdminPage>
  );
}

const look = StyleSheet.create({
  foot: { marginTop: 0 },
  tight: { gap: 4 },
  lane: { flexGrow: 0 },
  references: { gap: space.sm },
  reference: { width: 150, borderRadius: 16, backgroundColor: brand.soft, paddingHorizontal: 14, paddingVertical: 12, gap: 2 },
});
