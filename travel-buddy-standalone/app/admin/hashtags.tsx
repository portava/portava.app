/**
 * Admin — Hashtag moderation screen.
 * Lists all hashtags; supports search, block/unblock, hide/unhide from trending,
 * rename, and merge.
 * Requires admin role (checked server-side by each endpoint).
 */
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, StyleSheet } from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { EyeOff, GitMerge, PencilLine, ShieldBan, ShieldCheck, TrendingDown, TrendingUp } from 'lucide-react-native';
import { AdminActions, AdminButton, AdminConfirmBar, AdminEmpty, AdminError, AdminField, AdminLoading, AdminPage, AdminRow, AdminSearch, AdminSheet, StatusWord, adminLook } from '../../src/components/admin/AdminKit';
import { brand } from '../../src/theme/brand';
import { adminGet, adminPost, adminPatch } from '../../src/services/adminApi';
import { useSession } from '../../src/context/SessionContext';
import { useRequireAdmin } from '../../src/hooks/useRequireAdmin'; import { staffErrorCopy } from '../../src/lib/errorCopy';

// ── Types ──────────────────────────────────────────────────────────────────────

interface AdminHashtag {
  id: string;
  slug: string;
  usageCount: number;
  isBlocked: boolean;
  hideTrending: boolean;
  reportCount?: number;
}

// ── Component ──────────────────────────────────────────────────────────────────

export default function AdminHashtagsScreen() {
  const { isAuthed, loading: sessionLoading } = useSession();
  useRequireAdmin();

  useEffect(() => {
    if (!sessionLoading && !isAuthed) { router.replace('/(auth)/sign-in' as any); }
  }, [isAuthed, sessionLoading]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hashtags, setHashtags] = useState<AdminHashtag[]>([]);
  const [search, setSearch] = useState('');
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());

  // Rename modal state
  const [renameTarget, setRenameTarget] = useState<AdminHashtag | null>(null);
  const [renameName, setRenameName] = useState('');
  const [renameBusy, setRenameBusy] = useState(false);

  // Merge modal state
  const [mergeSource, setMergeSource] = useState<AdminHashtag | null>(null);
  const [mergeTarget, setMergeTarget] = useState('');
  const [mergeBusy, setMergeBusy] = useState(false);

  const fetchHashtags = useCallback(async (q?: string) => {
    setLoading(true);
    setError(null);
    const qs = q ? `?q=${encodeURIComponent(q)}` : '';
    const res = await adminGet<{ hashtags: any[] }>(`/api/admin/hashtags${qs}`);
    setLoading(false);
    if (!res.ok) {
      setError(staffErrorCopy(res.error, 'Failed to load hashtags'));
      return;
    }
    setHashtags((res.data.hashtags ?? []).map((h: any) => ({
      id: h.id,
      slug: h.slug,
      usageCount: h.usageCount ?? h.usage_count ?? 0,
      isBlocked: h.isBlocked ?? h.is_blocked ?? false,
      hideTrending: h.hideTrending ?? h.hide_trending ?? false,
      reportCount: h.reportCount ?? h.report_count,
    })));
  }, []);

  useEffect(() => {
    if (!isAuthed || sessionLoading) return;
    fetchHashtags();
  }, [fetchHashtags, isAuthed, sessionLoading]);

  function setBusy(id: string, busy: boolean) {
    setBusyIds((prev) => {
      const next = new Set(prev);
      busy ? next.add(id) : next.delete(id);
      return next;
    });
  }

  async function toggleBlock(ht: AdminHashtag) {
    setBusy(ht.id, true);
    const action = ht.isBlocked ? 'unblock' : 'block';
    const res = await adminPost(`/api/admin/hashtags/${encodeURIComponent(ht.slug)}/${action}`);
    setBusy(ht.id, false);
    if (!res.ok) {
      Alert.alert(res.uncertain ? 'No reply yet' : 'Action failed', staffErrorCopy(res.error, 'Please try again.'));
      if (res.uncertain) void fetchHashtags(search.trim() || undefined);
      return;
    }
    setHashtags((prev) =>
      prev.map((h) => h.id === ht.id ? { ...h, isBlocked: !h.isBlocked } : h),
    );
  }

  async function toggleTrending(ht: AdminHashtag) {
    setBusy(ht.id, true);
    const res = await adminPost(
      `/api/admin/hashtags/${encodeURIComponent(ht.slug)}/hide-trending`,
      { hide: !ht.hideTrending },
    );
    setBusy(ht.id, false);
    if (!res.ok) {
      Alert.alert(res.uncertain ? 'No reply yet' : 'Action failed', staffErrorCopy(res.error, 'Please try again.'));
      if (res.uncertain) void fetchHashtags(search.trim() || undefined);
      return;
    }
    setHashtags((prev) =>
      prev.map((h) => h.id === ht.id ? { ...h, hideTrending: !h.hideTrending } : h),
    );
  }

  async function submitRename() {
    if (!renameTarget || !renameName.trim()) return;
    setRenameBusy(true);
    const res = await adminPatch(`/api/admin/hashtags/${encodeURIComponent(renameTarget.slug)}`, {
      name: renameName.trim(),
    });
    setRenameBusy(false);
    if (!res.ok) {
      Alert.alert(res.uncertain ? 'No reply yet' : 'Rename failed', staffErrorCopy(res.error, 'Please try again.'));
      if (res.uncertain) void fetchHashtags(search.trim() || undefined);
      return;
    }
    setHashtags((prev) =>
      prev.map((h) => h.id === renameTarget.id ? { ...h } : h),
    );
    setRenameTarget(null);
    setRenameName('');
    await fetchHashtags(search.trim() || undefined);
  }

  async function submitMerge() {
    if (!mergeSource || !mergeTarget.trim()) return;
    const targetSlug = mergeTarget.trim().replace(/^#/, '').toLowerCase();
    if (targetSlug === mergeSource.slug) {
      Alert.alert('Invalid', 'Source and target must be different.');
      return;
    }
    setMergeBusy(true);
    const res = await adminPost('/api/admin/hashtags/merge', {
      sourceSlug: mergeSource.slug,
      targetSlug,
    });
    setMergeBusy(false);
    if (!res.ok) {
      Alert.alert(res.uncertain ? 'No reply yet' : 'Merge failed', staffErrorCopy(res.error, 'Please try again.'));
      if (res.uncertain) void fetchHashtags(search.trim() || undefined);
      return;
    }
    setMergeSource(null);
    setMergeTarget('');
    await fetchHashtags(search.trim() || undefined);
  }

  const filtered = search.trim()
    ? hashtags.filter((h) => h.slug.toLowerCase().includes(search.trim().toLowerCase()))
    : hashtags;

  function renderItem({ item: ht }: { item: AdminHashtag }) {
    const busy = busyIds.has(ht.id);
    return (
      <AdminRow
        title={`#${ht.slug}`}
        status={ht.isBlocked ? <StatusWord state="blocked" /> : ht.hideTrending ? <StatusWord tone="wait" icon={EyeOff} label="Hidden from trending" /> : undefined}
        sub={`${ht.usageCount.toLocaleString()} posts${typeof ht.reportCount === 'number' && ht.reportCount > 0 ? ` · ${ht.reportCount} report${ht.reportCount !== 1 ? 's' : ''}` : ''}${ht.isBlocked && ht.hideTrending ? ' · hidden from trending' : ''}`}
      >
        {busy ? (
          <ActivityIndicator accessible accessibilityLabel={`Saving #${ht.slug}`} size="small" color={brand.ink} style={look.busy} />
        ) : (
          <AdminActions style={look.flat}>
            <AdminButton icon={PencilLine} label="Rename" accessibilityLabel={`Rename. #${ht.slug}`} onPress={() => { setRenameTarget(ht); setRenameName(''); }} />
            <AdminButton icon={GitMerge} label="Merge" accessibilityLabel={`Merge. #${ht.slug}`} onPress={() => { setMergeSource(ht); setMergeTarget(''); }} />
            <AdminButton icon={ht.hideTrending ? TrendingUp : TrendingDown} label={ht.hideTrending ? 'Show in trending' : 'Hide from trending'} accessibilityLabel={`${ht.hideTrending ? 'Show in trending' : 'Hide from trending'}. #${ht.slug}`} onPress={() => toggleTrending(ht)} />
            <AdminButton tone={ht.isBlocked ? 'neutral' : 'danger'} icon={ht.isBlocked ? ShieldCheck : ShieldBan} label={ht.isBlocked ? 'Unblock' : 'Block'} accessibilityLabel={`${ht.isBlocked ? 'Unblock' : 'Block'}. #${ht.slug}`} onPress={() => toggleBlock(ht)} />
          </AdminActions>
        )}
      </AdminRow>
    );
  }

  const shutRename = () => setRenameTarget(null), shutMerge = () => setMergeSource(null);
  return (
    <AdminPage title="Hashtag moderation" onBack={() => returnToPreviousScreen('/profile/edit/connected')}
      top={<AdminSearch label="Search hashtags" placeholder="Search hashtags…" value={search} onChangeText={setSearch} />}
    >
      {loading ? <AdminLoading label="Loading the hashtags" />
        : error ? <AdminError message={error} onRetry={() => fetchHashtags()} retryLabel="Retry" testID="hashtags-error" /> : (
        <FlatList keyboardShouldPersistTaps="handled"
          data={filtered}
          keyExtractor={(h) => h.id}
          renderItem={renderItem}
          contentContainerStyle={adminLook.table}
          ListEmptyComponent={<AdminEmpty inList message={search ? 'No hashtags match.' : 'No hashtags yet.'} />}
        />
      )}

      {/* ── Rename ── */}
      <AdminSheet visible={!!renameTarget} title={`Rename #${renameTarget?.slug ?? ''}`} closeLabel="Close the form" onClose={shutRename}
        foot={<AdminActions>
          <AdminButton dismiss large label="Cancel" onPress={shutRename} style={look.wide} />
          <AdminButton large tone="main" icon={PencilLine} label="Rename" busy={renameBusy} onPress={submitRename} disabled={!renameName.trim() || renameBusy} style={look.wide} />
        </AdminActions>}
      >
        <AdminField draft label="New display name" placeholder="New display name…" value={renameName} onChangeText={setRenameName} autoFocus autoCorrect={false} />
      </AdminSheet>

      {/* ── Merge ── */}
      <AdminSheet visible={!!mergeSource} title={`Merge #${mergeSource?.slug ?? ''}`} closeLabel="Close the form" onClose={shutMerge}
        foot={<AdminConfirmBar actions={<>
          <AdminButton dismiss tone="clear" label="Cancel" onPress={shutMerge} style={look.wide} />
          <AdminButton tone="paper" icon={GitMerge} label="Merge" busy={mergeBusy} onPress={submitMerge} disabled={!mergeTarget.trim() || mergeBusy} style={look.wide} />
        </>}>All posts tagged #{mergeSource?.slug} will be re-tagged with the target. This cannot be undone.</AdminConfirmBar>}
      >
        <AdminField draft label="Target hashtag slug" placeholder="Target hashtag slug (e.g. travel)" value={mergeTarget} onChangeText={setMergeTarget} autoFocus autoCorrect={false} autoCapitalize="none" />
      </AdminSheet>
    </AdminPage>
  );
}

const look = StyleSheet.create({
  flat: { marginTop: 0 },
  wide: { flexGrow: 1 },
  /** As high as the buttons whose place it takes. */
  busy: { height: 44, alignSelf: 'flex-start' },
});
