/**
 * Story archive — the owner's own expired stories, and the ones they deleted
 * recently enough to get back.
 *
 * Reached from Passport → owner menu → Content → Story Archive.
 *
 * Owner ruling 2026-09-22, decision 5: build the owner archive, with viewing,
 * deletion, the recovery flow and clear retention dates. This is that screen,
 * and there is only one of it.
 *
 * ── TWO TABS, BECAUSE THEY ARE TWO DIFFERENT STATES ──────────────────────────
 * "Archive" holds stories whose 24 hours ran out. They are the owner's to keep,
 * re-post or delete.
 *
 * "Recently deleted" holds stories the owner deleted and can still restore. It
 * is a separate tab rather than a section of the first, because decision 2 says
 * a deleted story leaves normal access IMMEDIATELY — mixing them would make
 * "deleted" a label on an archive row rather than a state the story is in.
 *
 * ── EVERY DATE COMES FROM THE SERVER ─────────────────────────────────────────
 * No retention arithmetic happens on this screen. The server sends each row's
 * dates alongside it, computed by the same function the hourly purge asks, so a
 * row cannot say "kept until March" while the job deletes it in January. This
 * screen only turns those dates into words.
 *
 * ── A FAILED READ IS NOT AN EMPTY ARCHIVE ────────────────────────────────────
 * The one thing this screen must never do is answer an outage with "nothing
 * here", which reads as "your stories are gone". Both endpoints return an error
 * rather than an empty list for exactly that reason, and both tabs render an
 * explicit unavailable state with a retry.
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator, Alert, FlatList, Pressable, StyleSheet, Text, View,
} from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Archive as ArchiveIcon, RotateCcw, Trash2 } from 'lucide-react-native'; import { ArrowLeft, Undo2 } from '../src/components/icons/directional';
import { color, radius, space, type as t } from '../src/theme/tokens.ts';
import { DisplayMediaImage } from '../src/components/ui/DisplayMediaImage.tsx'; import { MemoryCover } from '../src/components/ui/MemoryCover.tsx';
import { useNavBarScrollHandler, NavBarFiller } from '../src/hooks/useNavBarCollapse.ts';
import { deleteStory } from '../src/services/stories.ts'; import { forThisAccount } from '../src/services/forThisAccount.ts'; import { errorCopy, UNCONFIRMED_CHANGE } from '../src/lib/errorCopy.ts';
import {
  getStoryArchive,
  getRecoverableStories,
  recoverStory,
  repostStory, deleteStoryLine,
  archiveRowRetentionLabel,
  recoveryRowLabel,
  type ArchivedStory,
} from '../src/services/storyArchive.ts';
import {
  fetchStoryRetentionPolicy,
  archiveRetentionLine,
  retentionUnavailableLine,
  recoveryImminentPurgeLine,
  type StoryRetentionResult,
} from '../src/services/storyRetentionPolicy.ts'; import { formatAgo, tr } from '../src/i18n/index.ts';

const PAGE_LIMIT = 50;
const THUMB = 56;

type Tab = 'archive' | 'deleted';

/** "Expired 3 days ago" — how long ago the audience stopped seeing it. */
function expiredLabel(expiresAt: string | null): string {
  if (!expiresAt) return tr('stories.expiredUndated');
  const ms = Date.now() - Date.parse(expiresAt);
  if (!Number.isFinite(ms)) return tr('stories.expiredUndated');
  const days = Math.floor(ms / 86_400_000);
  if (days >= 1) return tr('stories.expired', { ago: formatAgo(days, 'day', 'long') });
  const hrs = Math.floor(ms / 3_600_000);
  if (hrs >= 1) return tr('stories.expired', { ago: formatAgo(hrs, 'hour') });
  return tr('stories.expiredJustNow');
}

export default function StoryArchiveScreen() {
  const insets = useSafeAreaInsets();
  const navBarScrollHandler = useNavBarScrollHandler();

  const [tab, setTab] = useState<Tab>('archive');
  const [rows, setRows] = useState<ArchivedStory[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // The policy line at the top of the archive. Same rule as the composer: when
  // it cannot be read the screen says so rather than going quiet, because a
  // silent absence reads as "there is no retention" rather than "we could not
  // check".
  const [policy, setPolicy] = useState<StoryRetentionResult | null>(null);
  const [policyLoading, setPolicyLoading] = useState(false);
  const loadPolicy = useCallback(() => {
    setPolicyLoading(true);
    void fetchStoryRetentionPolicy().then((r) => { setPolicy(r); setPolicyLoading(false); });
  }, []);

  const load = useCallback(async (which: Tab) => {
    setLoading(true);
    setError(null);
    const res = which === 'archive'
      ? await getStoryArchive(PAGE_LIMIT)
      : await getRecoverableStories(PAGE_LIMIT);
    setLoading(false);
    if (res.ok) { setRows(res.stories); return; }
    // The rows are cleared as well as the error set: leaving the previous tab's
    // rows on screen under an error banner shows content that may no longer be
    // there and invites acting on it.
    setRows([]);
    setError(errorCopy(res.message, tr('stories.yourStoriesCouldNotLoadedPlease')));
  }, []);

  useEffect(() => { load(tab); }, [load, tab]);
  useEffect(() => { loadPolicy(); }, [loadPolicy]);

  function handleRepost(story: ArchivedStory) {
    Alert.alert(
      tr('stories.postThisStoryAgain'),
      tr('stories.itGoesBackUp24HoursEveryone'),
      [
        { text: tr('common.cancel'), style: 'cancel' },
        {
          text: tr('stories.postAgain'),
          onPress: forThisAccount(async () => {
            setBusy(story.id);
            const res = await repostStory(story.id);
            setBusy(null);
            if (!res.ok) { Alert.alert(tr('stories.couldNotPostAgain'), errorCopy(res.message, tr('common.pleaseTryAgain'), UNCONFIRMED_CHANGE)); return; }
            // It is live again, so it is no longer archive content.
            setRows((list) => list.filter((r) => r.id !== story.id));
          }),
        },
      ],
    );
  }

  function handleDelete(story: ArchivedStory) {
    Alert.alert(
      tr('stories.deleteThisStory'),
      deleteStoryLine(story),
      [
        { text: tr('common.cancel'), style: 'cancel' },
        {
          text: tr('common.delete'),
          style: 'destructive',
          onPress: async () => {
            setBusy(story.id);
            const res = await deleteStory(story.id);
            setBusy(null);
            if (!res.ok) {
              // deleteStory reports the state it actually achieved. Removing the
              // row from the list on a failure would tell the owner a deletion
              // happened that did not.
              Alert.alert(tr('stories.couldNotDeleteIt'), errorCopy(res.message, tr('common.pleaseTryAgain')));
              return;
            }
            setRows((list) => list.filter((r) => r.id !== story.id));
          },
        },
      ],
    );
  }

  async function handleRecover(story: ArchivedStory) {
    setBusy(story.id);
    const res = await recoverStory(story.id);
    setBusy(null);
    if (!res.ok) {
      if (res.windowClosed) {
        // Nothing to retry. The row goes, because it is no longer recoverable
        // and leaving the button there would offer the same refusal again.
        setRows((list) => list.filter((r) => r.id !== story.id));
        Alert.alert(tr('stories.tooLateToRestore'), errorCopy(res.message, tr('stories.theTimeRestoreStoryOver')));
        return;
      }
      Alert.alert(tr('stories.couldNotRestoreIt'), errorCopy(res.message, tr('common.pleaseTryAgain'), UNCONFIRMED_CHANGE));
      return;
    }
    setRows((list) => list.filter((r) => r.id !== story.id));
    Alert.alert(
      tr('stories.restored'),
      res.purgeImminent
        ? recoveryImminentPurgeLine()
        : tr('stories.itBackArchiveOnlyCanSeeRestoring'),
    );
  }

  const policyLine =
    policy?.status === 'ok' ? archiveRetentionLine(policy.policy) : null;

  return (
    <View style={[s.root, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <View style={s.headerRow}>
        <Pressable style={s.backBtn} onPress={() => router.back()} hitSlop={8} accessibilityLabel={tr('common.goBack')}>
          <ArrowLeft size={22} color={color.ink} />
        </Pressable>
        <Text style={s.headerTitle}>{tr('stories.storyArchive')}</Text>
      </View>

      <View style={s.hero}>
        <ArchiveIcon size={28} color={color.mute} />
        {policyLine ? (
          <Text style={s.heroSub}>{policyLine}</Text>
        ) : policy?.status === 'unavailable' ? (
          <View style={s.policyUnavailable}>
            <Text style={s.policyUnavailableText}>{retentionUnavailableLine(policy.reason)}</Text>
            <Pressable
              onPress={loadPolicy}
              disabled={policyLoading}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={tr('stories.retryLoadingRetentionPolicy')}
            >
              {policyLoading
                ? <ActivityIndicator size="small" color={color.signal} />
                : <Text style={s.policyRetryText}>{tr('common.retry')}</Text>}
            </Pressable>
          </View>
        ) : (
          <Text style={s.heroSub}>{tr('stories.checkingHowLongStoriesKept')}</Text>
        )}
      </View>

      <View style={s.tabRow}>
        {(['archive', 'deleted'] as Tab[]).map((value) => (
          <Pressable
            key={value}
            style={[s.tab, tab === value && s.tabOn]}
            onPress={() => setTab(value)}
            accessibilityRole="button"
            accessibilityState={{ selected: tab === value }}
          >
            <Text style={[s.tabText, tab === value && s.tabTextOn]}>
              {value === 'archive' ? tr('stories.archive') : tr('stories.recentlyDeleted')}
            </Text>
          </Pressable>
        ))}
      </View>

      {loading ? (
        <ActivityIndicator color={color.deep} style={{ flex: 1 }} />
      ) : error ? (
        <View style={s.empty}>
          <Text style={s.emptyText}>{tr('stories.archiveUnavailable')}</Text>
          <Text style={s.emptySub}>{error}</Text>
          <Pressable style={s.retryBtn} onPress={() => load(tab)} accessibilityRole="button">
            <Text style={s.retryText}>{tr('common.tryAgain')}</Text>
          </Pressable>
        </View>
      ) : rows.length === 0 ? (
        <View style={s.empty}>
          <Text style={s.emptyText}>
            {tab === 'archive' ? tr('stories.nothingArchivedYet') : tr('stories.nothingToRestore')}
          </Text>
          <Text style={s.emptySub}>
            {tab === 'archive'
              ? tr('stories.storiesMoveHere24HoursAfterPost')
              : tr('stories.storiesDeleteAppearHereWhileCanStill')}
          </Text>
        </View>
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => {
            const working = busy === item.id;
            const retentionLabel = tab === 'archive'
              ? archiveRowRetentionLabel(item.retention)
              : recoveryRowLabel(item.retention);
            return (
              <View style={s.row}>
                <MemoryCover uri={item.media_url} mediaType={item.media_type} style={s.thumb} small><DisplayMediaImage
                  uri={item.media_url}
                  width={THUMB}
                  height={THUMB}
                  style={s.thumb}
                  fallbackLabel=""
                  alt={item.caption ?? tr('stories.archivedStory')}
                /></MemoryCover>
                <View style={{ flex: 1 }}>
                  <Text style={s.rowTitle} numberOfLines={1}>{item.caption?.trim() || tr('stories.story')}</Text>
                  <Text style={s.rowMeta}>{expiredLabel(item.expires_at)}</Text>
                  {/* Null means the server promised no purge date — a story whose
                      media belongs to a Highlight. The row stays silent rather
                      than inventing one. */}
                  {retentionLabel ? <Text style={s.rowRetention}>{retentionLabel}</Text> : null}
                </View>
                {tab === 'archive' ? (
                  <View style={s.actions}>
                    <Pressable
                      style={[s.iconBtn, working && s.dim]}
                      onPress={() => handleDelete(item)}
                      disabled={working}
                      hitSlop={6}
                      accessibilityRole="button"
                      accessibilityLabel={tr('stories.deleteThisStory2')}
                    >
                      <Trash2 size={16} color={color.signal} />
                    </Pressable>
                    <Pressable
                      style={[s.primaryBtn, working && s.dim]}
                      onPress={() => handleRepost(item)}
                      disabled={working}
                      accessibilityRole="button"
                      accessibilityLabel={tr('stories.postStoryAgain24Hours')}
                    >
                      {working
                        ? <ActivityIndicator size="small" color={color.onInk} />
                        : <><RotateCcw size={13} color={color.onInk} /><Text style={s.primaryText}>{tr('stories.postAgain')}</Text></>}
                    </Pressable>
                  </View>
                ) : (
                  <Pressable
                    style={[s.primaryBtn, working && s.dim]}
                    onPress={() => handleRecover(item)}
                    disabled={working}
                    accessibilityRole="button"
                    accessibilityLabel={tr('stories.restoreStoryArchive')}
                  >
                    {working
                      ? <ActivityIndicator size="small" color={color.onInk} />
                      : <><Undo2 size={13} color={color.onInk} /><Text style={s.primaryText}>{tr('stories.restore')}</Text></>}
                  </Pressable>
                )}
              </View>
            );
          }}
          ItemSeparatorComponent={() => <View style={s.sep} />}
          contentContainerStyle={{ paddingHorizontal: space.md }}
          onScroll={navBarScrollHandler}
          scrollEventThrottle={16}
          ListFooterComponent={<NavBarFiller />}
        />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.paper },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.md, paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: color.haze },
  backBtn: { padding: 4 },
  headerTitle: { ...t.bodyStrong, color: color.ink, fontSize: 17 },
  hero: { alignItems: 'center', gap: space.sm, paddingVertical: space.lg, paddingHorizontal: space.lg },
  heroSub: { ...t.small, color: color.mute, textAlign: 'center', lineHeight: 18, maxWidth: 320 },
  policyUnavailable: { flexDirection: 'row', alignItems: 'center', gap: space.sm, backgroundColor: '#FFF0EE', borderRadius: radius.md, padding: space.md, maxWidth: 340 },
  policyUnavailableText: { flex: 1, ...t.small, color: color.signal, fontSize: 12 },
  policyRetryText: { ...t.small, color: color.signal, fontWeight: '700' },
  tabRow: { flexDirection: 'row', gap: 6, paddingHorizontal: space.md, paddingBottom: space.md },
  tab: { flex: 1, paddingHorizontal: space.xs, alignItems: 'center', paddingVertical: space.sm, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  tabOn: { backgroundColor: color.signal, borderColor: color.signal },
  tabText: { ...t.small, textAlign: 'center', fontWeight: '700', color: color.ink, fontSize: 12 },
  tabTextOn: { color: color.onInk },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.sm, paddingHorizontal: space.xl },
  emptyText: { ...t.bodyStrong, color: color.ink },
  emptySub: { ...t.small, color: color.mute, textAlign: 'center' },
  retryBtn: { marginTop: space.sm, paddingHorizontal: space.lg, paddingVertical: space.sm, borderRadius: radius.pill, backgroundColor: color.ink },
  retryText: { ...t.small, fontWeight: '700', color: color.onInk },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.md },
  thumb: { width: THUMB, height: THUMB, borderRadius: radius.sm, backgroundColor: color.haze },
  rowTitle: { ...t.bodyStrong, color: color.ink },
  rowMeta: { ...t.small, color: color.mute },
  rowRetention: { ...t.small, color: color.faint, fontSize: 11, marginTop: 1 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  iconBtn: { padding: 8, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze },
  primaryBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: color.ink, paddingHorizontal: space.md, paddingVertical: 8, borderRadius: radius.pill, minWidth: 92, justifyContent: 'center' },
  primaryText: { ...t.small, fontWeight: '700', color: color.onInk, fontSize: 12 },
  dim: { opacity: 0.4 },
  sep: { height: 1, backgroundColor: color.haze },
});
