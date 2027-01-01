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
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator, Alert, FlatList, Pressable, StyleSheet, Text, View,
  useWindowDimensions,
} from 'react-native';
import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Archive as ArchiveIcon, Clock, RotateCcw, Trash2, Undo2 } from 'lucide-react-native';
import { avatar, layout } from '../src/theme/tokens.ts';
import { brand, corner, voice } from '../src/theme/brand.ts';
import { ArchiveButton, ArchiveEmpty, ArchiveHead, ArchiveTile, archiveWords } from '../src/components/ArchiveWall.tsx';
import { GLASS } from '../src/components/photoPage.tsx';
import { choice, DANGER, DANGER_GROUND, sheet } from '../src/components/ui/formKit.tsx';
import { EmptyState } from '../src/components/ui/EmptyState.tsx';
import { ShimmerBox } from '../src/components/ui/ShimmerBox.tsx';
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
} from '../src/services/storyRetentionPolicy.ts';
import { webState } from '../src/lib/spokenOnWeb.ts';

const PAGE_LIMIT = 50;

type Tab = 'archive' | 'deleted';

/** "Expired 3 days ago" — how long ago the audience stopped seeing it. */
function expiredLabel(expiresAt: string | null): string {
  if (!expiresAt) return 'Expired';
  const ms = Date.now() - Date.parse(expiresAt);
  if (!Number.isFinite(ms)) return 'Expired';
  const days = Math.floor(ms / 86_400_000);
  if (days >= 1) return `Expired ${days} ${days === 1 ? 'day' : 'days'} ago`;
  const hrs = Math.floor(ms / 3_600_000);
  if (hrs >= 1) return `Expired ${hrs}h ago`;
  return 'Expired just now';
}

/** The month a story was made in, which is the heading it stands under. */
function monthOf(iso: string | null): string {
  const made = iso ? new Date(iso) : null;
  return made && Number.isFinite(made.getTime()) ? made.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) : 'Earlier';
}

/** The wall, row by row: a month, then its stories two by two, in the order the server gave them. */
type WallRow = { key: string; month: string } | { key: string; pair: ArchivedStory[] };
function wallOf(stories: ArchivedStory[]): WallRow[] {
  const wall: WallRow[] = [];
  let month: string | null = null;
  for (const story of stories) {
    const of = monthOf(story.created_at), last = wall.at(-1);
    if (of !== month) { month = of; wall.push({ key: `month-${of}-${story.id}`, month: of }, { key: story.id, pair: [story] }); }
    else if (last && 'pair' in last && last.pair.length < 2) last.pair.push(story);
    else wall.push({ key: story.id, pair: [story] });
  }
  return wall;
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
    setError(errorCopy(res.message, 'Your stories could not be loaded. Please try again.'));
  }, []);

  useEffect(() => { load(tab); }, [load, tab]);
  useEffect(() => { loadPolicy(); }, [loadPolicy]);

  function handleRepost(story: ArchivedStory) {
    Alert.alert(
      'Post this story again?',
      'It goes back up for 24 hours, and everyone who could see it the first time can see it again.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Post again',
          onPress: forThisAccount(async () => {
            setBusy(story.id);
            const res = await repostStory(story.id);
            setBusy(null);
            if (!res.ok) { Alert.alert('Could not post it again', errorCopy(res.message, 'Please try again.', UNCONFIRMED_CHANGE)); return; }
            // It is live again, so it is no longer archive content.
            setRows((list) => list.filter((r) => r.id !== story.id));
          }),
        },
      ],
    );
  }

  function handleDelete(story: ArchivedStory) {
    Alert.alert(
      'Delete this story?',
      deleteStoryLine(story),
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            setBusy(story.id);
            const res = await deleteStory(story.id);
            setBusy(null);
            if (!res.ok) {
              // deleteStory reports the state it actually achieved. Removing the
              // row from the list on a failure would tell the owner a deletion
              // happened that did not.
              Alert.alert('Could not delete it', errorCopy(res.message, 'Please try again.'));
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
        Alert.alert('Too late to restore', errorCopy(res.message, 'The time to restore this story is over.'));
        return;
      }
      Alert.alert('Could not restore it', errorCopy(res.message, 'Please try again.', UNCONFIRMED_CHANGE));
      return;
    }
    setRows((list) => list.filter((r) => r.id !== story.id));
    Alert.alert(
      'Restored',
      res.purgeImminent
        ? recoveryImminentPurgeLine()
        : 'It is back in your archive. Only you can see it. Restoring a story does not post it again.',
    );
  }

  const policyLine =
    policy?.status === 'ok' ? archiveRetentionLine(policy.policy) : null;

  const wall = useMemo(() => wallOf(rows), [rows]);
  // With large text the words of a story need the whole width, so the tiles stand under one another.
  const oneByOne = useWindowDimensions().fontScale > 1.3;

  function tile(item: ArchivedStory) {
    const working = busy === item.id;
    const retentionLabel = tab === 'archive'
      ? archiveRowRetentionLabel(item.retention)
      : recoveryRowLabel(item.retention);
    return (
      <View key={item.id} style={oneByOne ? s.storyWide : s.story}>
        <ArchiveTile
          style={oneByOne ? s.tileWide : s.tile}
          cover={<MemoryCover uri={item.media_url} mediaType={item.media_type} style={s.cover}><DisplayMediaImage
            uri={item.media_url}
            width="100%"
            height="100%"
            thumbnailWidth={600}
            resizeMode="cover"
            style={s.cover}
            fallbackLabel=""
            alt={item.caption ?? 'Archived story'}
          /></MemoryCover>}
          words={<>
            <Text style={archiveWords.title} numberOfLines={2}>{item.caption?.trim() || 'Story'}</Text>
            <Text style={archiveWords.note}>{expiredLabel(item.expires_at)}</Text>
            {/* Null means the server promised no purge date — a story whose
                media belongs to a Highlight. The row stays silent rather
                than inventing one. */}
            {retentionLabel ? <Text style={archiveWords.note}>{retentionLabel}</Text> : null}
          </>}
        >
          {tab === 'archive' ? (
            <Pressable
              style={({ pressed }) => [s.delete, working && s.dim, pressed && choice.pressed]}
              onPress={() => handleDelete(item)}
              disabled={working}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Delete this story"
            >
              <Trash2 size={20} strokeWidth={2.2} color={brand.paper} />
            </Pressable>
          ) : null}
        </ArchiveTile>
        {tab === 'archive' ? (
          <ArchiveButton name="Post this story again for 24 hours" icon={RotateCcw} busy={working} disabled={working} onPress={() => handleRepost(item)}><Text style={archiveWords.button}>Post again</Text></ArchiveButton>
        ) : (
          <ArchiveButton name="Restore this story to your archive" icon={Undo2} busy={working} disabled={working} onPress={() => handleRecover(item)}><Text style={archiveWords.button}>Restore</Text></ArchiveButton>
        )}
      </View>
    );
  }

  return (
    <View style={[s.root, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <FlatList
        data={loading || error ? [] : wall}
        keyExtractor={(item) => item.key}
        renderItem={({ item }) => 'month' in item
          ? <Text accessibilityRole="header" style={s.month}>{item.month}</Text>
          : <View style={[s.pair, oneByOne && s.stack]}>{item.pair.map(tile)}{item.pair.length === 1 && !oneByOne ? <View style={s.story} /> : null}</View>}
        contentContainerStyle={s.page}
        onScroll={navBarScrollHandler}
        scrollEventThrottle={16}
        ListHeaderComponent={
          <View style={s.top}>
            <ArchiveHead lead="Story" accent="Archive" onBack={() => returnToPreviousScreen('/(tabs)/passport')} />
            {policy?.status === 'unavailable' && !policyLine ? (
              <View style={s.policyUnavailable}>
                <Text style={s.policyUnavailableText}>{retentionUnavailableLine(policy.reason)}</Text>
                <Pressable
                  style={({ pressed }) => [s.policyRetry, pressed && choice.pressed]}
                  onPress={loadPolicy}
                  disabled={policyLoading}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel="Retry loading retention policy" accessibilityState={{ busy: policyLoading }}
                >
                  {policyLoading
                    ? <ActivityIndicator size="small" color={brand.ink} />
                    : <Text style={s.policyRetryText}>Retry</Text>}
                </Pressable>
              </View>
            ) : (
              <View style={s.policy}>
                <Clock size={20} strokeWidth={2.2} color={brand.ink} />
                <Text style={s.policyText}>{policyLine ?? 'Checking how long your stories are kept…'}</Text>
              </View>
            )}
            <View style={choice.row}>
              {(['archive', 'deleted'] as Tab[]).map((value) => (
                <Pressable
                  key={value}
                  style={({ pressed }) => [choice.chip, tab === value && choice.on, pressed && choice.pressed]}
                  onPress={() => setTab(value)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: tab === value }} {...webState({ selected: tab === value })}
                >
                  <Text style={[choice.text, tab === value && choice.textOn]}>
                    {value === 'archive' ? 'Archive' : 'Recently deleted'}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>
        }
        ListEmptyComponent={loading ? (
          <View style={s.waiting} accessible accessibilityLabel="Loading your stories" accessibilityState={{ busy: true }}>
            <ShimmerBox height={30} width="48%" borderRadius={10} />
            <View style={s.pair}><View style={s.story}><ShimmerBox height={250} borderRadius={corner.tile} /></View><View style={s.story}><ShimmerBox height={250} borderRadius={corner.tile} /></View></View>
          </View>
        ) : error ? (
          <View style={s.problem}>
            <Text style={s.problemTitle}>Archive unavailable</Text>
            <Text style={s.problemText}>{error}</Text>
            <Pressable style={({ pressed }) => [sheet.main, s.retryBtn, pressed && choice.pressed]} onPress={() => load(tab)} accessibilityRole="button">
              <Text style={sheet.mainText}>Try again</Text>
            </Pressable>
          </View>
        ) : (
          <ArchiveEmpty><EmptyState
            icon={tab === 'archive' ? ArchiveIcon : Undo2}
            title={tab === 'archive' ? 'Nothing archived yet' : 'Nothing to restore'}
            description={tab === 'archive'
              ? 'Stories move here 24 hours after you post them. Only you can see them.'
              : 'Stories you delete appear here while you can still get them back.'}
          /></ArchiveEmpty>
        )}
        ListFooterComponent={<NavBarFiller />}
      />
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  page: { width: '100%', maxWidth: layout.maxWidth, alignSelf: 'center', paddingHorizontal: 20, paddingBottom: 24 },
  top: { gap: 18, paddingBottom: 4 },
  policy: { flexDirection: 'row', gap: 11 },
  policyText: { flex: 1, fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },
  policyUnavailable: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 20, padding: 16, backgroundColor: DANGER_GROUND },
  policyUnavailableText: { flex: 1, fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.15, color: DANGER },
  policyRetry: { minWidth: 72, minHeight: 44, borderRadius: 22, backgroundColor: brand.paper, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 8 },
  policyRetryText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },
  month: { ...voice.section, color: brand.ink, paddingTop: 30, paddingBottom: 14 },
  pair: { flexDirection: 'row', gap: 10, marginBottom: 18 },
  stack: { flexDirection: 'column', gap: 18 },
  story: { flexGrow: 1, flexShrink: 1, flexBasis: 0, gap: 8 },
  // As tall as a story, up to the point where two of them would fill the page of a computer.
  tile: { aspectRatio: 0.66, maxHeight: 440, minHeight: 230 },
  storyWide: { gap: 8 },
  tileWide: { minHeight: 340 },
  cover: { width: '100%', height: '100%' },
  delete: { position: 'absolute', top: 10, right: 10, width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: GLASS },
  dim: { opacity: 0.4 },
  waiting: { gap: 14, paddingTop: 26 },
  problem: { alignItems: 'flex-start', gap: 10, paddingTop: 34 },
  problemTitle: { ...voice.section, color: brand.ink },
  problemText: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.secondary },
  retryBtn: { marginTop: 8 },
});
