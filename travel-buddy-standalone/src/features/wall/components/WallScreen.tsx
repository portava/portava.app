/**
 * WallScreen — the Wall's top-level composition (Wall spec §3/§29/§40).
 *
 * Wires the three data hooks (feed, live strip, session intent) to the
 * presentational pieces and enforces the product architecture:
 *   Header → Quick media → Live For You → Feed mode → Social feed.
 *
 * The design keeps the non-negotiables true (spec §40):
 *   1. It is a plain scrollable social feed first — WallFeed renders with no
 *      dependency on the live strip or context threads.
 *   2. Live For You is a header strip that renders nothing when empty/stale, so
 *      it is always ignorable.
 *   3. The For You / Following switch is persistent chrome, so strict
 *      chronology is always one tap away.
 *   7. Every intelligence hook fails soft, so a safe social feed always remains.
 *
 * Kept free of navigation-context and safe-area dependencies (the route passes
 * `city` and `topInset`) so it is straightforward to mount in a component test.
 */

import React from 'react';
import { AppState, Pressable, Text, View, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { ChevronRight } from 'lucide-react-native';
import { color, space, icon } from '../../../theme/tokens.ts';
import { WallHeader } from './WallHeader.tsx';
import { FeedModeSwitcher } from './FeedModeSwitcher.tsx';
import { WallFeed } from './WallFeed.tsx';
import { LiveForYouStrip } from './LiveForYouStrip.tsx'; import { WallMomentsStrip } from './WallMomentsStrip.tsx';
import { PostTakeover } from '../../../components/PostTakeover.tsx';
import { QuickMediaRow, type QuickMediaEntry } from './QuickMediaRow.tsx';
import { useWallFeed } from '../hooks/useWallFeed.ts';
import { useLiveForYou } from '../hooks/useLiveForYou.ts';
import { useWallSessionIntent } from '../hooks/useWallSessionIntent.ts';
import { useQuickMedia } from '../hooks/useQuickMedia.ts';
import { trackFeedOpen, trackModeSelect } from '../services/wallAnalytics.ts';
import type { ResolvedWallIntent } from '../services/wallSessionIntent.ts';
import type { StructuredIntent, WallMode } from '../types/wallProjection.ts';
import { useInputAccountEpoch } from '../../../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { WallActionContext, type WallActionOptions } from './WallActionContext.tsx';

function intentLabelOf(intent: StructuredIntent | null, fallback: string | null): string | null {
  if (!intent) return fallback;
  const parts = [...intent.filters.map((f) => f.label), ...intent.keywords];
  return parts.length > 0 ? parts.join(', ') : fallback;
}

export interface WallScreenProps {
  active?: boolean;
  openPlanPicker?: WallActionOptions['openPlanPicker'];
  city?: string | null;
  topInset?: number;
  /** Live For You feature gate — the strip idles when false (spec §4/§34). */
  liveEnabled?: boolean;
  communitiesEnabled?: boolean;
  activityEnabled?: boolean;
  /**
   * Optional quick-media (stories) OVERRIDE. When omitted the row is fed by
   * useQuickMedia (GET /wall/quick-media, spec §18); empty renders nothing.
   */
  quickMedia?: QuickMediaEntry[];
}

export function WallScreen(props: WallScreenProps) {
  const epoch = useInputAccountEpoch();
  return <WallScreenForAccount key={epoch} {...props} />;
}

function WallScreenForAccount({
  active = true,
  city,
  topInset = 0,
  liveEnabled = true,
  communitiesEnabled = false,
  activityEnabled = false,
  quickMedia,
  openPlanPicker,
}: WallScreenProps) {
  const actions = React.useMemo(() => ({ openPlanPicker }), [openPlanPicker]);
  const [foreground, setForeground] = React.useState(AppState.currentState !== 'background' && AppState.currentState !== 'inactive');
  React.useEffect(() => { const sub = AppState.addEventListener('change', state => setForeground(state === 'active')); return () => sub.remove(); }, []);
  const visible = active && foreground;
  const [quickPostId, setQuickPostId] = React.useState<string | null>(null);
  const [mode, setMode] = React.useState<WallMode>('for_you');

  React.useEffect(() => { if (!visible) setQuickPostId(null); }, [visible]);
  const intent = useWallSessionIntent();
  const feed = useWallFeed(mode, intent.intentText, communitiesEnabled ? visible : undefined);
  const live = useLiveForYou({ enabled: liveEnabled && visible });
  const quick = useQuickMedia({ enabled: visible && quickMedia === undefined });
  const quickEntries = quickMedia ?? quick.entries;

  // Feed open (once).
  React.useEffect(() => {
    trackFeedOpen('for_you');
  }, []);

  const handleMode = React.useCallback(
    (next: WallMode) => {
      setMode((prev) => {
        if (prev === next) return prev;
        trackModeSelect(next);
        return next;
      });
    },
    [],
  );

  const handleSetIntent = React.useCallback(
    (resolved: ResolvedWallIntent) => {
      // Steer with the resolved text; a canonical entity seeds a structured
      // filter client-side so the chip is structured, not a raw string (§17).
      void intent.setIntent(resolved.text, resolved.filter);
    },
    [intent],
  );

  const header = (
    <>
      <QuickMediaRow
        entries={quickEntries}
        onOpen={entry => { if (entry.postId) setQuickPostId(entry.postId); else router.push('/media' as never); }}
      />
      <LiveForYouStrip
        items={live.items}
        // §35 entry: the Wall is not a member of MapEntryPoint, so the origin is
        // stated as unknown rather than mislabelled as a tab or a deep link.
        onSeeLive={() => router.push('/map?entry=unknown' as never)}
      /><WallMomentsStrip liveItems={live.items} />{/* TM-live WALL-F13: server-built moments at the places the Live strip shows */}
    </>
  );

  return (
    <WallActionContext.Provider value={actions}><View style={[s.root, { paddingTop: topInset }]} testID="wall-screen">
      <WallHeader
        city={city}
        intentActive={intent.active}
        intentLabel={intentLabelOf(intent.intent, intent.intentText)}
        intentPending={intent.pending}
        onSetIntent={handleSetIntent}
        onClearIntent={intent.clearIntent}
        onOpenNotifications={() => router.push('/notifications' as never)}
        onOpenTelegraph={() => router.push('/messages' as never)}
      />
      {activityEnabled && <Pressable accessibilityRole="button" style={({ pressed }) => [s.link, pressed && s.pressed]} onPress={()=>router.push('/roam/activity' as never)}><Text style={s.linkText}>Roam activity</Text><ChevronRight size={icon.s20} strokeWidth={2.2} color={color.mute} /></Pressable>}
      <FeedModeSwitcher mode={mode} onChange={handleMode} />
      {mode === 'following' && communitiesEnabled && <Pressable accessibilityRole="button" style={({ pressed }) => [s.link, pressed && s.pressed]} onPress={()=>router.push('/roam/communities' as never)}><Text style={s.linkText}>Manage community follows</Text><ChevronRight size={icon.s20} strokeWidth={2.2} color={color.mute} /></Pressable>}
      {feed.restoring && visible && <Text accessibilityRole="alert" style={s.checking}>Checking your feed…</Text>}
      <View style={{flex:1,opacity:feed.restoring ? 0 : 1}} accessibilityElementsHidden={feed.restoring} importantForAccessibility={feed.restoring ? "no-hide-descendants" : "auto"} pointerEvents={feed.restoring ? "none" : "auto"}>
      <WallFeed
        items={feed.items}
        mode={feed.mode}
        loading={feed.loading}
        refreshing={feed.refreshing}
        loadingMore={feed.loadingMore}
        caughtUp={feed.caughtUp}
        stale={feed.stale}
        cachedAt={feed.cachedAt}
        error={feed.error}
        failedLanes={feed.failedLanes}
        onEndReached={feed.loadMore}
        onRefresh={feed.refresh}
        onHide={feed.hide}
        ListHeaderComponent={header}
      />
      </View>
      {quickPostId && visible && <PostTakeover postId={quickPostId} onClose={() => setQuickPostId(null)} />}
    </View></WallActionContext.Provider>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.paper },
  link: { flexDirection: 'row', alignItems: 'center', gap: space.xs, minHeight: 44, paddingHorizontal: space.lg },
  linkText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.25, color: color.ink },
  pressed: { opacity: 0.7 },
  checking: { fontSize: 17, lineHeight: 23, letterSpacing: -0.2, color: color.mute, paddingHorizontal: space.lg, paddingVertical: space.md },
});
