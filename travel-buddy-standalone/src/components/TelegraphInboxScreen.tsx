import { InboxFollowingHighlights } from '../features/telegraph/inbox/InboxFollowingHighlights.tsx'; import { ALREADY_ACCEPTED_TITLE, NO_LONGER_AVAILABLE_TITLE, isNoLongerAvailable, wasAlreadyAccepted } from '../features/telegraph/requests/alreadyAccepted.ts'; import { showAlert } from '../lib/showAlert.ts';
import React, { useCallback, useEffect, useState } from 'react';
import {
  View, Text, FlatList, Image, Pressable, StyleSheet,
  ScrollView, TextInput, ActivityIndicator, Alert, Platform, useWindowDimensions,
} from 'react-native'; import { Modal, DraftInput, DraftDismiss } from './ui/Modal.tsx'; import { ClockRoom } from './ui/ClockRoom.tsx'; import { CityPhoto } from './ui/CityPhoto.tsx'; import { cityPhotoUri } from '../lib/visuals/cityPhotos.ts'; import { TicketShape } from './ui/Ticket.tsx'; import { TiltHeading } from './ui/TiltHeading.tsx'; import { brand, corner, displayText, voice } from '../theme/brand.ts';
import { Avatar } from './ui/Avatar.tsx';
import { router, useFocusEffect } from 'expo-router';
import { ArrowRight, Zap, Users, Globe, BellOff, Search, MessageCirclePlus, Compass, Bot, Shield, ShieldOff, Check, Flag, UserCheck, UserMinus } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useMyThreads, useIncomingMessageRequests } from '../hooks/useMessaging.ts';
import { useSession } from '../context/SessionContext.tsx';
import { blockUser, getBlockList } from '../services/blocks.ts';
import { reportContent, type ReportReason } from '../services/reports.ts';
import { useBlockedIds } from '../context/BlockedIdsContext.tsx';
import { HighlightRing } from './HighlightRing.tsx';
import { HighlightViewer } from './HighlightViewer.tsx';
import { useHighlightRingState } from '../hooks/useHighlightRingState.ts';
import { space, type as t, avatar } from '../theme/tokens.ts'; import { makeSheetLook, pressedLook, say } from '../features/telegraph/ui/look.ts';
import { useTelegraphTheme, useTelegraphStyles, type TelegraphPalette } from '../features/telegraph/theme/telegraphTheme.ts';
import { TelegraphAvatar, TelegraphRow } from './telegraph/TelegraphPrimitives.tsx';
import { KeyboardSafeScrollView, KeyboardSafeView } from './ui/KeyboardSafeView.tsx';
import { useBottomInset } from '../hooks/useBottomInset.ts';
import { useScreenTiming } from '../hooks/useScreenTiming.ts';
import type { ThreadSummary, MessageRequest } from '../services/messaging.ts'; import { splitArchived } from '../features/telegraph/inbox/archivedThreads.ts'; import { UnarchiveAction } from '../features/telegraph/inbox/UnarchiveAction.tsx'; // owner ruling 2026-10-17 (unarchive) — on this line so no cited line moves
import { circleCardInboxPreview } from './CircleStatusCardMessage.logic';
import { primaryIdentityText, secondaryIdentityText } from '../lib/displayIdentity.ts';
import { originLabel } from '../features/telegraph/lib/requestOriginLabel.ts'; import { blockFailedCopy } from '../features/telegraph/messageActions/messageActionRules.ts'; import { TelegraphConnectionBanner } from '../features/telegraph/connection/TelegraphConnectionBanner.tsx';
import { UserIdentityLink } from './interaction/UserIdentityLink.tsx';
import { errorCopy } from '../lib/errorCopy.ts'; import { structuredMessageLabel } from '../features/telegraph/inbox/typedPreviewLabels.ts';
// Telegraph §21 — object-aware, authorization-scoped message search. A
// different question from this screen's own thread filter; see the row that
// opens it.
import { TelegraphSearchScreen } from '../features/telegraph/components/TelegraphSearchScreen.tsx'; import { InboxHeaderActions } from '../features/telegraph/components/InboxHeaderActions.tsx'; import { InboxContextBands } from '../features/telegraph/inbox/InboxContextBands.tsx'; import { translatedPreviewLines } from '../features/telegraph/inbox/translatedPreview.ts'; // §2.1 bands, §18.2 preview — share a line so no cited line moves

type FilterKey = 'all' | 'direct' | 'trips' | 'circles' | 'unread' | 'requests';

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'direct', label: 'Direct' },
  { key: 'trips', label: 'Trips' },
  { key: 'circles', label: 'Circles' },
  { key: 'unread', label: 'Unread' },
  { key: 'requests', label: 'Requests' },
];

/**
 * Resolves the inbox row preview text for a thread's last message. Shared cards
 * (post_card, discovery_card, compass_card, meetup, meetup_confirmed,
 * ai_recommendation, circle_status_card) AND Telegraph §6.2's typed kinds carry a
 * structured JSON `body` — showing it raw leaks `{"postId":"..."}` into the
 * conversation list, so each gets a short human-readable label instead.
 */
export function systemMessageInboxPreview(
  lmp: NonNullable<ThreadSummary['lastMessagePreview']>,
  isMine: boolean,
): string {
  return systemMessageInboxPreviewLines(lmp, isMine).join(' · ');
}

function systemMessageInboxPreviewLines(
  lmp: NonNullable<ThreadSummary['lastMessagePreview']>,
  isMine: boolean,
): string[] {
  // §6.2's typed kinds FIRST, keyed on msgType: their `subtype` is a discriminator WITHIN the kind and
  // COLLIDES with this table's keys — an ACTION proposing a meetup would otherwise read "Created a
  // meetup". Argument in features/telegraph/inbox/typedPreviewLabels.ts. Shared cards below store msgType 'system' with the card kind in `subtype`; a few older ones key off msgType instead.
  const label = structuredMessageLabel(lmp.msgType, lmp.subtype);
  if (!label && (lmp.subtype ?? lmp.msgType) === 'circle_status_card') return [circleCardInboxPreview(lmp.body)];
  if (label) {
    return [isMine ? `You: ${label}` : label];
  }
  return isMine ? [lmp.body] : translatedPreviewLines(lmp);
}

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.floor(diff / 60000);
  if (m < 1) return 'now';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d`;
  return `${Math.floor(d / 7)}w`;
}

function navigateToThread(item: ThreadSummary, messageId?: string) {
  const isRentBuddy = item.threadType === 'rent_buddy_booking';
  const otherForTitle = item.otherMembers[0];
  const title = item.threadType === 'direct' || isRentBuddy
    ? (otherForTitle
        ? primaryIdentityText({ name: otherForTitle.name, handle: otherForTitle.handle })
        : (isRentBuddy ? 'Buddy Booking' : ''))
    : (item.title ?? '');
  const params = new URLSearchParams({ title, threadType: item.threadType }); if (item.mutedAt) params.set('muted', '1'); // the thread opens showing the mute the server holds
  if (messageId) params.set('messageId', messageId);
  if (item.tripId) params.set('contextId', item.tripId);
  else if (item.circleOwnerId) params.set('contextId', item.circleOwnerId);
  else if (isRentBuddy && (item as any).bookingId) params.set('contextId', (item as any).bookingId);
  if ((item.threadType === 'direct' || isRentBuddy) && item.otherMembers[0]?.id) {
    params.set('otherUserId', item.otherMembers[0].id);
  }
  router.push(`/messages/${item.id}?${params.toString()}`);
}

const TYPE_LABEL: Record<string, string> = { direct: 'Direct', trip: 'Trip', circle: 'Circle', rent_buddy_booking: 'Buddy' };
function TypeBadge({ threadType }: { threadType: string }) {
  const s = useTelegraphStyles(makeStyles);
  const label = TYPE_LABEL[threadType];
  return label ? <View style={s.typeBadge}><Text style={s.typeBadgeText}>{label}</Text></View> : null;
}
function SkeletonRow() {
  const s = useTelegraphStyles(makeStyles);
  return (
    <View style={s.row}>
      <View style={s.avatarSkeleton} />
      <View style={{ flex: 1, gap: 7 }}>
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
          <View style={[s.skeletonBar, { height: 13, width: '50%' }]} />
          <View style={[s.skeletonBar, { height: 13, width: 44 }]} />
        </View>
        <View style={[s.skeletonBar, { height: 11, width: '78%' }]} />
      </View>
    </View>
  );
}
type ThreadRing = { ringState: ReturnType<typeof useHighlightRingState>; viewerOpen: boolean; setViewerOpen: (open: boolean) => void }; // held by the row, which opens the highlights too
/** In a browser the keyboard scrolls to the row it is on. It has to stop above the bar at the foot, which lies over the list. */
const aboveTheBar = (bottomInset: number) => (Platform.OS === 'web' ? ({ scrollPaddingBottom: bottomInset } as object) : undefined);

function DmThreadAvatar({ item, currentUserId, ring }: { item: ThreadSummary; currentUserId: string | null; ring: ThreadRing }) {
  const s = useTelegraphStyles(makeStyles);
  const other = item.otherMembers[0];
  const { ringState, viewerOpen, setViewerOpen } = ring;

  const inner = (
    <Avatar
      uri={other?.avatarUrl}
      name={primaryIdentityText({ name: other?.name, handle: other?.handle }).replace(/^@/, '')}
      size={avatar.s56}
      style={s.avatarBox}
    />
  );

  if (!ringState?.hasActive) return inner;

  return (
    <>
      <View style={s.ringBox}>
        <HighlightRing size={avatar.s56} hasActive allViewed={ringState.allViewed} onPress={() => setViewerOpen(true)} accessibilityLabel={`Open highlights for ${primaryIdentityText({ name: other?.name, handle: other?.handle })}`}>
          {inner}
        </HighlightRing>
      </View>
      <HighlightViewer
        visible={viewerOpen}
        highlights={ringState.highlights}
        currentUserId={currentUserId ?? undefined}
        onClose={() => setViewerOpen(false)}
      />
    </>
  );
}

function ThreadAvatarIcon({ item, currentUserId, ring }: { item: ThreadSummary; currentUserId: string | null; ring: ThreadRing }) {
  const s = useTelegraphStyles(makeStyles);
  if (item.threadType === 'trip') {
    return cityPhotoUri(item.tripCity)
      ? <CityPhoto city={item.tripCity} width={avatar.s56 * 3} height={avatar.s56 * 3} shade="none" style={s.tripPhoto} />
      : <TelegraphAvatar kind="trip" size={avatar.s56} />;
  }
  if (item.threadType === 'circle') return <TelegraphAvatar kind="circle" size={avatar.s56} />;
  return <DmThreadAvatar item={item} currentUserId={currentUserId} ring={ring} />;
}
function ThreadRow({ item, userId }: { item: ThreadSummary; userId: string | null }) {
  'use no memo'; const { palette, styles: s } = useTelegraphTheme(makeStyles);
  const isGroup = item.threadType !== 'direct' && item.threadType !== 'rent_buddy_booking';
  const otherMember = item.otherMembers[0]; const [viewerOpen, setViewerOpen] = useState(false); const ringState = useHighlightRingState(item.threadType === 'trip' || item.threadType === 'circle' ? null : otherMember?.id ?? null);
  const displayName = isGroup
    ? (item.title ?? untitledChat(item.threadType))
    : (otherMember ? primaryIdentityText({ name: otherMember.name, handle: otherMember.handle }) : 'Unknown');

  const lmp = item.lastMessagePreview;
  const isMine = lmp?.senderId === userId;
  const previewLines = lmp ? systemMessageInboxPreviewLines(lmp, isMine) : [];
  const lastAt = lmp?.createdAt;
  const isMuted = !!item.mutedAt;
  const unread = item.unreadCount ?? 0;
  // The server OMITS this field when its inputs were unreadable, and sends a
  // real 0 when it measured nothing outstanding. Both render NOTHING here — the
  // badge appears only above zero, so the inbox never prints a reassurance
  // ("0 needs action") that nobody verified.
  const needsAction = typeof item.needsActionCount === 'number' ? item.needsActionCount : 0;
  const isAi = item.isAiLastMessage ?? (lmp?.msgType === 'ai_recommendation');

  return (
    <TelegraphRow
      avatar={<ThreadAvatarIcon item={item} currentUserId={userId} ring={{ ringState, viewerOpen, setViewerOpen }} />} highlights={ringState?.hasActive ? { label: ringState.allViewed ? 'Open highlights' : 'Open new highlights', open: () => setViewerOpen(true) } : undefined}
      onPress={() => navigateToThread(item)}
    >
      <View style={{ flex: 1, gap: 3 }}>
        <View style={s.nameRow}>
          <View style={s.nameLeft}>
            <Text style={[s.name, unread > 0 && s.nameBold]} numberOfLines={1}>{displayName}</Text>
            {isMuted && (
              // Muting decides whether a conversation can reach you at all, and
              // the whole of that was a 12px glyph.
              <View
                accessible
                accessibilityLabel="Muted"
                style={{ marginLeft: 4 }}
                testID="telegraph-row-muted"
              >
                <BellOff size={15} strokeWidth={2.2} color={palette.mute} />
              </View>
            )}
            <TypeBadge threadType={item.threadType} />
          </View>
          <View style={s.nameMeta}>
            {unread > 0 && (
              // The row read "mira, 3, 2h ago". The 3 is the most important
              // thing on it and was the one thing that did not say what it was.
              // The LABEL is not capped at 99+ — the bubble caps because the
              // digits do not fit, which is not a reason to throw away a number
              // we are holding.
              <View
                style={s.unreadBubble}
                accessible
                accessibilityLabel={`${unread} unread ${unread === 1 ? 'message' : 'messages'}`}
                testID="telegraph-row-unread"
              >
                <Text
                  style={s.unreadText}
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                >
                  {unread > 99 ? '99+' : unread}
                </Text>
              </View>
            )}
            {lastAt ? <Text style={s.time}>{timeAgo(lastAt)}</Text> : null}
          </View>
        </View>

        {needsAction > 0 ? (
          <View style={s.needsActionTag}>
            <Text style={s.needsActionText}>
              {needsAction === 1 ? '1 needs action' : `${needsAction} need action`}
            </Text>
          </View>
        ) : null}

        {previewLines.some(Boolean) ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            {isAi && (
              <View style={s.aiBadge}>
                <Bot size={12} strokeWidth={2.4} color={palette.operationalOn} />
                <Text style={s.aiBadgeText}>AI</Text>
              </View>
            )}
            <View style={{ flex: 1 }}>
              {previewLines.map((previewLine, index) => (
                <Text key={index} style={[s.preview, { flex: 0 }, unread > 0 && s.previewBold]} numberOfLines={1}>
                  {previewLine}
                </Text>
              ))}
            </View>
          </View>
        ) : null}

        {item.tripCity ? (
          <View style={s.cityTag}>
            <Text style={s.cityTagText}>{item.tripCity}</Text>
          </View>
        ) : null}
      </View>
    </TelegraphRow>
  );
}
/** Heading between inbox sections (DMs / group threads). */
function SectionDivider({ label }: { label: string }) {
  const s = useTelegraphStyles(makeStyles);
  return (
    <View style={s.sectionDivider}>
      <Text accessibilityRole="header" style={s.sectionDividerText}>
        {label}
      </Text></View>
  );
}

// ── Inbox list assembly (visual sectioning only) ─────────────────────────────

type InboxItem =
  | { _t: 'thread'; thread: ThreadSummary }
  | { _t: 'divider'; key: string; label: string }
  | { _t: 'requests'; key: string; count: number } | { _t: 'archived'; key: string; thread: ThreadSummary }; // owner ruling 2026-10-17: a row of the Archived section

/**
 * Splits threads into DMs first, then group threads (trips/circles), with a
 * divider between the sections, and appends a pending-requests row at the
 * bottom. Only applies sectioning in the 'all' filter; other filters keep the
 * original flat ordering.
 */
function buildInboxItems(
  threads: ThreadSummary[],
  filter: FilterKey,
  requestCount: number,
): InboxItem[] {
  if (filter !== 'all') {
    return threads.map((thread) => ({ _t: 'thread', thread }));
  }
  const dms = threads.filter((th) => th.threadType === 'direct' || th.threadType === 'rent_buddy_booking');
  const groups = threads.filter((th) => th.threadType !== 'direct' && th.threadType !== 'rent_buddy_booking');
  const items: InboxItem[] = dms.map((thread) => ({ _t: 'thread', thread }));
  if (groups.length > 0) {
    if (dms.length > 0) items.push({ _t: 'divider', key: 'div-groups', label: 'Trips & Circles' });
    items.push(...groups.map((thread) => ({ _t: 'thread', thread } as InboxItem)));
  }
  if (requestCount > 0) {
    items.push({ _t: 'divider', key: 'div-requests', label: 'Requests' });
    items.push({ _t: 'requests', key: 'requests-row', count: requestCount });
  }
  return items;
}

const FILTER_EMPTY: Record<FilterKey, string> = {
  all:      'Your Telegraph is quiet.',
  direct:   'No direct conversations yet.',
  trips:    'No trip chats yet.',
  circles:  'No circle chats yet.',
  unread:   "You're all caught up.",
  requests: 'No pending requests.',
};
function EmptyState({ filter, search }: { filter: FilterKey; search: string }) {
  const { palette, styles: s } = useTelegraphTheme(makeStyles);
  // Nothing matches the words in the search field: that is not an inbox without conversations.
  if (search && filter !== 'requests') return (
    <View style={s.emptyWrap}>
      <Text style={s.emptyTitle}>{`No conversation matches “${search}”.`}</Text>
      <Text style={s.emptyBody}>This looks at names and the last message of each conversation.{search.length >= 2 ? ' Tap Search messages above to look through all messages.' : ''}</Text>
    </View>
  );
  return (
    <View style={s.emptyWrap}>
      <View style={s.emptyIcon}><View style={StyleSheet.absoluteFill}><TicketShape width={78} height={56} fill={palette.recvText} tilted /></View>
        <View><Zap size={28} strokeWidth={2.1} color={palette.surface} /></View>
      </View>
      <Text style={s.emptyTitle}>{FILTER_EMPTY[filter]}</Text>
      <Text style={s.emptyBody}>
        Start a conversation, join a trip, or share a Discovery card.
      </Text>
      <View style={s.emptyActions}>
        <Pressable accessibilityRole="button" style={({ pressed }) => [s.emptyBtn, s.mainBtn, pressed && s.pressed]} onPress={() => router.push('/telegraph/new' as any)}>
          <MessageCirclePlus size={20} strokeWidth={2.2} color={palette.surface} />
          <Text style={[s.emptyBtnText, s.mainBtnText]}>Start Telegraph</Text>
        </Pressable>
        <Pressable accessibilityRole="button" style={({ pressed }) => [s.emptyBtn, pressed && s.pressed]} onPress={() => router.push('/discover' as any)}>
          <Compass size={20} strokeWidth={2.2} color={palette.recvText} />
          <Text style={s.emptyBtnText}>Find people</Text>
        </Pressable>
        <Pressable accessibilityRole="button" style={({ pressed }) => [s.emptyBtn, pressed && s.pressed]} onPress={() => router.push('/(tabs)/discovery' as any)}>
          <Globe size={20} strokeWidth={2.2} color={palette.recvText} />
          <Text style={s.emptyBtnText}>Explore Discovery</Text>
        </Pressable>
      </View>
    </View>
  );
}

interface Props {
  /** Room above the list. 0 below a header, which has kept clear of the status bar itself; left out, the list does. */
  topInset?: number;
}
export function TelegraphInboxScreen({ topInset }: Props) {
  const { palette, styles: s } = useTelegraphTheme(makeStyles);
  const insets = useSafeAreaInsets();
  const bottomInset = useBottomInset();
  const { isAuthed, userId } = useSession();
  const { data: threads, incomplete, loading, refreshing, error, reload, refresh } = useMyThreads();
  const { markFirstContent, epoch } = useScreenTiming('Telegraph');
  const {
    data: requests,
    loading: reqLoading,
    error: requestError,
    isCurrent: requestCurrent,
    reload: reloadRequests,
    accept: acceptRequest,
    decline: declineRequest,
  } = useIncomingMessageRequests(false); // one initial read through the focus handler

  const [search, setSearch] = useState('');
  /** Telegraph §21 — the server-backed message search, opened from the row below. */
  const [messageSearchOpen, setMessageSearchOpen] = useState(false);
  // The requests are a list of their own, so the row of filters is drawn anew there, and the chosen one stands at its end.
  const chips = React.useRef<ScrollView>(null);
  const [filter, setFilter] = useState<FilterKey>('all'); const [unarchived, setUnarchived] = useState<ReadonlyMap<string, string>>(() => new Map()); // owner ruling 2026-10-17: unarchives the server confirmed (features/telegraph/inbox/archivedThreads.ts)
  const [blockedIds, setBlockedIds] = useState<Set<string>>(new Set());
  const { blockerIds } = useBlockedIds();
  const highlightExclusions = React.useMemo(() => new Set([...blockedIds, ...blockerIds]), [blockedIds, blockerIds]);

  const loadBlockList = useCallback(async () => {
    const res = await getBlockList();
    if (res.ok && res.data) {
      setBlockedIds(new Set(res.data.map((u) => u.id)));
    }
  }, []);

  useEffect(() => { void loadBlockList(); }, [loadBlockList]);

  const filteredRequests = requests.filter((r) => {
    const sid = r.sender?.id;
    if (!sid) return true;
    return !blockedIds.has(sid) && !blockerIds.has(sid);
  });
  const requestCount = filteredRequests.filter((r) => !r.acceptedElsewhere).length;

  useFocusEffect(useCallback(() => {
    reload();
    reloadRequests();
    void loadBlockList();
  }, [reload, reloadRequests, loadBlockList]));

  // Perf timing: fire on every focus cycle when threads are loaded, also when there are none.
  // epoch increments on each focus so warm opens fire even without data changes.
  const listed = threads.length > 0 || (!loading && !error); useEffect(() => {
    if (listed) markFirstContent();
  }, [epoch, listed]); // eslint-disable-line react-hooks/exhaustive-deps

  const filtered = threads.filter((th) => {
    // Hide direct threads where the other member is blocked (either direction).
    if (th.threadType === 'direct' || th.threadType === 'rent_buddy_booking') {
      const otherId = th.otherMembers[0]?.id;
      if (otherId && (blockedIds.has(otherId) || blockerIds.has(otherId))) return false;
    }
    if (filter === 'direct' && th.threadType !== 'direct' && th.threadType !== 'rent_buddy_booking') return false;
    if (filter === 'trips' && th.threadType !== 'trip') return false;
    if (filter === 'circles' && th.threadType !== 'circle') return false;
    if (filter === 'unread' && !(th.unreadCount && th.unreadCount > 0)) return false;
    if (filter === 'requests') return false;
    const q = search.trim().toLowerCase();
    if (q) {
      const name = th.threadType !== 'direct' && th.threadType !== 'rent_buddy_booking'
        ? (th.title ?? '').toLowerCase()
        : (th.otherMembers[0]
            ? primaryIdentityText({ name: th.otherMembers[0].name, handle: th.otherMembers[0].handle }).toLowerCase()
            : '');
      const body = (th.lastMessagePreview?.body ?? '').toLowerCase();
      const displayBody = (th.lastMessagePreview?.displayBody ?? '').toLowerCase();
      if (!name.includes(q) && !body.includes(q) && !displayBody.includes(q)) return false;
    }
    return true;
  });

  // White like every other page of the app. A conversation keeps the tint its bubbles stand out from.
  const ground = palette.scheme === 'dark' ? palette.surface : palette.surfaceRaised;
  const pt = topInset ?? insets.top; const { fontScale, width } = useWindowDimensions(); /* The name and the three buttons beside it share one line from 320 points up. */ const brandSize = Math.round(Math.min(46, Math.max(28, (width - 195) / 4.47)) / Math.max(1, Math.min(fontScale, 1.8)));

  // Header, search bar, and filter chips — used as ListHeaderComponent so they
  // scroll with the list content rather than staying fixed above it.
  const listHeader = (
    <View style={{ paddingTop: pt }}><TelegraphConnectionBanner />{/* §30A.15: says when the inbox cannot update */}
      <View style={s.header}>
        <View style={s.headerBar}>
          {/* The last word of a Rumazi headline hangs. Here that is the only word, in the ink of the scheme:
              §11.1 keeps vermilion out of Telegraph, except for safety and urgent change. */}
          <TiltHeading
            accent="Telegraph" size={brandSize}
            accentColor={palette.recvText} style={s.brandName}
          />
          {isAuthed && (
            // WP-08: Saved messages and Message settings beside New Telegraph
            // (TEL-F08, TEL-F23). The compose button itself is unchanged.
            <InboxHeaderActions
              composeStyle={s.composeBtn}
              onCompose={() => router.push('/telegraph/new' as any)}
              onSaved={() => router.push('/messages/saved' as any)}
              onSettings={() => router.push('/settings/messages' as any)}
              composeIcon={<MessageCirclePlus size={22} strokeWidth={2.2} color={palette.recvText} />}
            />
          )}
        </View>
      </View>

      {isAuthed && (
        <>{userId ? <InboxFollowingHighlights viewerId={userId} excluded={highlightExclusions} /> : null}
          <InboxContextBands onOpenThread={(threadId) => router.push(`/messages/${threadId}`)} />
          <Pressable accessibilityRole="button" accessibilityLabel="Nearby and availability" onPress={() => router.push('/messages/nearby' as any)} style={({ pressed }) => [s.nearby, pressed && s.pressed]}>
            <Text style={s.nearbyText}>Nearby & availability</Text><ArrowRight size={20} strokeWidth={2.3} color={palette.recvText} />
          </Pressable>
          <View style={s.searchWrap}>
            <Search size={20} strokeWidth={2.2} color={palette.recvText} style={s.searchIcon} />
            <TextInput
              style={s.searchInput}
              placeholder="Search Telegraph…" accessibilityLabel="Search Telegraph"
              placeholderTextColor={palette.mute}
              value={search}
              onChangeText={setSearch}
              clearButtonMode="while-editing"
              returnKeyType="search"
            />
          </View>

          {/*
            Telegraph §21. The box above filters the conversations already
            loaded on this device — that is what census T272 measured, and it
            is still the right behaviour for "find that thread". Searching the
            MESSAGES inside them is a different question with a different
            authorization story, so it is a different surface, and the handoff
            carries what the person already typed.
          */}
          {search.trim().length >= 2 && (
            <Pressable
              testID="telegraph-open-message-search"
              accessibilityRole="button"
              accessibilityLabel={`Search messages for ${search.trim()}`}
              style={({ pressed }) => [s.messageSearchRow, pressed && s.pressed]}
              onPress={() => setMessageSearchOpen(true)}
            >
              <Text style={s.messageSearchText} numberOfLines={2}>
                {`Search messages for “${search.trim()}”`}
              </Text>
              <ArrowRight size={20} strokeWidth={2.3} color={palette.recvText} />
            </Pressable>
          )}

          <Modal keepsText
            visible={messageSearchOpen}
            animationType="slide"
            onRequestClose={() => setMessageSearchOpen(false)}
          >
            <ClockRoom ground={palette.surface} /><View style={s.messageSearchModal}>
              <TelegraphSearchScreen
                initialQuery={search.trim()}
                onClose={() => setMessageSearchOpen(false)}
                conversationName={(id) => { const thread = threads.find((th) => th.id === id); return thread ? conversationName(thread) : null; }}
                senderName={(hit) => {
                  if (hit.senderId === userId) return 'You';
                  if (highlightExclusions.has(hit.senderId)) return null;
                  const member = threads.find(t => t.id === hit.conversationId)?.otherMembers.find(m => m.id === hit.senderId);
                  return member ? primaryIdentityText({ name: member.name, handle: member.handle }) : null;
                }}
                onOpenMessage={(hit) => {
                  setMessageSearchOpen(false); const thread = threads.find((th) => th.id === hit.conversationId);
                  if (thread) navigateToThread(thread, hit.messageId);
                  else router.push(`/messages/${encodeURIComponent(hit.conversationId)}?messageId=${encodeURIComponent(hit.messageId)}`);
                }}
              />
            </View>
          </Modal>

          <ScrollView keyboardShouldPersistTaps="handled"
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={s.chipsRow}
            style={s.chipsScroll}
            ref={chips} onContentSizeChange={() => { if (filter === 'requests') chips.current?.scrollToEnd({ animated: false }); }}
          >
            {FILTERS.map((f) => {
              const active = filter === f.key;
              const badge = f.key === 'requests' && requestCount > 0 ? requestCount : 0;
              return (
                <Pressable
                  key={f.key}
                  style={[s.chip, active && s.chipActive]}
                  onPress={() => setFilter(f.key)}
                  accessibilityRole="button"
                  // ACTIVE was a background fill and nothing else, so the screen
                  // could name the six filters and could not say which one you
                  // were on — the one fact you need to read every row below.
                  accessibilityState={{ selected: active }}
                  // The badge is a separate node reading as a naked number
                  // beside a word; "Requests" then "3" is as likely to be heard
                  // as an ordinal as a count.
                  accessibilityLabel={
                    badge > 0
                      ? `${f.label}, ${badge} pending ${badge === 1 ? 'request' : 'requests'}`
                      : f.label
                  }
                  testID={`telegraph-filter-${f.key}`}
                >
                  <Text style={[s.chipText, active && s.chipTextActive]}>{f.label}</Text>
                  {badge > 0 && (
                    <View
                      style={[s.chipBadge, active && s.chipBadgeActive]}
                      accessibilityElementsHidden
                      importantForAccessibility="no-hide-descendants"
                    >
                      <Text style={[s.chipBadgeText, active && s.chipBadgeTextActive]}>{badge > 99 ? '99+' : badge}</Text>
                    </View>
                  )}
                </Pressable>
              );
            })}
          </ScrollView>{incomplete && !error && filter !== 'requests' ? <Text accessibilityRole="alert" testID="telegraph-inbox-incomplete" style={[s.emptyBody, s.failedText]}>Some conversations could not be loaded.</Text> : null}
        </>
      )}
    </View>
  );

  // Owner ruling 2026-10-17: an archived conversation is not in the main list. It is in the Archived
  // section at the list's foot, with Unarchive; once the server says ok it is drawn back in the main
  // list (features/telegraph/inbox/archivedThreads.ts says how long that holds).
  const { active, archived } = splitArchived(filtered, unarchived);
  const markUnarchived = (threadId: string) => {
    const archivedAt = threads.find((th) => th.id === threadId)?.archivedAt;
    if (archivedAt) setUnarchived((prev) => new Map(prev).set(threadId, archivedAt));
  };

  // Not signed in — single FlatList with header + sign-in message
  if (!isAuthed) {
    return (
      <KeyboardSafeScrollView style={{ backgroundColor: ground }}>
        <FlatList keyboardShouldPersistTaps="handled"
          data={[]}
          keyExtractor={() => ''}
          ListHeaderComponent={listHeader}
          ListEmptyComponent={
            // The people the messages are from: a page
            // of nothing but a sentence said that something was missing.
            <SignedOut />
          }
          contentContainerStyle={{ paddingBottom: bottomInset }}
          renderItem={() => null}
        />
      </KeyboardSafeScrollView>
    );
  }

  // Requests pane — its own FlatList with the shared header
  if (filter === 'requests') {
    return (
      <KeyboardSafeScrollView style={{ backgroundColor: ground }}>
        <RequestsPane
          requests={filteredRequests}
          loading={reqLoading}
          error={requestError}
          retry={reloadRequests}
          isCurrent={requestCurrent}
          onAccept={acceptRequest}
          onDecline={declineRequest}
          listHeader={listHeader}
          bottomInset={bottomInset}
        />
      </KeyboardSafeScrollView>
    );
  }

  // Loading / error / empty / thread list — single FlatList
  return (
    <KeyboardSafeScrollView style={{ backgroundColor: ground }}>
      <FlatList keyboardShouldPersistTaps="handled"
        data={
          error || (loading && !refreshing) || (active.length === 0 && archived.length === 0)
            ? []
            : [...buildInboxItems(active, filter, requestCount), ...archivedSectionItems(archived)]
        }
        keyExtractor={(item) => item._t === 'thread' ? item.thread.id : item.key}
        ListHeaderComponent={listHeader}
        onRefresh={refresh}
        refreshing={refreshing}
        ListEmptyComponent={
          error ? (
            <View style={s.emptyWrap}><Text accessibilityRole="alert" style={s.emptyTitle}>{error}</Text>
              <Pressable accessibilityRole="button" onPress={() => void refresh()} style={({ pressed }) => [s.emptyBtn, s.mainBtn, pressed && s.pressed]}><Text style={[s.emptyBtnText, s.mainBtnText]}>Try again</Text></Pressable>
            </View>
          ) : loading ? (
            <View style={{ paddingTop: space.sm }}>
              {[0, 1, 2, 3, 4, 5].map((i) => <SkeletonRow key={i} />)}
            </View>
          ) : incomplete ? null : (
            <EmptyState filter={filter} search={search.trim()} />
          )
        }
        style={aboveTheBar(bottomInset)} contentContainerStyle={{ paddingBottom: bottomInset }}
        renderItem={({ item }) => {
          if (item._t === 'divider') return <SectionDivider label={item.label} />;
          if (item._t === 'requests') {
            return (
              <TelegraphRow
                avatar={
                  <View style={s.requestsRowIcon}>
                    <UserCheck size={24} strokeWidth={2.1} color={palette.recvText} />
                  </View>
                }
                onPress={() => setFilter('requests')}
              >
                <View style={s.nameRow}>
                  <Text style={[s.name, s.nameBold]}>Message requests</Text>
                  <View style={s.unreadBubble}>
                    <Text style={s.unreadText}>{item.count > 99 ? '99+' : item.count}</Text>
                  </View>
                </View>
                <Text style={s.preview} numberOfLines={1}>
                  People you haven't chatted with yet
                </Text>
              </TelegraphRow>
            );
          }
          if (item._t === 'archived') return <ArchivedThreadRow item={item.thread} userId={userId} onUnarchived={markUnarchived} />;
          return <ThreadRow item={item.thread} userId={userId} />;
        }}
      />
    </KeyboardSafeScrollView>
  );
}

// ── Archived section (owner ruling 2026-10-17) ────────────────────────────────

/** The Archived section at the foot of the list: a divider, then each archived conversation. */
function archivedSectionItems(threads: ThreadSummary[]): InboxItem[] {
  if (threads.length === 0) return [];
  return [
    { _t: 'divider', key: 'div-archived', label: 'Archived' },
    ...threads.map((thread): InboxItem => ({ _t: 'archived', key: `archived-${thread.id}`, thread })),
  ];
}

/** The name ThreadRow draws for a conversation, for the Unarchive action's accessibility label. */
function conversationName(item: ThreadSummary): string {
  const other = item.otherMembers[0];
  if (item.threadType !== 'direct' && item.threadType !== 'rent_buddy_booking') return item.title ?? untitledChat(item.threadType);
  return other ? primaryIdentityText({ name: other.name, handle: other.handle }) : 'Unknown';
}

/** An archived conversation: its ordinary row (it still opens), with Unarchive under it. */
function ArchivedThreadRow({ item, userId, onUnarchived }: { item: ThreadSummary; userId: string | null; onUnarchived: (threadId: string) => void }) {
  return (
    <View testID={`telegraph-archived-${item.id}`}>
      <ThreadRow item={item} userId={userId} />
      <UnarchiveAction threadId={item.id} conversationName={conversationName(item)} onUnarchived={onUnarchived} />
    </View>
  );
}

// ── Request card ──────────────────────────────────────────────────────────────

function RequestCard({
  request,
  current,
  onAccept,
  onDecline,
  onReportNote,
}: {
  request: MessageRequest;
  current: () => boolean;
  onAccept: () => Promise<void>;
  onDecline: (afterBlock?: boolean) => Promise<void>;
  onReportNote: (senderId: string) => void;
}) {
  'use no memo'; const { palette, styles: rc } = useTelegraphTheme(makeRequestStyles);
  const [accepting, setAccepting] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [blocking, setBlocking] = useState(false);
  const busy = accepting || declining || blocking;

  async function handleAccept() {
    setAccepting(true);
    await onAccept();
    setAccepting(false);
  }

  async function handleDecline() {
    setDeclining(true);
    await onDecline();
    setDeclining(false);
  }

  // A prompt is about the person it names. It still counts when their request was taken back meanwhile and this card is gone.
  async function handleBlock() {
    if (!request.sender?.id) return;
    Alert.alert(
      'Block this person?',
      `${request.sender.name ? primaryIdentityText({ name: request.sender.name, handle: request.sender.handle }) : 'This person'} won't be able to message you or see your profile.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Block',
          style: 'destructive',
          onPress: async () => {
            if (!current()) return;
            setBlocking(true);
            const blocked = await blockUser(request.sender!.id); // a block that failed must not look like one
            if (!current()) return;
            if (blocked.ok) await onDecline(true); else showAlert('Could not block', blockFailedCopy(blocked.error)); // decline only once blocked
            setBlocking(false);
          },
        },
      ],
    );
  }

  function handleReport() {
    const senderId = request.sender?.id;
    if (!senderId) return;
    Alert.alert('Report this person', 'Why are you reporting this request?', [
      { text: 'Spam', onPress: () => void reportSender(senderId, current, 'spam') },
      { text: 'Harassment', onPress: () => void reportSender(senderId, current, 'harassment') },
      { text: 'Something else', onPress: () => { if (current()) onReportNote(senderId); } },
      { text: 'Cancel', style: 'cancel' },
    ]);
  }

  const { sender, previewText, createdAt } = request;
  // §22: why this person is reaching out. `originLabel` decides whether the
  // product states it or attributes it — a stranger who wants to be trusted
  // asserts "Trip", so an unverified claim must read as a claim.
  const origin = originLabel(request.origin);
  const senderName = primaryIdentityText({ name: sender?.name, handle: sender?.handle });
  const senderHandleSub = secondaryIdentityText({ name: sender?.name, handle: sender?.handle });
  const initial = (senderName.replace(/^@/, '')[0] ?? '?').toUpperCase();

  return (
    <View style={rc.card}>
      {/* Header: avatar + name + time — sender identity is tappable */}
      <View style={rc.headerRow}>
        <UserIdentityLink accessibilityLabel={senderName}
          userId={sender?.id ?? ''}
          handle={sender?.handle ?? null}
          testID={`request-sender-identity-${sender?.id ?? 'unknown'}`}
        >
          <Avatar
            uri={sender?.avatarUrl}
            name={primaryIdentityText({ name: sender?.name, handle: sender?.handle }).replace(/^@/, '')}
            size={52}
            style={rc.avatarBox}
          />
        </UserIdentityLink>
        <UserIdentityLink groupIdentityText style={rc.who}
          userId={sender?.id ?? ''}
          handle={sender?.handle ?? null}
        >
          <View>
            <Text style={rc.name} numberOfLines={1}>{senderName}</Text>
            {senderHandleSub ? (
              <Text style={rc.handle}>{senderHandleSub}</Text>
            ) : null}
          </View>
        </UserIdentityLink>
        <Text style={rc.time}>{timeAgo(createdAt)}</Text>
      </View>

      {/* §22 contextual origin — stated when verified, attributed when not */}
      {origin ? (
        <View style={origin.verified ? rc.originVerified : rc.originClaimed}>
          {origin.verified ? <Check size={16} strokeWidth={2.8} color={palette.mainOn} /> : null}
          <Text style={origin.verified ? rc.originVerifiedText : rc.originClaimedText}>
            {origin.text}
          </Text>
        </View>
      ) : null}

      {/* City / language metadata */}
      {(sender?.city || sender?.language) ? (
        <View style={rc.metaRow}>
          {sender.city ? <Text style={rc.metaChip}>{sender.city}</Text> : null}
          {sender.language ? <Text style={rc.metaChip}>{sender.language.toUpperCase()}</Text> : null}
        </View>
      ) : null}

      {/* Message preview */}
      {previewText ? (
        <Text style={rc.preview} numberOfLines={3}>{previewText}</Text>
      ) : (
        <Text style={rc.previewEmpty}>No preview available.</Text>
      )}

      {/* Primary actions: Accept + Decline */}
      {request.acceptedElsewhere ? <Text style={rc.btnDeclineText}>{ALREADY_ACCEPTED_TITLE}</Text> : <View style={rc.primaryRow}>
        <Pressable accessibilityRole="button" accessibilityLabel="Accept" accessibilityState={{ busy: accepting }}
          style={({ pressed }) => [rc.btn, rc.btnAccept, busy && rc.btnOff, pressed && pressedLook]}
          onPress={handleAccept}
          disabled={busy}
        >
          {accepting
            ? <ActivityIndicator size="small" color={palette.mainOn} />
            : <UserCheck size={19} strokeWidth={2.3} color={palette.mainOn} />
          }
          <Text style={rc.btnAcceptText}>Accept</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Decline" accessibilityState={{ busy: declining }}
          style={({ pressed }) => [rc.btn, rc.btnDecline, busy && rc.btnOff, pressed && pressedLook]}
          onPress={handleDecline}
          disabled={busy}
        >
          {declining
            ? <ActivityIndicator size="small" color={palette.recvText} />
            : <UserMinus size={19} strokeWidth={2.3} color={palette.recvText} />
          }
          <Text style={rc.btnDeclineText}>Decline</Text>
        </Pressable>
      </View>}

      {/* Secondary actions: Block + Report */}
      <View style={rc.secondaryRow}>
        <Pressable accessibilityRole="button" style={({ pressed }) => [rc.secondaryBtn, pressed && pressedLook]} onPress={handleBlock} disabled={busy}>
          <ShieldOff size={17} strokeWidth={2.2} color={palette.mute} />
          <Text style={rc.secondaryBtnText}>Block</Text>
        </Pressable>
        <Pressable accessibilityRole="button" style={({ pressed }) => [rc.secondaryBtn, pressed && pressedLook]} onPress={handleReport} disabled={busy}>
          <Flag size={17} strokeWidth={2.2} color={palette.mute} />
          <Text style={rc.secondaryBtnText}>Report</Text>
        </Pressable>
      </View>
    </View>
  );
}

// census T123/T124: the scheme's colours. Accept and a verified origin are
// ordinary emphasis (ink); Report keeps the colour of what cannot be undone.
const makeRequestStyles = (p: TelegraphPalette) => {
  const look = makeSheetLook(p);
  const { maxHeight: _notHere, ...tall } = look.sheet; // the note's sheet scrolls as a whole, so nothing cuts it off
  return StyleSheet.create({
    reportOverlay: look.overlay,
    reportSheet: { ...tall, paddingBottom: 30 },
    reportHandle: look.handle,
    reportTitle: { ...say.sheet, color: p.recvText, marginBottom: 6 },
    reportSub: look.intro,
    reportDetailInput: { ...look.field, minHeight: 96, textAlignVertical: 'top' },
    reportBtn: { ...look.main, marginTop: 14, backgroundColor: p.danger },
    reportBtnDisabled: look.mainOff,
    reportBtnLabel: { ...look.mainText, color: p.scheme === 'dark' ? p.surface : '#FFFFFF' },
    reportBackBtn: { ...look.quiet, marginTop: 4 },
    reportBackLabel: look.quietText,
    /** One request, on one soft panel: who, why, what they wrote, and the two answers. */
    card: { marginHorizontal: 16, marginTop: 12, padding: 18, gap: 14, backgroundColor: p.soft, borderRadius: corner.card },
    headerRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    // Sizing/shape come from <Avatar size>; this carries layout only.
    avatarBox: { flexShrink: 0 },
    who: { flex: 1, minWidth: 0 },
    safetyBar: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginHorizontal: 20, marginTop: 6, marginBottom: 6 },
    safetyText: { ...say.body, color: p.recvText, flex: 1 },
    name: { ...say.name, fontSize: 18, lineHeight: 23, color: p.recvText },
    handle: { ...say.small, fontSize: 14, lineHeight: 19, color: p.mute },
    time: { ...say.small, color: p.mute },
    metaRow: { flexDirection: 'row', gap: 6, flexWrap: 'wrap' },
    // §22: two different claims, two different weights. The verified one is solid ink because it is a fact the server
    // checked; the claimed one is a plain quiet sentence because it is somebody's word.
    originVerified: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 13, paddingVertical: 7, borderRadius: 18, backgroundColor: p.main },
    originVerifiedText: { ...say.button, fontSize: 14, lineHeight: 18, color: p.mainOn, flexShrink: 1 },
    originClaimed: { alignSelf: 'stretch' },
    originClaimedText: { ...say.body, color: p.mute },
    metaChip: { ...say.small, fontWeight: '600', color: p.recvText, backgroundColor: p.surfaceRaised, paddingHorizontal: 11, paddingVertical: 5, borderRadius: 14, overflow: 'hidden' },
    preview: { ...say.words, color: p.recvText },
    previewEmpty: { ...say.body, color: p.mute },
    primaryRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    btn: { flexGrow: 1, flexBasis: 116, minHeight: 50, borderRadius: 25, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 12 },
    btnOff: { opacity: 0.55 },
    btnAccept: { backgroundColor: p.main },
    btnAcceptText: { ...say.button, fontSize: 16, lineHeight: 20, color: p.mainOn, flexShrink: 1 },
    btnDecline: { backgroundColor: p.surfaceRaised },
    btnDeclineText: { ...say.button, fontSize: 16, lineHeight: 20, color: p.recvText, flexShrink: 1 },
    secondaryRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', columnGap: 12, marginTop: -4, marginBottom: -8 },
    secondaryBtn: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 12, borderRadius: 22 },
    secondaryBtnText: { ...say.button, color: p.mute },
  });
};

/** Reports the person of a request. `current`: the page is still the same reader's, on the same list. */
async function reportSender(senderId: string, current: () => boolean, reason: ReportReason, detail = '', answered?: (sent: boolean) => void): Promise<void> {
  if (!current()) return;
  const trimmed = detail.trim();
  const res = await reportContent({
    target_type: 'user',
    target_id: senderId,
    reason_code: reason,
    ...(trimmed ? { reason_detail: trimmed } : {}),
  }).catch(() => ({ ok: false as const, error: undefined as string | undefined }));
  if (!current()) return;
  answered?.(res.ok);
  if (res.ok) showAlert('Report submitted', 'Thank you. Our team will review this request.');
  else showAlert('There was a problem', errorCopy(res.error, 'Could not submit report'));
}

/** The note of a "Something else" report. It belongs to the page, so that what is written stays when the request is taken back. */
function ReportNoteSheet({ senderId, current, onClose }: { senderId: string; current: () => boolean; onClose: () => void }) {
  const { palette, styles: rc } = useTelegraphTheme(makeRequestStyles);
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  async function submit() {
    setSending(true);
    await reportSender(senderId, current, 'other', note, (sent) => { setSending(false); if (sent) onClose(); });
  }
  return (
    <Modal visible animationType="slide" transparent onRequestClose={onClose}><KeyboardSafeView contentContainerStyle={{ flexGrow: 1 }} scrollViewProps={{ bounces: false }}>
      <DraftDismiss accessible={false} style={rc.reportOverlay} onPress={onClose} />
      <View style={rc.reportSheet}>
        <View style={rc.reportHandle} />
        <Text style={rc.reportTitle} accessibilityRole="header">Report this person</Text>
        <Text style={rc.reportSub}>Add a note so our team has more context.</Text>
        <DraftInput
          style={rc.reportDetailInput}
          value={note}
          onChangeText={setNote}
          placeholder="Tell us more (optional)" accessibilityLabel="Tell us more (optional)"
          placeholderTextColor={palette.mute}
          multiline
          maxLength={500}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Submit Report"
          accessibilityState={{ busy: Boolean(sending) }}
          style={({ pressed }) => [rc.reportBtn, sending && rc.reportBtnDisabled, pressed && pressedLook]}
          onPress={() => void submit()}
          disabled={sending}
        >
          {sending
            ? <ActivityIndicator size="small" color={rc.reportBtnLabel.color} />
            : <Text style={rc.reportBtnLabel}>Submit Report</Text>}
        </Pressable>
        <DraftDismiss accessibilityRole="button" style={rc.reportBackBtn} onPress={onClose}>
          <Text style={rc.reportBackLabel}>Cancel</Text>
        </DraftDismiss>
      </View>
    </KeyboardSafeView></Modal>
  );
}

// ── Requests pane ─────────────────────────────────────────────────────────────

function RequestsPane({
  requests,
  isCurrent,
  error,
  retry,
  loading,
  onAccept,
  onDecline,
  listHeader,
  bottomInset,
}: {
  requests: MessageRequest[];
  isCurrent: () => boolean;
  error: string | null;
  retry: () => void;
  loading: boolean;
  onAccept: (requestId: string) => Promise<{ ok: boolean; reason?: string; data: { status: string; threadId: string; alreadyAccepted?: boolean } | null }>;
  onDecline: (requestId: string) => Promise<{ ok: boolean; reason?: string; data: { status: string } | null }>;
  listHeader?: React.ReactElement;
  bottomInset: number;
}) {
  const { palette, styles: s } = useTelegraphTheme(makeStyles); const rc = useTelegraphStyles(makeRequestStyles);
  const active = React.useRef(true);
  useFocusEffect(useCallback(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []));
  const current = useCallback(() => active.current && isCurrent(), [isCurrent]);
  const [noteAbout, setNoteAbout] = useState<{ senderId: string; current: () => boolean } | null>(null);
  // Dedup by requestId in case the API returns duplicates
  const seen = new Set<string>();
  const uniqueRequests = loading || error ? [] : requests.filter((r) => {
    if (seen.has(r.requestId)) return false;
    seen.add(r.requestId);
    return true;
  });

  return (
    <>
      <FlatList keyboardShouldPersistTaps="handled"
        data={uniqueRequests}
        keyExtractor={(item) => item.requestId}
        style={aboveTheBar(bottomInset)} contentContainerStyle={{ paddingBottom: bottomInset }}
        ListHeaderComponent={
          <>
            {listHeader}
            <View style={rc.safetyBar}>
              <Shield size={20} strokeWidth={2.2} color={palette.recvText} />
              <Text style={rc.safetyText}>
                These people aren't in your circles yet. They won't know you've seen their request until you accept.
              </Text>
            </View>
          </>
        }
        ListEmptyComponent={
          loading ? (
            <View style={s.center}>
              <ActivityIndicator accessible color={palette.recvText} accessibilityLabel="Loading requests" />
            </View>
          ) : error ? (
            <View style={s.emptyWrap}>
              <Text accessibilityRole="alert" style={s.emptyBody}>{error}</Text>
              <Pressable accessibilityRole="button" onPress={retry} style={({ pressed }) => [s.emptyBtn, s.mainBtn, pressed && s.pressed]}>
                <Text style={[s.emptyBtnText, s.mainBtnText]}>Retry requests</Text>
              </Pressable>
            </View>
          ) : (
            <View style={s.emptyWrap}>
              <Text style={s.emptyTitle}>No pending requests</Text>
              <Text style={s.emptyBody}>
                Message requests from people you don't know yet will appear here.
              </Text>
            </View>
          )
        }
        renderItem={({ item }) => (
          <RequestCard
            request={item}
            current={current}
            onReportNote={(senderId) => setNoteAbout({ senderId, current })}
            onAccept={async () => {
              const res = await onAccept(item.requestId);
              if (!active.current || !isCurrent()) return;
              if (isNoLongerAvailable(res)) { showAlert(NO_LONGER_AVAILABLE_TITLE, 'This message request is no longer available.'); return; }
              if (wasAlreadyAccepted(res) || res.data?.alreadyAccepted) showAlert(ALREADY_ACCEPTED_TITLE, 'You had already accepted this request.');
              if (!res.ok || !res.data?.threadId) {
                if (!wasAlreadyAccepted(res)) showAlert('Acceptance not confirmed', 'Check the latest requests and conversations before trying again.');
                return;
              }
              if (res.data.threadId) {
                const name = item.sender ? primaryIdentityText({ name: item.sender.name, handle: item.sender.handle }) : 'Chat';
                const params = new URLSearchParams({
                  title: name,
                  threadType: 'direct',
                });
                if (item.sender?.id) params.set('otherUserId', item.sender.id);
                router.push(`/messages/${res.data.threadId}?${params.toString()}`);
              }
            }}
            onDecline={async (afterBlock) => {
              const res = await onDecline(item.requestId);
              if (res.ok || !active.current || !isCurrent()) return;
              if (wasAlreadyAccepted(res)) { if (!afterBlock) showAlert(ALREADY_ACCEPTED_TITLE, 'You had already accepted this request, so it can no longer be declined.'); } else if (isNoLongerAvailable(res)) { if (!afterBlock) showAlert(NO_LONGER_AVAILABLE_TITLE, 'This message request is no longer available.'); } else showAlert('Decline not confirmed', 'Check the latest requests before trying again.');
            }}
          />
        )}
      />
      {noteAbout?.current === current ? <ReportNoteSheet senderId={noteAbout.senderId} current={current} onClose={() => setNoteAbout(null)} /> : null}
    </>
  );
}

// census T123/T124: the scheme's colours. Telegraph's own mark, unread counts,
// filter badges and the AI chip are ordinary emphasis — operational teal, not
// the vermilion §11.1 reserves for safety and urgent change.
const makeStyles = (p: TelegraphPalette) => StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl },

  header: { paddingHorizontal: 20, paddingTop: 10, paddingBottom: 4 },
  headerBar: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 },
  composeBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  brandName: { flexShrink: 1 },

  searchWrap: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 16, marginBottom: 12, backgroundColor: p.haze, borderRadius: 26, paddingHorizontal: 18, minHeight: 52 },
  searchIcon: { marginRight: space.sm },
  messageSearchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginHorizontal: 16, marginBottom: 12, minHeight: 52, paddingHorizontal: 20, paddingVertical: 13, borderRadius: 22, backgroundColor: p.haze },
  messageSearchText: { ...voice.button, color: p.recvText, flexShrink: 1 },
  messageSearchModal: { flex: 1, backgroundColor: p.surface },
  searchInput: { flex: 1, minHeight: 52, ...t.body, fontSize: 17, lineHeight: undefined, color: p.recvText },

  chipsScroll: { flexGrow: 0, marginBottom: 12 },
  chipsRow: { paddingHorizontal: 16, gap: 8 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 44, paddingHorizontal: 17, paddingVertical: 9, borderRadius: 22, backgroundColor: p.haze },
  // The active chip inverts the surface: ink on light, light on dark.
  chipActive: { backgroundColor: p.recvText },
  chipText: { ...voice.button, fontSize: 15, color: p.recvText },
  chipTextActive: { color: p.surface },
  chipBadge: { minWidth: 22, borderRadius: 11, paddingHorizontal: 6, paddingVertical: 2, backgroundColor: p.operational, alignItems: 'center', justifyContent: 'center' },
  chipBadgeActive: { backgroundColor: p.mainOn },
  chipBadgeTextActive: { color: p.main },
  chipBadgeText: { fontSize: 12, lineHeight: 17, fontWeight: '800', color: p.operationalOn },

  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.xl,
    paddingVertical: space.md,
  },
  rowPressed: { opacity: 0.6 },

  // Sizing/shape come from <Avatar size>; this carries layout only.
  ringBox: { margin: -4.5, flexShrink: 0 }, // the ring's own 2.5 + 2, so ringed and plain avatars line up
  avatarBox: { flexShrink: 0 },
  tripPhoto: { width: avatar.s56, height: avatar.s56, borderRadius: 17, flexShrink: 0 },
  // The loading skeleton has no Avatar to size it, so it keeps its own.
  avatarSkeleton: { width: avatar.s56, height: avatar.s56, borderRadius: avatar.s56 / 2, backgroundColor: p.haze, flexShrink: 0 },
  skeletonBar: { backgroundColor: p.haze, borderRadius: 6 },
  groupAvatar: { borderRadius: 14, alignItems: 'center', justifyContent: 'center' },

  nameRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  nameLeft: { flexDirection: 'row', alignItems: 'center', flex: 1, gap: 5, flexShrink: 1 },
  nameMeta: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 },
  name: { ...t.bodyStrong, color: p.recvText, flexShrink: 1, fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35 },
  nameBold: { fontWeight: '800' },
  time: { ...t.small, color: p.mute, fontSize: 13, lineHeight: 18 },

  typeBadge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10, backgroundColor: p.haze },
  typeBadgeText: { fontSize: 12, lineHeight: 16, fontWeight: '600', color: p.recvText },

  unreadBubble: {
    minWidth: 24,
    minHeight: 24,
    borderRadius: 12,
    backgroundColor: p.recvText,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 7,
  },
  unreadText: { fontSize: 13, lineHeight: 18, fontWeight: '800', color: p.surface },

  // §19's "needs action" is deliberately NOT the unread colour: an unread
  // message is something to read, and this is something to answer. Same row,
  // different claim — an ink outline, not the teal fill. Not vermilion either:
  // §11.1 keeps that for safety and urgent change, and an answer owed is neither.
  needsActionTag: {
    alignSelf: 'flex-start',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: p.recvText,
  },
  needsActionText: { fontSize: 12, lineHeight: 16, fontWeight: '700', color: p.recvText },

  preview: { ...t.small, color: p.mute, flex: 1, fontSize: 15, lineHeight: 20 },
  previewBold: { color: p.recvText, fontWeight: '600' },

  aiBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 10,
    backgroundColor: p.operational,
  },
  aiBadgeText: { fontSize: 12, lineHeight: 16, fontWeight: '700', color: p.operationalOn },

  cityTag: {
    alignSelf: 'flex-start',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 10,
    backgroundColor: p.haze,
    marginTop: 1,
  },
  cityTagText: { fontSize: 12, lineHeight: 16, color: p.recvText, fontWeight: '600' },

  sep: { height: 1, backgroundColor: p.haze, marginHorizontal: space.xl, opacity: 0.5 },

  sectionDivider: { paddingHorizontal: 20, paddingTop: 26, paddingBottom: 6 },
  sectionDividerText: { ...voice.card, color: p.recvText },

  requestsRowIcon: {
    width: avatar.s56, height: avatar.s56,
    borderRadius: avatar.s56 / 2,
    backgroundColor: p.haze,
    alignItems: 'center',
    justifyContent: 'center',
  },

  emptyWrap: { flex: 1, width: '100%', maxWidth: 520, alignSelf: 'center', alignItems: 'flex-start', justifyContent: 'center', paddingHorizontal: 24, paddingVertical: 30, gap: 12 },
  emptyIcon: { width: 78, height: 56, alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  emptyTitle: { ...displayText(33), lineHeight: 36, color: p.recvText },
  emptyBody: { ...t.body, color: p.mute, fontSize: 17, lineHeight: 25 }, failedText: { ...say.body, color: p.danger, marginHorizontal: 20, marginBottom: 12 },
  emptyActions: { gap: 10, marginTop: 14, width: '100%' },
  emptyBtn: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingHorizontal: 24, paddingVertical: 15, borderRadius: 28, backgroundColor: p.haze },
  emptyBtnText: { ...voice.button, color: p.recvText, flexShrink: 1 },
  // The one action to take first inverts the surface, like the filter that is on.
  mainBtn: { backgroundColor: p.recvText },
  mainBtnText: { color: p.surface },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  nearby: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginHorizontal: 16, marginTop: 6, marginBottom: 12, minHeight: 56, paddingHorizontal: 20, paddingVertical: 14, borderRadius: 22, backgroundColor: p.haze },
  nearbyText: { ...voice.button, color: p.recvText, flexShrink: 1 },
});

/** Before signing in. The photograph brings its own shade, so the panel is the same in the light and in the dark scheme. */
function SignedOut() {
  return (
    <CityPhoto scene="friends" shade="foot" width={900} height={1000} style={signedOut.panel}>
      <Text accessibilityRole="header" style={signedOut.title}>Sign in to view your messages.</Text>
      <Pressable accessibilityRole="button" onPress={() => router.push('/(auth)/sign-in' as any)}
        style={({ pressed }) => [signedOut.button, pressed && signedOut.pressed]}>
        <Text style={signedOut.buttonText}>Sign in</Text>
        <ArrowRight size={19} strokeWidth={2.4} color={brand.ink} />
      </Pressable>
    </CityPhoto>
  );
}

const signedOut = StyleSheet.create({
  panel: { marginHorizontal: 16, marginTop: 6, minHeight: 440, justifyContent: 'flex-end', alignItems: 'flex-start', gap: 18, padding: 22, paddingTop: 160, borderRadius: corner.card },
  title: { ...displayText(38), lineHeight: 40, color: brand.paper },
  button: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 54, borderRadius: 27, paddingHorizontal: 26, paddingVertical: 14, backgroundColor: brand.paper },
  buttonText: { ...voice.button, color: brand.ink, flexShrink: 1 },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
});

/** What a chat of several people is called while it has no title of its own. */
function untitledChat(threadType: ThreadSummary['threadType']): string {
  return threadType === 'trip' ? 'Trip Chat' : threadType === 'circle' ? 'Circle chat' : 'Group chat';
}
