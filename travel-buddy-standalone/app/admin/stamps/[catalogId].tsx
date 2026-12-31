/**
 * Admin — Stamp Studio detail page.
 * Shows metadata, candidate artwork side-by-side, approve/reject controls,
 * regenerate, earn history, and audit log.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Image, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { Check, Palette, RefreshCw, X } from 'lucide-react-native';
import {
  AdminActions, AdminButton, AdminConfirmBar, AdminEmpty, AdminFacts, AdminField, AdminLoading, AdminNotice, AdminPage, AdminPanel, AdminRow, AdminScroll, AdminSection, AdminSheet, StatusWord, adminLook, inWords,
} from '../../../src/components/admin/AdminKit';
import { brand } from '../../../src/theme/brand';
import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';
import { space, aspect } from '../../../src/theme/tokens'; import { staffErrorCopy } from '../../../src/lib/errorCopy';
import {
  getAdminCatalogEntry,
  activateStampVersion,
  rejectCatalogEntry,
  regenerateCatalogEntry,
  CURRENT_STYLE_VERSION,
  type CatalogDetail,
  type ArtworkVersion,
  type CatalogAuditEntry,
} from '../../../src/services/adminStamps'; import { dayOnly, dayTime } from '../../../src/lib/dateTime/dayTime.ts';

export default function StampCatalogDetail() {
  useRequireAdmin();

  const { catalogId } = useLocalSearchParams<{ catalogId: string }>();
  const [detail, setDetail]         = useState<CatalogDetail | null>(null);
  const [loading, setLoading]       = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [acting, setActing]         = useState(false);
  const [error, setError]           = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!catalogId) return;
    const res = await getAdminCatalogEntry(catalogId);
    if (res.ok) {
      setError(null);
      setDetail(res.data);
    } else {
      setError('Failed to load entry. Please try again.');
    }
    setLoading(false);
    setRefreshing(false);
  }, [catalogId]);

  useEffect(() => { load(); }, [load]);
  const onRefresh = useCallback(() => { setRefreshing(true); load(); }, [load]);

  const handleActivate = useCallback(async (versionId: string) => {
    setActing(true);
    const res = await activateStampVersion(catalogId!, versionId, 'Approved via admin studio');
    setActing(false);
    if (res.ok) {
      Alert.alert('Approved', 'This artwork version is now active for all users.');
      load();
    } else {
      Alert.alert('There was a problem', staffErrorCopy((res as any).error, 'Failed to activate version'));
    }
  }, [catalogId, load]);

  // Cross-platform reject flow. Alert.prompt is iOS-only (a no-op on
  // Android), so we collect the rejection reason via an inline modal instead.
  const [rejectVisible, setRejectVisible] = useState(false);
  const [rejectReason, setRejectReason]   = useState('');

  const handleReject = useCallback(() => {
    setRejectReason('');
    setRejectVisible(true);
  }, []);

  const submitReject = useCallback(async () => {
    const reason = rejectReason.trim();
    if (!reason) return;
    setRejectVisible(false);
    setActing(true);
    const res = await rejectCatalogEntry(catalogId!, reason);
    setActing(false);
    if (res.ok) { Alert.alert('Rejected', 'Catalog entry marked as rejected.'); load(); }
    else Alert.alert('There was a problem', staffErrorCopy((res as any).error, 'Failed to reject'));
  }, [catalogId, load, rejectReason]);

  const handleRegenerate = useCallback(() => {
    Alert.alert('Regenerate artwork', 'This will archive existing candidates and queue new AI generation. Continue?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Regenerate', style: 'destructive', onPress: async () => {
          setActing(true);
          const res = await regenerateCatalogEntry(catalogId!);
          setActing(false);
          if (res.ok) { Alert.alert('Queued', 'New artwork generation has been queued.'); load(); }
          else Alert.alert('There was a problem', staffErrorCopy((res as any).error, 'Failed to regenerate'));
        },
      },
    ]);
  }, [catalogId, load]);

  const back = () => returnToPreviousScreen('/admin/stamps');
  if (loading) return <AdminPage title="Stamp entry" onBack={back}><AdminLoading label="Loading the entry" /></AdminPage>;

  const failure = error ? <AdminNotice tone="bad" alert testID="catalog-detail-error">{error}</AdminNotice> : null;
  const refresh = <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={brand.orange} />;
  if (!detail) return (
    <AdminPage title="Stamp entry" onBack={back}>
      <AdminScroll refreshControl={refresh} testID="catalog-detail-scroll">
        {failure ?? <AdminEmpty message="Entry not found" detail="Pull down to try again." />}
      </AdminScroll>
    </AdminPage>
  );

  const { entry, versions, queue, audit, earnSample } = detail;
  const candidates = versions.filter((v) => v.status === 'candidate');
  const approved   = versions.find((v) => v.status === 'approved');

  // Degraded generation: worker records a shortfall on the queue row when
  // fewer candidates than expected were produced; candidate metadata carries
  // the same counts as a fallback.
  const meta = (candidates[0] as any)?.generation_metadata ?? {};
  const shortfallFromMeta =
    typeof meta.candidates_expected === 'number' &&
    typeof meta.candidates_produced === 'number' &&
    meta.candidates_produced < meta.candidates_expected
      ? `Only ${meta.candidates_produced} of ${meta.candidates_expected} candidates were generated.`
      : null;
  const shortfallFromQueue =
    typeof queue?.last_error === 'string' && queue.last_error.startsWith('candidate_shortfall')
      ? queue.last_error.replace(/^candidate_shortfall:\s*/, '')
      : null;
  const shortfall = shortfallFromMeta ?? shortfallFromQueue;

  const stale = !!approved && (approved.prompt_template_version == null || approved.prompt_template_version !== CURRENT_STYLE_VERSION), shut = () => setRejectVisible(false);
  return (
    <AdminPage title="Stamp entry" onBack={back}>
      <AdminScroll refreshControl={refresh} testID="catalog-detail-scroll">
        {failure}
        {/* Metadata */}
        <AdminPanel>
          <View style={look.head}>
            <Text accessibilityRole="header" style={look.name}>{entry.display_name}</Text>
            <StatusWord state={entry.status} />
          </View>
          <Text style={adminLook.label}>Catalog metadata</Text>
          <AdminFacts columns selectable facts={[
            ['Stamp type', inWords(String(entry.stamp_type))],
            ['Country', `${entry.country} (${entry.country_code})`],
            ['City', entry.city ?? 'No city'],
            ['Canonical key', entry.canonical_location_key],
            ['Earned', entry.earn_count],
            ['Queue status', queue?.status ? inWords(String(queue.status)) : 'No job'],
          ]} />
          <AdminActions>
            <AdminButton tone="primary" icon={RefreshCw} label="Regenerate" onPress={handleRegenerate} disabled={acting} />
            <AdminButton tone="danger" icon={X} label="Reject entry" onPress={handleReject} disabled={acting} />
          </AdminActions>
        </AdminPanel>

        {/* Orphaned storage files */}
        {queue?.cleanup_error ? (
          <AdminNotice tone="warn" alert testID="cleanup-error-card" title={queue.cleanup_error_paths && queue.cleanup_error_paths.length > 0
            ? `${queue.cleanup_error_paths.length} orphaned ${queue.cleanup_error_paths.length !== 1 ? 'files need' : 'file needs'} manual removal`
            : 'Orphaned storage files need manual removal'}
          >
            {queue.cleanup_error_paths && queue.cleanup_error_paths.length > 0 ? (
              <Text style={adminLook.code} selectable testID="cleanup-error-paths">
                {queue.cleanup_error_paths.join('\n')}
              </Text>
            ) : null}
            <Text style={adminLook.meta} numberOfLines={2}>{queue.cleanup_error}</Text>
          </AdminNotice>
        ) : null}

        {/* Active artwork */}
        {approved && approved.public_url ? (
          <AdminSection title="Active artwork">
            {stale ? <AdminNotice tone="warn" icon={Palette} testID="approved-stale-banner">This is in an older style. Regenerating it is recommended.</AdminNotice> : null}
            <AdminPanel>
              <Image source={{ uri: approved.public_url }} style={look.large} resizeMode="contain" />
              <Text style={adminLook.meta}>Provider: {approved.provider ?? 'admin_upload'}</Text>
            </AdminPanel>
          </AdminSection>
        ) : null}

        {/* Candidates */}
        {candidates.length > 0 ? (
          <AdminSection title="Candidate artworks" count={candidates.length} note={'"Set as active" approves an artwork and publishes it to all users.'}>
            {shortfall ? (
              <AdminNotice tone="warn" alert testID="shortfall-banner">{`Degraded generation: ${shortfall} Consider regenerating for a full set.`}</AdminNotice>
            ) : null}
            <View style={look.candidates}>
              {candidates.map((v) => (
                <CandidateCard key={v.id} version={v} onActivate={() => handleActivate(v.id)} disabled={acting} />
              ))}
            </View>
          </AdminSection>
        ) : !approved ? (
          <AdminSection title="Artwork">
            <AdminNotice icon={queue?.status === 'queued' || queue?.status === 'generating' ? RefreshCw : undefined}>
              {queue?.status === 'queued' || queue?.status === 'generating'
                ? 'AI artwork generation is in progress…'
                : 'No candidates yet. Press Regenerate to queue AI artwork generation.'}
            </AdminNotice>
          </AdminSection>
        ) : null}

        {/* Earn history */}
        {earnSample.length > 0 ? (
          <AdminSection title="Recent earners" style={look.tight}>
            {earnSample.map((r) => (
              <AdminRow key={r.id} title={r.user_id != null ? r.user_id.slice(0, 8) + '…' : 'No account'} sub={`${inWords(String(r.source_type))} · ${dayOnly(r.earned_at)}`} />
            ))}
          </AdminSection>
        ) : null}

        {/* Audit log */}
        {audit.length > 0 ? (
          <AdminSection title="Audit log" style={look.tight}>
            {audit.map((a: CatalogAuditEntry) => (
              <AdminRow key={a.id} title={inWords(a.action)}
                sub={<>
                  {a.notes ? <Text style={adminLook.body} numberOfLines={2}>{a.notes}</Text> : null}
                  <Text style={adminLook.meta}>{dayTime(a.created_at)}</Text>
                </>} />
            ))}
          </AdminSection>
        ) : null}
      </AdminScroll>

      {/* The reason of a rejection (Alert.prompt is iOS-only, so use a sheet) */}
      <AdminSheet visible={rejectVisible} title="Reject this entry" subtitle={entry.display_name} closeLabel="Close the form" onClose={shut} testID="reject-modal"
        foot={<AdminConfirmBar actions={<>
          <AdminButton dismiss tone="clear" label="Cancel" onPress={shut} testID="reject-cancel-btn" style={look.wide} />
          <AdminButton tone="paper" icon={X} label="Reject" onPress={submitReject} disabled={!rejectReason.trim()} testID="reject-confirm-btn" style={look.wide} />
        </>}>The catalog entry is marked as rejected.</AdminConfirmBar>}
      >
        <AdminField draft label="Reason for rejection" placeholder="Reason" value={rejectReason} onChangeText={setRejectReason} multiline autoFocus testID="reject-reason-input" />
      </AdminSheet>
    </AdminPage>
  );
}

function CandidateCard({ version, onActivate, disabled }: {
  version: ArtworkVersion;
  onActivate: () => void;
  disabled: boolean;
}) {
  const isStale =
    version.prompt_template_version == null ||
    version.prompt_template_version !== CURRENT_STYLE_VERSION;

  return (
    <AdminPanel style={look.candidate}>
      {version.public_url ? (
        <Image source={{ uri: version.public_url }} style={look.picture} resizeMode="contain" />
      ) : (
        <View style={[look.picture, look.none]}>
          <Text style={adminLook.meta}>No image</Text>
        </View>
      )}
      {isStale ? <StatusWord tone="wait" icon={Palette} label="Older style" testID="stale-version-badge" /> : null}
      <Text style={adminLook.meta}>{version.provider ?? 'ai'}</Text>
      <AdminButton tone="primary" icon={Check} label="Set as active" onPress={onActivate} disabled={disabled} />
    </AdminPanel>
  );
}

const look = StyleSheet.create({
  head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: space.md, rowGap: 2 },
  name: { fontSize: 24, lineHeight: 28, fontWeight: '800', letterSpacing: -0.8, color: brand.ink, flexShrink: 1 },
  large: { width: '100%', height: 260 },
  candidates: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md },
  candidate: { flexGrow: 1, flexShrink: 1, flexBasis: 200, maxWidth: 340 },
  picture: { width: '100%', aspectRatio: aspect.square, borderRadius: 16, backgroundColor: brand.paper },
  none: { alignItems: 'center', justifyContent: 'center' },
  tight: { gap: 4 },
  wide: { flexGrow: 1 },
});
