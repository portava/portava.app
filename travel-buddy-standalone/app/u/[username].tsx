import React, { useState, useEffect, useCallback, useLayoutEffect, useRef } from 'react';
import {
  View, Text, ScrollView, Pressable, ActivityIndicator, StyleSheet,
  Alert, Platform, Animated, RefreshControl,
} from 'react-native'; import { Modal, DraftInput, DraftDismiss } from '../../src/components/ui/Modal.tsx';
import PassportDocumentScreen from '../passport/[username]';
import { Redirect, useLocalSearchParams, useFocusEffect, router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { KeyboardSafeView } from '../../src/components/ui/KeyboardSafeView';
import {
  ArrowRight, Lock, UserCheck, UserPlus, Clock,
  MessageCircle, X, MoreHorizontal, Ban, Star,
  Bookmark, BookmarkCheck, BellOff, Bell, Flag, PartyPopper, Plane, Trophy,
} from 'lucide-react-native';
import { usePublicPassport } from '../../src/hooks/usePublicPassport';
import { useFollow } from '../../src/hooks/useFollow';
import type { PrivateProfilePreview } from '../../src/components/privacy/PrivateProfileWall';
import { useHighlightRingState, viewedHighlightIds } from '../../src/hooks/useHighlightRingState';
import { useFriendStatus } from '../../src/hooks/useFriends';
import { useMessagePermission } from '../../src/hooks/useMessaging';
import { usePassportProjection } from '../../src/hooks/usePassportProjection.ts'; import { useProjectionKeptFresh } from '../../src/hooks/useProjectionKeptFresh.ts'; import { readsPageAgain, type PassportNo } from '../../src/services/passportProjectionAsk.ts'; import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts'; import { useUnderShareSheet } from '../../src/hooks/useUnderShareSheet.ts'; import { useAccountKey } from '../../src/hooks/useAccountKey.ts';
import { openDirectThread } from '../../src/services/messaging'; import { chatNotOpened } from '../../src/features/telegraph/sharing/chatNotOpened.ts';
import { useSession } from '../../src/context/SessionContext';
import { PassportHero } from '../../src/components/PassportHero';
import { HighlightViewer } from '../../src/components/HighlightViewer';
import { PostcardsTab } from '../../src/components/PostcardsTab';
import { StampsTab } from '../../src/components/StampsTab';
import { StampButton } from '../../src/components/stamps/StampButton';
import { AboutTab } from '../../src/components/AboutTab';
import { MapTab } from '../../src/components/MapTab'; import { MapSentinelView } from '../../src/components/passport/TravelMapParts.tsx';
import { ProfileActivityTab } from '../../src/components/profile/ProfileActivityTab';
import { getProfileByHandle, removeFriend } from '../../src/services/friends'; import { emitFriendsChanged } from '../../src/lib/friendEvents.ts'; import { noteAccessReduced } from '../../src/services/accessRevocation.ts'; import { bumpSocialVersion } from '../../src/hooks/useSocialVersion.ts';
import { UuidHandleRedirect, isUuidParam } from '../../src/components/profile/UuidHandleRedirect';
import { followUser } from '../../src/services/follows';
import { blockUser, getBlockStatus, unblockUser } from '../../src/services/blocks';
import { muteUser, unmuteUser, getMuteStatus } from '../../src/services/mutes'; import { forThisAccount } from '../../src/services/forThisAccount.ts';
import { saveProfile, unsaveProfile, getSaveStatus } from '../../src/services/saves';
import { useMenuFocusReturn } from '../../src/hooks/useMenuFocusReturn.ts';
import { ReportSheet } from '../../src/components/ReportSheet';
import { HostReviewsSummary } from '../../src/components/profile/HostReviewsSummary';
import { getPublicShowcase, type ShowcaseStamp } from '../../src/services/stampShowcase';
import { getBuddyProfileByUserId, type BuddyProfile } from '../../src/services/rentABuddy';
import type { PublicProfile } from '../../src/types/models';
import { avatar } from '../../src/theme/tokens';
import { brand, corner, voice } from '../../src/theme/brand.ts';
import { PROFILE_NOT_FOUND_TITLE, PROFILE_NOT_FOUND_SUB } from '../../src/constants/profileScreenCopy';
import { resolveDisplayName, truncateDisplayName } from '../../src/utils/identity';
import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../../src/hooks/useNavBarCollapse';
import { useMilestoneCelebration } from '../../src/hooks/useMilestoneCelebration';
import { TenKStampsBadge } from '../../src/components/TenKStampsBadge';
import { closeThenRun } from '../../src/lib/deferredNavigate';
import { errorCopy } from '../../src/lib/errorCopy';
import { PassportScrollView } from '../../src/components/passport/PassportScrollView.tsx';
import { COVER_LAP, PASSPORT_COVER, PassportCover } from '../../src/components/passport/PassportCover.tsx';
import { PassportSealedPage, PassportViewerBar } from '../../src/components/passport/PassportViewerPages.tsx';
import { PassportWaitingPage } from '../../src/components/passport/PassportWaitingPage.tsx';
import { AboutWords } from '../../src/components/profile/AboutFacts.tsx'; import { interestWord } from '../../src/components/profile/interestLabels.ts';
import { CircleSection } from '../../src/components/profile/CircleSection.tsx';
import { ProfileClosedPage } from '../../src/components/profile/ProfileClosedPage.tsx';
import { ProfileStats } from '../../src/components/profile/ProfileStats.tsx'; import { webState } from '../../src/lib/spokenOnWeb'; import { READ_ANSWER_MS, answerWithin } from '../../src/lib/answerWithin.ts';
type Tab = 'postcards' | 'activity' | 'stamps' | 'map' | 'about';
const TABS: { key: Tab; label: string }[] = [
  { key: 'postcards', label: 'Postcards' },
  // TM-social PLAT-F14 — posts / trips / events / circles from /users/:username/*
  { key: 'activity',  label: 'Activity' },
  { key: 'stamps',    label: 'Stamps' },
  { key: 'map',       label: 'Map' },
  { key: 'about',     label: 'About' },
];

interface SocialProfile {
  id: string;
  handle: string | null;
  name: string | null;
  openToMeet: boolean;
  isPrivate: boolean;
  isOwnProfile: boolean;
  spokenLanguages: string[];
  travelStyles: string[];
  travelPace: string | null;
  budgetStyle: string | null;
  travelGroupStyle: string[];
  lookingFor: string[];
  availabilityTags: string[];
  planningStyle: string | null;
  comfortLevel: string | null;
  reason: string | null;
}

// ── Friend action button ─────────────────────────────────────────────────────

function FriendButton({ userId, isOwn }: { userId: string; isOwn: boolean }) {
  const { status, loading, error, reload, send, accept, decline, cancel, remove } = useFriendStatus(isOwn ? null : userId);
  const [busy, setBusy] = useState(false); const here = useStillHere();

  if (isOwn || !userId) return null;

  async function run(action: () => Promise<any>) {
    if (busy) return;
    setBusy(true);
    try {
      const res = await action(); if (!here()) return; // sent, and the page has begun again meanwhile: it asks how the two stand now
      if (!res?.ok) Alert.alert('Could not update friendship', errorCopy(res?.message, 'Please try again.'));
      else if ((res.data as any)?.autoAccepted) Alert.alert("You're now friends", 'They had already sent you a request, so you are now connected.');
    } catch { Alert.alert('Could not update friendship', 'Please try again.'); }
    finally { setBusy(false); }
  }

  if (loading) {
    return <View style={[st.actionBtn, st.wholeLine]}><ActivityIndicator accessible size="small" color={brand.ink} accessibilityLabel="Loading friendship status" /></View>;
  }
  if (error) return <Pressable style={({ pressed }) => [st.actionBtn, st.wholeLine, st.paperBtn, pressed && st.pressed]} accessibilityRole="button" onPress={() => { void reload(); }}><Text style={st.btnText}>Retry friendship status</Text></Pressable>;

  if (status === 'friends') {
    return (
      <Pressable
        style={({ pressed }) => [st.actionBtn, st.wholeLine, st.paperBtn, pressed && st.pressed]}
        accessibilityRole="button" accessibilityLabel="Friends" accessibilityState={{ disabled: busy, busy }}
        disabled={busy}
        onPress={() => {
          Alert.alert(
            'Remove friend',
            'Are you sure you want to unfriend this person?',
            [
              { text: 'Cancel', style: 'cancel' },
              {
                text: 'Unfriend',
                style: 'destructive',
                onPress: forThisAccount(() => (here() ? run(remove) : unfriendAfterAll(userId))),
              },
            ],
          );
        }}
      >
        {busy ? <ActivityIndicator size="small" color={brand.ink} /> : <UserCheck size={20} strokeWidth={2.2} color={brand.ink} />}
        <Text style={st.btnText}>Friends</Text>
      </Pressable>
    );
  }

  if (status === 'outgoing_pending') {
    return (
      <Pressable style={({ pressed }) => [st.actionBtn, st.wholeLine, st.paperBtn, pressed && st.pressed]} accessibilityRole="button" accessibilityLabel="Friend request sent. Cancel request" accessibilityState={{ disabled: busy, busy }} onPress={() => run(cancel)} disabled={busy}>
        <Clock size={20} strokeWidth={2.2} color={brand.ink} />
        <Text style={st.btnText}>{busy ? 'Cancelling…' : 'Friend Request Sent'}</Text>
      </Pressable>
    );
  }

  if (status === 'incoming_pending') {
    return (
      <View style={st.incomingRow}>
        <Text style={st.incomingWords}>Sent you a friend request</Text>
        <Pressable style={({ pressed }) => [st.actionBtn, st.besideBtn, st.inkBtn, pressed && st.pressed]} accessibilityRole="button" accessibilityLabel="Accept" accessibilityState={{ disabled: busy, busy }} onPress={() => run(accept)} disabled={busy}>
          <Text style={[st.btnText, st.onInk]}>{busy ? '…' : 'Accept'}</Text>
        </Pressable>
        <Pressable style={({ pressed }) => [st.actionBtn, st.besideBtn, st.paperBtn, pressed && st.pressed]} accessibilityRole="button" accessibilityLabel="Decline" accessibilityState={{ disabled: busy, busy }} onPress={() => run(decline)} disabled={busy}>
          <Text style={st.btnText}>{busy ? '…' : 'Decline'}</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={st.wholeLine}>
      <Pressable style={({ pressed }) => [st.actionBtn, st.paperBtn, pressed && st.pressed]} accessibilityRole="button" accessibilityLabel={busy ? 'Sending…' : 'Send Friend Request'} accessibilityState={{ disabled: busy, busy }} onPress={() => run(send)} disabled={busy}>
        <UserPlus size={20} strokeWidth={2.2} color={brand.ink} />
        <Text style={st.btnText}>{busy ? 'Sending…' : 'Send Friend Request'}</Text>
      </Pressable>
      <Text style={st.difference}>Following gets their updates. Friendship requires acceptance.</Text>
    </View>
  );
}

// ── Message button ───────────────────────────────────────────────────────────

function MessageButton({ userId, isOwn }: { userId: string; isOwn: boolean }) {
  const { verdict, loading, send, isCurrent, error, reload } = useMessagePermission(isOwn ? null : userId);
  const [showComposer, setShowComposer] = useState(false);
  const [previewText, setPreviewText] = useState(''); const dropRequest = () => { setShowComposer(false); setPreviewText(''); };
  const [busy, setBusy] = useState(false);
  const [opening, setOpening] = useState(false);
  const [sent, setSent] = useState(false);

  if (isOwn || !userId) return null;
  if (loading) return null;
  if (error) return <Pressable accessibilityRole="button" style={({ pressed }) => [st.actionBtn, st.besideBtn, st.paperBtn, pressed && st.pressed]} onPress={reload}>
    <Text style={st.btnText}>Retry message access</Text>
  </Pressable>;

  if (verdict === 'denied') {
    return (
      <View style={[st.actionBtn, st.besideBtn, st.stillBtn]}>
        <MessageCircle size={20} strokeWidth={2.2} color={brand.secondary} />
        <Text style={[st.btnText, st.quietWords]}>Not accepting messages</Text>
      </View>
    );
  }

  if (verdict === 'allowed') {
    return (
      <Pressable accessibilityRole="button" accessibilityLabel="Message" accessibilityState={{ busy: opening }}
        style={({ pressed }) => [st.actionBtn, st.besideBtn, st.paperBtn, opening && { opacity: 0.65 }, pressed && st.pressed]}
        disabled={opening}
        onPress={async () => {
          if (!isCurrent()) return;
          setOpening(true);
          const res = await openDirectThread(userId);
          if (!isCurrent()) return;
          setOpening(false);
          if (res.ok && res.data?.threadId) {
            router.push(`/messages/${res.data.threadId}?threadType=direct&otherUserId=${encodeURIComponent(userId)}` as any);
          } else {
            Alert.alert("Couldn't start conversation", chatNotOpened(res));
          }
        }}
      >
        {opening
          ? <ActivityIndicator size="small" color={brand.ink} />
          : <MessageCircle size={20} strokeWidth={2.2} color={brand.ink} />
        }
        <Text style={st.btnText}>Message</Text>
      </Pressable>
    );
  }

  if (verdict === 'requires_request') {
    if (sent) {
      return (
        <View style={[st.actionBtn, st.besideBtn, st.stillBtn]}>
          <MessageCircle size={20} strokeWidth={2.2} color={brand.ink} />
          <Text style={st.btnText}>Request sent</Text>
        </View>
      );
    }

    return (
      <>
        <Pressable accessibilityRole="button" style={({ pressed }) => [st.actionBtn, st.besideBtn, st.paperBtn, pressed && st.pressed]} onPress={() => setShowComposer(true)}>
          <MessageCircle size={20} strokeWidth={2.2} color={brand.ink} />
          <Text style={st.btnText}>Message</Text>
        </Pressable>

        <Modal visible={showComposer} transparent animationType="slide" onRequestClose={dropRequest}>
          <KeyboardSafeView style={st.modalOverlay} contentContainerStyle={{ flexGrow: 1, justifyContent: 'flex-end' }} scrollViewProps={{ bounces: false }}>
            <View style={st.modalCard}>
              <View style={st.modalHeader}>
                <Text style={st.modalTitle}>Send a message request</Text>
                <DraftDismiss accessibilityRole="button" accessibilityLabel="Close message request" onPress={dropRequest} hitSlop={8} style={st.modalClose}>
                  <X size={24} strokeWidth={2.3} color={brand.ink} />
                </DraftDismiss>
              </View>
              <DraftInput
                style={st.composerInput}
                placeholder="Introduce yourself… (optional)" accessibilityLabel="Message request (optional)"
                placeholderTextColor={brand.secondary}
                value={previewText}
                onChangeText={setPreviewText}
                maxLength={280}
                multiline
                numberOfLines={3}
              />
              <Pressable accessibilityRole="button"
                style={({ pressed }) => [st.actionBtn, st.orangeBtn, pressed && st.pressed]}
                accessibilityLabel="Send Request" accessibilityState={{ disabled: busy, busy }}
                disabled={busy}
                onPress={async () => {
                  setBusy(true);
                  const res = await send(previewText.trim() || undefined);
                  if (!isCurrent()) return;
                  setBusy(false);
                  if (res.ok) {
                    setSent(true);
                    setShowComposer(false);
                  } else {
                    Alert.alert('There was a problem', errorCopy(res.message, 'Could not send request'));
                  }
                }}
              >
                <Text style={st.btnText}>
                  {busy ? 'Sending…' : 'Send Request'}
                </Text>
              </Pressable>
            </View>
          </KeyboardSafeView>
        </Modal>
      </>
    );
  }

  return null;
}

// ── Kebab / action menu ───────────────────────────────────────────────────────

function KebabMenu({
  userId, name, handle, onBlocked, onReport,
}: { userId: string; name: string | null; handle: string | null; onBlocked: () => void; onReport: (userId: string, name: string) => void }) {
  const [open, setOpen] = useState(false);
  const insets = useSafeAreaInsets();
  const menuFocus = useMenuFocusReturn(open);
  const dismissMenu = () => { menuFocus.request(); setOpen(false); };
  const [blocking, setBlocking] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [isSaved, setIsSaved] = useState(false);
  const [statusLoading, setStatusLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);


  const displayName = truncateDisplayName(resolveDisplayName({ name, handle }));

  useEffect(() => {
    if (!open) return;
    setStatusLoading(true);
    Promise.all([getMuteStatus(userId), getSaveStatus(userId)])
      .then(([muteRes, saveRes]) => {
        if (muteRes.ok && muteRes.data) setIsMuted(muteRes.data.muted);
        if (saveRes.ok && saveRes.data) setIsSaved(saveRes.data.isSaved);
      })
      .catch(() => {})
      .finally(() => setStatusLoading(false));
  }, [open, userId]);

  function handleBlock() {
    setOpen(false);
    Alert.alert(
      'Block user',
      `Block ${displayName}? They won't be able to message you, follow you, or see your profile. You can unblock them any time in Settings.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Block',
          style: 'destructive',
          onPress: forThisAccount(async () => {
            setBlocking(true);
            const res = await blockUser(userId);
            setBlocking(false);
            if (res.ok) {
              onBlocked();
            } else {
              Alert.alert('There was a problem', errorCopy(res.error, 'Could not block user'));
            }
          }),
        },
      ],
    );
  }

  async function handleMuteToggle() {
    setOpen(false);
    setBusy('mute');
    const wasMuted = isMuted;
    setIsMuted(!wasMuted);
    const res = wasMuted ? await unmuteUser(userId) : await muteUser(userId);
    setBusy(null);
    if (!res.ok) {
      setIsMuted(wasMuted);
      Alert.alert('There was a problem', errorCopy(res.error, `Could not ${wasMuted ? 'unmute' : 'mute'} user`));
    }
  }

  async function handleSaveToggle() {
    setOpen(false);
    setBusy('save');
    const wasSaved = isSaved;
    setIsSaved(!wasSaved);
    const res = wasSaved ? await unsaveProfile(userId) : await saveProfile(userId);
    setBusy(null);
    if (!res.ok) {
      setIsSaved(wasSaved);
      Alert.alert('There was a problem', errorCopy(res.error, `Could not ${wasSaved ? 'unsave' : 'save'} profile`));
    }
  }

  function handleReport() {
    closeThenRun(() => setOpen(false), () => onReport(userId, displayName));
  }

  return (
    <>
      <Pressable ref={menuFocus.opener} accessibilityRole="button" accessibilityLabel="More options"
        accessibilityState={{ expanded: open, busy: blocking }} {...webState({ expanded: open, busy: blocking })}
        hitSlop={4} onPress={() => setOpen(true)} style={({ pressed }) => [st.moreBtn, pressed && st.pressed]} disabled={blocking}>
        {blocking
          ? <ActivityIndicator size="small" color={brand.paper} />
          : <MoreHorizontal size={25} strokeWidth={2.3} color={brand.paper} />}
      </Pressable>

      {/* Dropdown menu */}
      <Modal visible={open} transparent animationType="fade" onRequestClose={dismissMenu} onDismiss={menuFocus.onDismiss}>
        <View style={[st.menuOverlay, { paddingTop: insets.top + 54 }]} accessibilityViewIsModal onAccessibilityEscape={dismissMenu}>
          <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel="Close profile menu" onPress={dismissMenu} onAccessibilityTap={dismissMenu} />
          <View style={st.menuCard}>
            <Pressable
              style={({ pressed }) => [st.menuItem, pressed && st.menuItemPressed]}
              accessibilityRole="button" accessibilityLabel={isSaved ? 'Saved' : 'Save profile'} accessibilityState={{ selected: isSaved, busy: statusLoading || busy === 'save' }} {...webState({ selected: isSaved, busy: statusLoading || busy === 'save' })}
              onPress={handleSaveToggle}
              disabled={statusLoading || busy === 'save'}
            >
              {isSaved
                ? <BookmarkCheck size={20} strokeWidth={2.2} color={brand.ink} fill={brand.orange} />
                : <Bookmark size={20} strokeWidth={2.2} color={brand.ink} />}
              <Text style={st.menuItemText}>
                {isSaved ? 'Saved' : 'Save profile'}
              </Text>
            </Pressable>
            <Pressable
              style={({ pressed }) => [st.menuItem, pressed && st.menuItemPressed]}
              accessibilityRole="button" accessibilityLabel={isMuted ? 'Unmute' : 'Mute'} accessibilityState={{ selected: isMuted, busy: statusLoading || busy === 'mute' }} {...webState({ selected: isMuted, busy: statusLoading || busy === 'mute' })}
              onPress={handleMuteToggle}
              disabled={statusLoading || busy === 'mute'}
            >
              {isMuted
                ? <Bell size={20} strokeWidth={2.2} color={brand.ink} />
                : <BellOff size={20} strokeWidth={2.2} color={brand.ink} />}
              <Text style={st.menuItemText}>{isMuted ? 'Unmute' : 'Mute'}</Text>
            </Pressable>
            <Pressable style={({ pressed }) => [st.menuItem, pressed && st.menuItemPressed]} accessibilityRole="button" onPress={handleReport}>
              <Flag size={20} strokeWidth={2.2} color={brand.ink} />
              <Text style={st.menuItemText}>Report</Text>
            </Pressable>
            <Pressable style={({ pressed }) => [st.menuItem, pressed && st.menuItemPressed]} accessibilityRole="button" onPress={handleBlock}>
              <Ban size={20} strokeWidth={2.2} color={DANGER} />
              <Text style={[st.menuItemText, { color: DANGER }]}>Block user</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </>
  );
}

// ── Host reviews summary ─────────────────────────────────────────────────────

function BuddySection({ userId, refreshKey }: { userId: string; refreshKey?: number }) {
  const [loading, setLoading] = useState(false);
  const [buddy, setBuddy] = useState<BuddyProfile | null>(null);

  useEffect(() => {
    setLoading(true);
    getBuddyProfileByUserId(userId)
      .then((res) => {
        setLoading(false);
        if (res.ok && res.data?.buddy) setBuddy(res.data.buddy);
      })
      .catch(() => setLoading(false));
  }, [userId, refreshKey]);

  if (loading && !buddy) return <ActivityIndicator size="small" color={brand.ink} style={{ marginVertical: 16 }} />; // read again, the card stays
  // Only show card for active/approved buddies; pending/suspended/rejected show nothing to visitors
  if (!buddy || buddy.status !== 'active') return null;

  const firstName = buddy.displayName?.split(' ')[0] ?? 'Buddy';
  return (
    <View style={buddyCardStyles.card}>
      <View style={buddyCardStyles.headerRow}>
        <Text style={buddyCardStyles.badgeText}>Rent-a-Buddy</Text>
        {buddy.averageRating != null && (
          <View style={buddyCardStyles.ratingRow}>
            <Star size={18} strokeWidth={2} color={brand.accent} fill={brand.accent} />
            <Text style={buddyCardStyles.rating}>{buddy.averageRating.toFixed(1)}</Text>
          </View>
        )}
      </View>
      <Text style={buddyCardStyles.title} numberOfLines={3}>
        {buddy.tagline ?? 'Available as your travel buddy'}
      </Text>
      <View style={buddyCardStyles.buttons}>
        <Pressable accessibilityRole="button"
          style={({ pressed }) => [st.actionBtn, st.besideBtn, st.orangeBtn, pressed && st.pressed]}
          onPress={() => router.push({ pathname: '/(rent-a-buddy)/checkout' as any, params: { buddyId: buddy.id } })}
        >
          <Text style={st.btnText}>Book {firstName}</Text>
        </Pressable>
        <Pressable accessibilityRole="button"
          style={({ pressed }) => [st.actionBtn, st.besideBtn, buddyCardStyles.quiet, pressed && st.pressed]}
          onPress={() => router.push(`/(rent-a-buddy)/buddy/${buddy.id}` as any)}
        >
          <Text style={[st.btnText, st.onInk]}>View profile</Text>
        </Pressable>
      </View>
    </View>
  );
}

const buddyCardStyles = StyleSheet.create({
  card: { marginTop: 34, borderRadius: corner.card, backgroundColor: brand.ink, paddingHorizontal: 20, paddingTop: 20, paddingBottom: 18, gap: 10 },
  headerRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  badgeText: { ...voice.button, color: brand.accent },
  ratingRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  rating: { ...voice.card, color: brand.paper, fontVariant: ['tabular-nums'] },
  title: { ...voice.section, color: brand.paper },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  quiet: { backgroundColor: brand.inkLine },
});

// ── A profile that could not be read again ───────────────────────────────────

/** It stays, and says that it may be old. */
function StaleNote({ busy, onRetry }: { busy: boolean; onRetry: () => void }) {
  const state = { busy, disabled: busy };
  return (
    <View style={styles.line}>
      <Text accessibilityRole="alert" style={styles.privateText}>Could not refresh this profile. What you see may be out of date.</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Try again" accessibilityState={state} {...webState(state)} disabled={busy} onPress={onRetry} style={({ pressed }) => [styles.pressLine, { alignSelf: 'center' }, pressed && st.pressed]}>
        {busy ? <ActivityIndicator size="small" color={brand.ink} /> : <Text style={styles.lineWords}>Try again</Text>}
      </Pressable>
    </View>
  );
}

// ── Main screen ──────────────────────────────────────────────────────────────

/**
 * On web, the public profile URL (/u/<username> — the share-link web fallback)
 * renders the passport document design so the brand matches the mobile
 * passport screen: cream paper, ink top rule, MRZ stripe, verified seal,
 * document tab bar. Native in-app profile viewing keeps the full social screen.
 */
export default function PublicPassportScreen() {
  const { username, stamp } = useLocalSearchParams<{ username: string; stamp?: string }>();
  if (typeof stamp === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(stamp)) {
    return <Redirect href={{pathname: '/stamp/[stampId]', params: {stampId: stamp}}} />;
  }
  // BETA: some producers still link /u/<uuid> (saved profile collections,
  // discovery rows for handle-less accounts, older push payloads). Resolve the
  // id to the canonical handle and replace the route before rendering either
  // variant, so every downstream fetch — including the embedded
  // PassportDocumentScreen on web — sees a handle, never a raw uuid.
  if (isUuidParam(username)) {
    return <UuidHandleRedirect userId={username} pathPrefix="/u" />;
  }
  if (Platform.OS === 'web') {
    return <PassportDocumentScreen />;
  }
  return <PublicPassportScreenNative />;
}

/** One reading of a person's profile. PersonsProfile, at the foot of this file, begins it again when the server says no to what stands on it. */
function ProfilePage({ username, before, onRefused, onBlocked, onReport }: ProfilePageProps) {
  const { userId: currentUserId, sessionRevision } = useSession(), scope = usePrivateSurfaceKey();

  const { profile, postcards, postcardsLoading, loading, reading, notRefreshed, error, isPrivate, previewProfile, isFriend, friendRequestPending, privateProfileId, notFound, isBlocked, blockedTargetId, postcardSentinel, reload: reloadPassport } = usePublicPassport(username ?? '');
  const [refreshing, setRefreshing] = useState(false);
  // Use privateProfileId as fallback so the Follow button works on the private-profile header.
  const follow = useFollow(profile?.id ?? privateProfileId ?? null);
  const ringState = useHighlightRingState(profile?.id ?? null);

  const [highlightViewerOpen, setHighlightViewerOpen] = useState(false);
  const [sessionAllViewed, setSessionAllViewed] = useState(false);
  const [tab, setTab] = useState<Tab>('postcards');
  // Tracks whether the viewer just sent a request this session so the header
  // badge can flip to "Pending" without waiting for a full data reload.
  const [requestSent, setRequestSent] = useState(false);
  // Tracks in-flight follow-request (for the PassportHero badge loading state).
  const [followRequestBusy, setFollowRequestBusy] = useState(false);
  // Public stamp showcase — used to union with postcards for Countries/Cities
  // counts (BZ): most postcards never carry a tagged location, so counting
  // from postcards alone under-reports vs. the owner's own passport view.
  const [buddyRefreshKey, setBuddyRefreshKey] = useState(0);
  const [showcase, setShowcase] = useState<{ now: ShowcaseStamp[] | null; before: ShowcaseStamp[] | null }>({ now: null, before: null });
  const showcaseItems = showcase.now ?? (reading || notRefreshed ? showcase.before : null); // without a connection the numbers stay as well
  const loadShowcase = useCallback(() => {
    if (!username) return Promise.resolve();
    return getPublicShowcase(username).then((items) => setShowcase((last) => ({ now: items, before: items ?? last.before }))).catch(() => {});
  }, [username]);
  useEffect(() => {
    void loadShowcase();
  }, [loadShowcase]);

  // Social profile (friend/block/about data) loaded via the friends service
  const [social, setSocial] = useState<SocialProfile | null>(null);
  const [socialLoading, setSocialLoading] = useState(false);
  const [isBlockedRelation, setIsBlockedRelation] = useState(false); const [isGone, setIsGone] = useState(false);
  const [iBlockedThem, setIBlockedThem] = useState(false);
  const [isMutedByMe, setIsMutedByMe] = useState(false);
  // The name whose friend, block and mute state has been read once. A later reading does not take the page apart.
  const [checkedName, setCheckedName] = useState<string>(); const socialAsked = useRef(0), closed = useRef({ as: null as 'closed' | 'wall' | null, reload: reloadPassport }); // readings can overtake each other: only the last one counts

  // Handles the follow-request tap from both the PassportHero badge and the
  // PrivateProfileWall button — shared so state stays in sync between them.
  const handleSendRequest = useCallback(async () => {
    const uid = previewProfile?.id ?? privateProfileId ?? social?.id;
    if (!uid || followRequestBusy || requestSent || friendRequestPending) return;
    setFollowRequestBusy(true);
    const res = await followUser(uid);
    setFollowRequestBusy(false);
    if (res.ok) {
      setRequestSent(true);
    } else {
      Alert.alert('Could not send request', errorCopy(res.message, 'Please try again.'));
    }
  }, [previewProfile?.id, privateProfileId, social?.id, followRequestBusy, requestSent, friendRequestPending]);

  // loadSocial has no parameter — it derives userId from the getProfileByHandle response.
  // It runs on username (not profile?.id) so blocked users are detected even when
  // the passport endpoint returns a blocked sentinel (profile is null in that case).
  const loadSocial = useCallback(async () => {
    if (!username) return;
    setSocialLoading(true); const asked = ++socialAsked.current, overtaken = () => asked !== socialAsked.current, stood = closed.current.as;

    const res = await inTime(() => getProfileByHandle(username)); if (overtaken()) return;
    const d: any = res.ok && res.data ? res.data : null; if (saysGone(res)) setIsGone(true); else if (d) setIsGone(false);

    // Handle blocked sentinel from the by-handle endpoint:
    // { unavailable: true, reason: "blocked", isBlocker: boolean }
    // isBlocker = true  → viewer blocked the target (I blocked them)
    // isBlocker = false → target blocked the viewer (they blocked me)
    if (res.ok && res.data && (res.data as any).unavailable === true) {
      const reason = (res.data as any).reason;
      if (reason === 'blocked') {
        const isBlocker = (res.data as any).isBlocker === true;
        setIsBlockedRelation(true);
        setIBlockedThem(isBlocker);
      }
      setSocialLoading(false);
      return;
    }

    if (d && d.id) { if (stood === 'closed' || (stood === 'wall' && !d.isPrivate)) closed.current.reload(); // what stood here before this was asked is no longer so, and nothing else asks for a closed page again
      setSocial({
        id: d.id,
        handle: d.handle ?? null,
        name: d.name ?? null,
        openToMeet: d.openToMeet ?? false,
        isPrivate: d.isPrivate ?? false,
        isOwnProfile: d.isOwnProfile ?? (d.id === currentUserId),
        spokenLanguages: d.spokenLanguages ?? [],
        travelStyles: d.travelStyles ?? [],
        travelPace: d.travelPace ?? null,
        budgetStyle: d.budgetStyle ?? null,
        travelGroupStyle: d.travelGroupStyle ?? [],
        lookingFor: d.lookingFor ?? [],
        availabilityTags: d.availabilityTags ?? [],
        planningStyle: d.planningStyle ?? null,
        comfortLevel: d.comfortLevel ?? null,
        reason: d.reason ?? null,
      });
    }

    const userId = d?.id as string | undefined;
    if (userId && userId !== currentUserId) {
      const [blockRes, muteRes] = await Promise.all([
        inTime(() => getBlockStatus(userId)),
        inTime(() => getMuteStatus(userId)),
      ]); if (overtaken()) return;
      if (blockRes.ok && blockRes.data) {
        const bd = blockRes.data as any;
        setIsBlockedRelation(bd.iBlocked || bd.theyBlockedMe);
        setIBlockedThem(bd.iBlocked === true);
      }
      if (muteRes.ok && muteRes.data) {
        setIsMutedByMe((muteRes.data as any).muted ?? false);
      }
    }

    setSocialLoading(false);
    setCheckedName(username);
  }, [username, currentUserId]);

  const handleUnblock = useCallback(async () => {
    // blockedTargetId comes from the hook (passport blocked sentinel).
    // Fall back to social?.id (loaded by loadSocial) or profile?.id (normal profile).
    const targetId = blockedTargetId ?? social?.id ?? profile?.id ?? before?.id;
    if (!targetId) return;
    const res = await unblockUser(targetId);
    if (res.ok) {
      setIsBlockedRelation(false);
      setIBlockedThem(false);
    } else {
      Alert.alert('There was a problem', 'Could not unblock. Please try again.');
    }
  }, [blockedTargetId, social?.id, profile?.id, before?.id]);

  // Social data is read when the page comes to the front, the first time and every time after that (friend/block/mute state
  // may have changed). It triggers even when the passport endpoint returns a blocked sentinel (profile is null).
  useFocusEffect(useCallback(() => {
    if (username) {
      loadSocial();
    }
  }, [username, loadSocial]));

  // A block, an unblock or a mute, also one from the report sheet, changes it while the page stays in front. Discovery then
  // gets a new scope, and the passport is read again as well (usePublicPassport).
  const readIn = useRef(scope);
  useEffect(() => {
    if (readIn.current === scope) return;
    readIn.current = scope;
    loadSocial();
  }, [scope, loadSocial]);

  useLayoutEffect(() => { closed.current = { as: notFound || isBlocked ? 'closed' : isPrivate && !isFriend ? 'wall' : null, reload: reloadPassport }; }); // how the page stands, for the next reading of loadSocial. Another person, or another account, is another page with a state of its own (PublicPassportScreenNative).

  // Pull-to-refresh: re-fetches passport, social (friend/block/mute), and
  // stamp showcase data. refreshing clears once both of the first two are
  // done: loading stays down on a reload(), reading tells about that one.
  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    reloadPassport();
    loadSocial();
    void loadShowcase();
    setBuddyRefreshKey((k) => k + 1);
  }, [reloadPassport, loadSocial, loadShowcase]);
  useEffect(() => {
    if (refreshing && !loading && !reading && !socialLoading) setRefreshing(false);
  }, [refreshing, loading, reading, socialLoading]);

  function handleViewerClose() {
    setHighlightViewerOpen(false);
    const highlights = ringState?.highlights ?? [];
    if (highlights.length > 0 && highlights.every((h) => viewedHighlightIds.has(h.id))) {
      setSessionAllViewed(true);
    }
  }

  const navBarScrollHandler = useNavBarScrollHandler();

  const isOwn = social?.isOwnProfile ?? profile?.isOwnProfile ?? (profile?.id === currentUserId);

  // Stamps Earned — public passport response; null / stampsEarnedUnavailable (server could not count) shows "—", never 0, and skips the milestone hook.
  const stampsEarned: number | null = typeof (profile as any)?.stampsEarned === 'number' && (profile as any)?.stampsEarnedUnavailable !== true ? (profile as any).stampsEarned : null;

  // Milestone celebration hook — only fires for the profile owner.
  const {
    activeMilestone,
    sparkle: milestoneSparkle,
    inkRing: milestoneInkRing,
    confetti: milestoneConfetti,
    onDismiss: onMilestoneDismiss,
  } = useMilestoneCelebration(profile !== null ? stampsEarned : null, isOwn);

  // Auto-dismiss the celebration banner after 4 s so users don't have to tap.
  useEffect(() => {
    if (activeMilestone === null) return;
    const timer = setTimeout(onMilestoneDismiss, 4000);
    return () => clearTimeout(timer);
  }, [activeMilestone, onMilestoneDismiss]);

  // About tab is only accessible once social checks have resolved and the viewer
  // is neither blocked nor viewing a private profile of somebody who is no friend. Read again, it stays until the answer.
  const checked = checkedName === username, canViewAbout = isOwn || (checked && (!social?.isPrivate || isFriend) && !isBlockedRelation);
  const rawHandle = (social?.handle ?? username ?? '').replace(/^@+/, '');
  const displayHandle = rawHandle;
  const displayName = truncateDisplayName(resolveDisplayName({
    name: social?.name,
    displayName: (profile && 'displayName' in profile) ? profile.displayName : null,
    username: username ?? undefined,
  }));

  // The Followers count and "Following N" pill were plain text although
  // /followers and /following take a userId. They open those lists now —
  // except on a private profile the viewer may not see (the server answers
  // such a list empty anyway), where they stay text.
  const canOpenFollowLists = isOwn || (checked && !isBlockedRelation && (!social?.isPrivate || isFriend));
  const openFollowList = (list: 'followers' | 'following') => {
    if (!profile?.id) return;
    const title = encodeURIComponent(displayName);
    router.push(`/${list}?userId=${profile.id}&title=${title}` as any);
  };
  // Where they are now is the server's word for this viewer, as on their passport. It is not asked for where the
  // profile is closed, or while it is not known yet whether it is.
  const isOpenToMe = !isOwn && checked && !!social && !isBlocked && !isBlockedRelation && (!social.isPrivate || isFriend);
  const projection = usePassportProjection(isOpenToMe ? profile?.id ?? null : null); useProjectionKeptFresh(projection, !!isOpenToMe && !!profile);
  useBeginningAgain({ passport: projection.refused ?? null, social: isBlockedRelation ? 'blocked' : isGone ? 'gone' : checked && profile && social?.isPrivate && !isFriend && !isOwn ? 'private' : null }, { passport: !!projection.data, social: isOpenToMe }, { answered: before?.nos ?? [], stands: !!profile || !!previewProfile, onRefused: (no) => onRefused(no, profile?.id ?? previewProfile?.id) });
  const barTitle = displayHandle ? `@${displayHandle}` : displayName;
  const viewerActions = !isOwn && profile?.id && social ? (
    <View style={styles.barActions}>
      <StampButton
        entityType="profile"
        entityId={profile.id}
        // The page's own answer has no stamp state, so the button
        // reads the count and the viewer's stamp itself.
        iconSize={24}
        tone="onDark"
      />
      <KebabMenu
        key={profile.id}
        userId={profile.id}
        name={social.name}
        handle={social.handle}
        onBlocked={onBlocked} onReport={onReport}
      />
    </View>
  ) : undefined;
  const navHeader = <PassportViewerBar title={barTitle} onBack={returnFromProfile} right={viewerActions} />;

  async function handleUnmuteFromBadge() {
    if (!profile?.id) return;
    Alert.alert(
      'Unmute',
      `Unmute ${displayName}? They will be able to reach you again based on your privacy settings.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Unmute',
          onPress: forThisAccount(async () => {
            const res = await unmuteUser(profile.id);
            if (res.ok) {
              setIsMutedByMe(false);
            } else {
              Alert.alert('There was a problem', errorCopy(res.error, 'Could not unmute user'));
            }
          }),
        },
      ],
    );
  }

  const renderContent = () => {
    if (loading) {
      return (
        <View style={{ flex: 1 }}>
          {navHeader}
          <PassportCover {...PASSPORT_COVER} overlap={COVER_LAP} />
          <PassportWaitingPage />
        </View>
      );
    }

    if (notFound) {
      return <ProfileClosedPage bar={barTitle} onBack={returnFromProfile} right={viewerActions} title={PROFILE_NOT_FOUND_TITLE} body={PROFILE_NOT_FOUND_SUB} scene="road" />;
    }

    if (isBlocked || isBlockedRelation) {
      return (
        <ProfileClosedPage bar={barTitle} onBack={returnFromProfile} right={viewerActions}
          title="This user is unavailable" body="You can't view this profile."
          action={iBlockedThem ? { label: 'Unblock', onPress: () => { void handleUnblock(); } } : undefined} />
      );
    }

    if (isPrivate && !isFriend) {
      const wallProfile: PrivateProfilePreview = {
        id: previewProfile?.id ?? privateProfileId ?? social?.id ?? '',
        handle: previewProfile?.handle ?? username ?? null,
        displayName: previewProfile?.displayName ?? null,
        avatarUrl: previewProfile?.avatarUrl ?? null,
      };
      // The passport header (avatar, name, @handle) is always public — users
      // cannot hide it. Build a minimal PublicProfile shape so PassportHero
      // renders the header normally; isPrivateView=true suppresses only the
      // private content (bio, location, interests, MRZ, badges).
      const previewAsProfile: PublicProfile = {
        id: wallProfile.id,
        username: wallProfile.handle,
        displayName: wallProfile.displayName,
        bio: null,
        avatarUrl: wallProfile.avatarUrl,
        homeCity: null,
        homeCountry: null,
        travelStyle: null,
        interests: [],
        verified: false,
        verificationStatus: 'unverified',
        verifiedAt: null,
        passportVisibility: 'private',
        createdAt: null,
      };
      return (
        <View style={{ flex: 1 }}>
          {navHeader}
          <ScrollView
            testID="main-scroll"
            showsVerticalScrollIndicator={false}
            refreshControl={
              <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor={brand.orange} colors={[brand.orange]} />
            }
          >
            <View style={styles.aboveCover} />
            {/* Header is always visible — private only gates the content below */}
            <PassportHero
              profile={previewAsProfile}
              isOwner={false}
              isPrivateView={true}
              privatePendingRequest={friendRequestPending || requestSent}
              onFollowPress={isOwn ? undefined : handleSendRequest}
              followLoading={followRequestBusy}
            />
            {/* Lock message + CTA below the always-visible header */}
            <PassportSealedPage
              userId={wallProfile.id}
              pending={friendRequestPending || requestSent}
              isOwnProfile={isOwn}
              onRequestSent={() => setRequestSent(true)}
            />{notRefreshed ? <StaleNote busy={refreshing} onRetry={handleRefresh} /> : null}
            <NavBarFiller />
          </ScrollView>
        </View>
      );
    }

    if (error) {
      return (
        <ProfileClosedPage bar={barTitle} onBack={returnFromProfile} right={viewerActions}
          title="Couldn't load Passport" body={error}
          action={{ label: 'Try again', onPress: handleRefresh, busy: refreshing }} />
      );
    }

    if (!profile) return <View style={{ flex: 1 }}>{navHeader}</View>;
    const wallNotice = isOwn && postcardSentinel !== 'load_failed' ? undefined : postcardSentinel ?? undefined, uncounted = postcardsLoading || !!wallNotice; const readAgain = wallNotice === 'load_failed' ? reloadPassport : undefined; // Postcards that did not load, are closed to this visitor or are still being read were not counted: a 0 would say there are none.
    const countries = new Set([
      ...postcards.map((c) => c.locationCountry).filter(Boolean),
      ...(showcaseItems ?? []).map((s) => s.country).filter(Boolean),
    ]).size;
    const cities = new Set([
      ...postcards.map((c) => c.locationCity).filter(Boolean),
      ...(showcaseItems ?? []).map((s) => s.city).filter(Boolean),
    ]).size;

    const followContext = !isOwn && !follow.loading
      ? (follow.isFollowing && follow.followsYou)
        ? 'Mutual'
        : follow.followsYou
        ? 'Follows you'
        : follow.isFollowing
        ? 'You follow'
        : undefined
      : undefined;

    return (
      <>
      {navHeader}
      <PassportScrollView
        style={{ flex: 1, backgroundColor: brand.paper }}
        contentContainerStyle={{ paddingTop: 0, paddingBottom: 32 }}
        showsVerticalScrollIndicator={false}
        onScroll={navBarScrollHandler}
        scrollEventThrottle={16}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor={brand.orange} colors={[brand.orange]} />
        }
        testID="main-scroll"
      >
        <View style={styles.aboveCover} />
        <PassportHero
          profile={profile}
          isOwner={isOwn}
          isFollowing={follow.isFollowing}
          followLoading={follow.loading || follow.toggling}
          followContext={followContext}
          onFollowPress={!isOwn ? follow.toggle : undefined}
          hasHighlights={ringState?.hasActive}
          allHighlightsViewed={(ringState?.allViewed ?? false) || sessionAllViewed}
          onHighlightRingPress={ringState?.hasActive ? () => setHighlightViewerOpen(true) : undefined}
          travelerState={isOpenToMe ? projection.data?.travelerState : null}
        >
          {/* Social actions: message + friend (only for other users) */}
          {!isOwn && profile.id ? (
            <>
              <MessageButton key={JSON.stringify([currentUserId, sessionRevision, profile.id])} userId={profile.id} isOwn={isOwn} />
              <FriendButton userId={profile.id} isOwn={isOwn} />
            </>
          ) : null}
        </PassportHero>

        {/* Reading it again got no answer; private profile note */}
        {notRefreshed ? <StaleNote busy={refreshing} onRetry={handleRefresh} /> : null}{social?.isPrivate && !isOwn && !isFriend && <PrivateNote />}

        {/* Muted badge — tappable, shown when the viewer has muted this profile */}
        {!isOwn && isMutedByMe && (
          <Pressable accessibilityRole="button" style={({ pressed }) => [styles.line, styles.pressLine, pressed && st.pressed]} onPress={handleUnmuteFromBadge}>
            <BellOff size={20} strokeWidth={2.2} color={brand.ink} />
            <Text style={styles.lineWords}>Muted · tap to unmute</Text>
          </Pressable>
        )}

        <ProfileStats
          lead={[
            { n: uncounted && !countries ? '—' : countries, label: 'Countries', singular: 'Country' },
            { n: uncounted && !cities ? '—' : cities, label: 'Cities', singular: 'City' },
            { n: stampsEarned ?? '—', label: 'Stamps Earned', singular: 'Stamp Earned' },
          ]}
          rest={[
            { n: uncounted ? '—' : postcards.length, label: 'Postcards', singular: 'Postcard' },
            { n: follow.loading ? '—' : follow.followersCount ?? '—', label: 'Followers', singular: 'Follower', onPress: canOpenFollowLists ? () => openFollowList('followers') : undefined },
          ]}
          following={(follow.followingCount ?? 0) > 0 ? { n: follow.followingCount ?? 0, onPress: canOpenFollowLists ? () => openFollowList('following') : undefined } : undefined}
        />

        {/* Milestone celebration banner — shown once per crossing, auto-dismissed */}
        {activeMilestone !== null && (() => {
          const celebAnim = activeMilestone >= 10000 ? milestoneConfetti
            : activeMilestone >= 1000 ? milestoneInkRing
            : milestoneSparkle;
          return (
            <Animated.View style={[styles.milestone, {
              opacity: celebAnim,
              transform: [{ scale: celebAnim.interpolate({ inputRange: [0, 1], outputRange: [0.88, 1] }) }],
            }]}>
              <PartyPopper size={30} strokeWidth={2.1} color={brand.ink} />
              <View style={{ flex: 1 }}>
                <Text style={styles.milestoneTitle}>
                  {activeMilestone.toLocaleString()} Stamps Earned!
                </Text>
                <Text style={styles.milestoneSub}>
                  {activeMilestone >= 10000
                    ? "You're a Rumazi legend!"
                    : activeMilestone >= 1000
                    ? 'An incredible milestone!'
                    : 'Keep exploring!'}
                </Text>
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel="Dismiss milestone" onPress={onMilestoneDismiss} hitSlop={4} style={({ pressed }) => [styles.milestoneClose, pressed && st.pressed]}>
                <X size={22} strokeWidth={2.4} color={brand.ink} />
              </Pressable>
            </Animated.View>
          );
        })()}

        {/* What the two have in common: the reason they were matched, only shown to other users when a shared signal exists,
            and the people both know. The second is not asked for where the lists of this person are closed. */}
        {!isOwn && social?.reason ? (
          <View style={styles.reason}>
            <Plane size={26} strokeWidth={2.2} color={brand.orange} />
            <Text style={styles.reasonWords}>{social.reason}</Text>
          </View>
        ) : null}
        {isOpenToMe ? <CircleSection targetUserId={profile.id} /> : null}

        {/* Featured by Portava trophy row */}
        {(profile as any)?.featuredCount != null && (profile as any).featuredCount > 0 && (
          <View style={styles.featured}>
            <View style={styles.featuredWords}>
              <Trophy size={24} strokeWidth={2.2} color={brand.orange} />
              <Text style={styles.featuredText}>
                Featured by Rumazi · {(profile as any).featuredCount} {(profile as any).featuredCount === 1 ? 'time' : 'times'}
              </Text>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="View Featured"
              onPress={() => router.push('/featured' as any)}
              hitSlop={4}
              style={({ pressed }) => [styles.featuredLink, pressed && st.pressed]}
            >
              <Text style={styles.featuredLinkWords}>View Featured</Text>
              <ArrowRight size={18} strokeWidth={2.4} color={brand.ink} />
            </Pressable>
          </View>
        )}

        {/* 10K Stamps badge — permanent once threshold is reached */}
        {stampsEarned !== null && stampsEarned >= 10000 ? <View style={styles.badge}><TenKStampsBadge stampsEarned={stampsEarned} /></View> : null}

        {/* Tab bar */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tabBar} contentContainerStyle={styles.tabBarContent} accessibilityRole="tablist">
          {TABS.filter((tb) => {
            if (tb.key === 'about' && !canViewAbout) return false;
            if (tb.key === 'map' && !isOwn) return false; // the map reads the travels of whoever looks at it
            return true;
          }).map((tb) => {
            const active = tab === tb.key;
            return (
              <Pressable
                key={tb.key}
                accessibilityLabel={tb.label}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }} {...webState({ selected: active }, 'tab')}
                style={({ pressed }) => [styles.tab, active && styles.tabActive, pressed && st.pressed]}
                onPress={() => setTab(tb.key)}
              >
                <Text style={[styles.tabText, active && st.onInk]}>{tb.label}</Text>
              </Pressable>
            );
          })}
        </ScrollView>

        <View>
          {tab === 'postcards' && <PostcardsTab postcards={postcards} isOwner={isOwn} sentinel={wallNotice} loading={postcardsLoading} onRetry={readAgain} />}
          {tab === 'stamps' && (
            <StampsTab
              stamps={profile?.stamps ?? []}
              viewingUsername={!isOwn ? username : undefined}
              viewingUserId={profile?.id}
              isOwner={isOwn}
            />
          )}
          {tab === 'map' && isOwn && (wallNotice ? <MapSentinelView kind={wallNotice} onRetry={readAgain} /> : <MapTab postcards={postcards} />)}
          {tab === 'activity' && <ProfileActivityTab username={profile?.username ?? username ?? ''} />}
          {tab === 'about' && (
            !canViewAbout ? <PrivateNote /> : (
              <View style={styles.about}>
                {/* Passport about tab for standard fields */}
                <AboutTab profile={profile} isOwner={isOwn} />

                {/* Extra social about rows from the social profile */}
                {social && (
                  <View>
                    {((social.travelStyles?.length ?? 0) > 0 || social.travelPace || social.budgetStyle || social.planningStyle) ? (
                      <AboutWords label="How they travel" words={[...(social.travelStyles ?? []).map(style => interestWord(style).replace(/_/g, ' ')), social.travelPace && asSaid(PACE_WORDS, social.travelPace), social.budgetStyle && asSaid(BUDGET_WORDS, social.budgetStyle), social.planningStyle && asSaid(PLANNING_WORDS, social.planningStyle)].filter((word): word is string => !!word)} />
                    ) : null}
                    {(social.spokenLanguages?.length ?? 0) > 0 ? <AboutWords label="Speaks" words={social.spokenLanguages} /> : null}
                    {(social.lookingFor?.length ?? 0) > 0 ? <AboutWords label="Looking for" words={social.lookingFor.map(word => asSaid(LOOKING_WORDS, word))} /> : null}
                    {(social.availabilityTags?.length ?? 0) > 0 ? (
                      <AboutWords label="Usually free" words={social.availabilityTags.map(word => word.replace(/_/g, ' '))} />
                    ) : null}
                  </View>
                )}
                {profile.id && (
                  <HostReviewsSummary userId={profile.id} />
                )}
                {profile.id && (
                  <BuddySection userId={profile.id} refreshKey={buddyRefreshKey} />
                )}
              </View>
            )
          )}
        </View>
        <NavBarFiller />
      </PassportScrollView>
      </>
    );
  };

  return (
    <View style={styles.container}>
      {renderContent()}

      <HighlightViewer
        visible={highlightViewerOpen}
        highlights={ringState?.highlights ?? []}
        onClose={handleViewerClose}
      />
    </View>
  );
}

// ── Styles ───────────────────────────────────────────────────────────────────

/** The one red of the app: it cannot be taken back with a press. */
const DANGER = '#B91C1C';

const styles = StyleSheet.create({
  container: { flex: 1, width: '100%', maxWidth: 720, alignSelf: 'center', backgroundColor: brand.paper },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
  barActions: { flexDirection: 'row', alignItems: 'center' },
  moreBtn: { width: avatar.s44, height: avatar.s44, alignItems: 'center', justifyContent: 'center' },
  // Pulled down, the cover goes on instead of ending at the bar.
  aboveCover: { position: 'absolute', top: -600, left: 0, right: 0, height: 601, backgroundColor: brand.ink },

  /* The actions on the identity page: Follow stands beside Message, friendship takes a line of its own */
  actionBtn: { minHeight: 54, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 27, paddingHorizontal: 18, paddingVertical: 13 },
  besideBtn: { flexGrow: 1, flexBasis: 132 },
  wholeLine: { flexBasis: '100%' },
  incomingWords: { ...voice.button, flexBasis: '100%', color: brand.ink, marginTop: 8 },
  incomingRow: { flexBasis: '100%', flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  paperBtn: { backgroundColor: brand.paper },
  inkBtn: { backgroundColor: brand.ink },
  orangeBtn: { backgroundColor: brand.orange },
  stillBtn: { backgroundColor: 'rgba(255,255,255,0.5)' },
  btnText: { ...voice.button, fontSize: 17, lineHeight: 21, color: brand.ink, flexShrink: 1, textAlign: 'center' },
  quietWords: { color: brand.secondary },
  onInk: { color: brand.paper },
  difference: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary, marginTop: 10 },

  /* One fact that stands on a line of its own */
  line: { flexDirection: 'row', alignItems: 'center', gap: 11, marginHorizontal: 20, marginTop: 16 },
  pressLine: { minHeight: 48, alignSelf: 'flex-start', borderRadius: 24, paddingHorizontal: 18, paddingVertical: 12, backgroundColor: brand.soft },
  lineWords: { ...voice.button, color: brand.ink, flexShrink: 1 },
  privateText: { fontSize: 17, lineHeight: 23, letterSpacing: -0.3, fontWeight: '600', color: brand.ink, flex: 1 },

  milestone: { flexDirection: 'row', alignItems: 'center', gap: 14, marginHorizontal: 16, marginTop: 14, paddingLeft: 20, paddingRight: 8, paddingVertical: 16, borderRadius: corner.ticket, backgroundColor: brand.orange },
  milestoneTitle: { ...voice.card, color: brand.ink },
  milestoneSub: { fontSize: 16, lineHeight: 21, letterSpacing: -0.25, fontWeight: '600', color: brand.ink },
  milestoneClose: { width: avatar.s44, height: avatar.s44, alignItems: 'center', justifyContent: 'center' },

  reason: { flexDirection: 'row', alignItems: 'flex-start', gap: 13, marginHorizontal: 20, marginTop: 30, marginBottom: 4 },
  reasonWords: { ...voice.section, color: brand.ink, flex: 1, marginTop: -3 },

  featured: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14, rowGap: 12, marginHorizontal: 20, marginTop: 20 },
  featuredWords: { flexDirection: 'row', alignItems: 'center', gap: 11, flexGrow: 1, flexShrink: 1, flexBasis: 200 },
  featuredText: { ...voice.card, fontSize: 18, lineHeight: 23, color: brand.ink, flex: 1 },
  featuredLink: { minHeight: 46, flexDirection: 'row', alignItems: 'center', gap: 7, borderRadius: 23, paddingHorizontal: 18, paddingVertical: 10, backgroundColor: brand.soft },
  featuredLinkWords: { ...voice.button, fontSize: 15, color: brand.ink },
  badge: { marginHorizontal: 20, marginTop: 18 },

  tabBar: { marginTop: 36, marginBottom: 20 },
  tabBarContent: { flexDirection: 'row', paddingHorizontal: 16, gap: 6 },
  tab: { minHeight: 46, justifyContent: 'center', borderRadius: 23, paddingHorizontal: 16, backgroundColor: brand.soft },
  tabActive: { backgroundColor: brand.ink },
  tabText: { ...voice.button, color: brand.ink },
  about: { paddingHorizontal: 20 },

  modalOverlay: { flex: 1, backgroundColor: 'rgba(20,20,22,0.5)', justifyContent: 'flex-end' },
  modalCard: { width: '100%', maxWidth: 560, alignSelf: 'center', backgroundColor: brand.paper, borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card, paddingHorizontal: 22, paddingTop: 18, paddingBottom: 26, gap: 16 },
  modalHeader: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 },
  modalTitle: { ...voice.section, color: brand.ink, flex: 1, paddingTop: 6 },
  modalClose: { width: avatar.s44, height: avatar.s44, marginRight: -10, alignItems: 'center', justifyContent: 'center' },
  composerInput: { fontSize: 18, lineHeight: 25, letterSpacing: -0.3, color: brand.ink, backgroundColor: brand.soft, borderRadius: 20, paddingHorizontal: 18, paddingVertical: 16, minHeight: 120, textAlignVertical: 'top' },

  menuOverlay: { flex: 1, backgroundColor: 'rgba(20,20,22,0.5)', alignItems: 'flex-end', paddingRight: 12 },
  menuCard: { backgroundColor: brand.paper, borderRadius: corner.tile, minWidth: 230, maxWidth: 340, paddingVertical: 8, overflow: 'hidden' },
  menuItem: { minHeight: 54, flexDirection: 'row', alignItems: 'center', gap: 13, paddingVertical: 12, paddingHorizontal: 20 },
  menuItemPressed: { backgroundColor: brand.soft },
  menuItemText: { ...voice.button, fontSize: 17, lineHeight: 22, color: brand.ink, flexShrink: 1 },
});

// Alias so st.* works in sub-components above
const st = styles;

// At the tail so no cited line above moves.

/** What a viewer is told who sees a private profile only in part. */
function PrivateNote() {
  return (
    <View style={styles.line}>
      <Lock size={22} strokeWidth={2.2} color={brand.ink} />
      <Text style={styles.privateText}>This profile is private. Add as a friend to see more.</Text>
    </View>
  );
}

/** A profile opened from a shared link is the only screen in the stack. */
function returnFromProfile() {
  if (router.canGoBack()) router.back();
  else router.replace('/(tabs)');
}

/**
 * Leaves the profile once an acknowledged block finds it in front. The answer
 * can arrive after the person went back or opened another screen; navigating
 * then would close a screen they did not ask to leave.
 */
function useExitAfterBlock(username: string | undefined) {
  const [blockedName, setBlockedName] = useState<string>();
  const due = blockedName !== undefined && blockedName === username;
  useFocusEffect(useCallback(() => { if (due) returnFromProfile(); }, [due]));
  return () => setBlockedName(username);
}

/** What a person chose on Travel Profile, in words for somebody else to read. An answer without words of its own is shown as it is stored. */
const PACE_WORDS: Record<string, string> = { slow: 'Slow and relaxed', balanced: 'Balanced pace', packed: 'Packed days' };
const BUDGET_WORDS: Record<string, string> = { budget: 'On a budget', 'mid-range': 'Mid-range budget', luxury: 'Luxury', flexible: 'Flexible budget' };
const PLANNING_WORDS: Record<string, string> = { planner: 'Plans ahead', flexible: 'Flexible plans', spontaneous: 'Spontaneous' };
const LOOKING_WORDS: Record<string, string> = { food: 'Food and drink' };
const asSaid = (words: Record<string, string>, stored: string) => (Object.hasOwn(words, stored) ? words[stored] : stored.replace(/_/g, ' '));

/** The server's no after which the page was read last: how often that was, every no until then, and whom it was about, for "Unblock". */
interface SaidNo { times: number; nos: PassportNo[]; id?: string }
interface ProfilePageProps {
  username: string | undefined;
  before: SaidNo | null;
  onRefused: (no: PassportNo, id: string | undefined) => void;
  onBlocked: () => void;
  onReport: (userId: string, name: string) => void;
}

/**
 * Another person or another account gets a page of its own. A login that only cannot be renewed for the moment does not, nor
 * the first word about the login of a visitor who has none: that would draw the page once more at every visit from a link.
 */
function PublicPassportScreenNative() {
  const { username } = useLocalSearchParams<{ username: string }>(), login = useUnderShareSheet(useAccountKey());
  return <PersonsProfile key={JSON.stringify([login, username])} username={username} />;
}

/**
 * Begins the profile again when the server says no to what stands on it. With the page everything goes that it had read: the
 * name, the photo, the words about them, the postcards, an open highlight.
 *
 * What the viewer is doing at that moment stays here. A report is still written, or its photo still sent, without the name;
 * and a block that is confirmed only then still leaves the profile.
 */
function PersonsProfile({ username }: { username: string | undefined }) {
  const [saidNo, setSaidNo] = useState<SaidNo | null>(null);
  const before = useUnderShareSheet(saidNo);
  const exitAfterBlock = useExitAfterBlock(username);
  const [report, setReport] = useState<{ userId: string; name: string | null; open: boolean } | null>(null);
  const refusals = useRef(0), drawnAfter = before?.times ?? 0; // the menu has to close before the report opens, and the no can come in between
  return (
    <>
      <ProfilePage key={before?.times ?? 0} username={username} before={before}
        onRefused={(no, id) => {
          refusals.current += 1;
          setSaidNo((last) => ({ times: (last?.times ?? 0) + 1, nos: [...new Set([...(last?.nos ?? []), no])], id: id ?? last?.id }));
          setReport((last) => (last ? { ...last, name: null } : last));
        }}
        onBlocked={exitAfterBlock}
        onReport={(userId, name) => setReport({ userId, name: refusals.current === drawnAfter ? name : null, open: true })} />
      {report ? (
        <ReportSheet
          visible={report.open}
          onClose={() => setReport((last) => (last ? { ...last, open: false } : last))}
          subjectType="user"
          subjectId={report.userId}
          subjectUserId={report.userId}
          subjectName={report.name}
        />
      ) : null}
    </>
  );
}

/**
 * Says when the page has to begin again (services/passportProjectionAsk, readsPageAgain). Two answers can say no: the Passport
 * of this person, asked for as long as the page is in front, and who the two are to each other, read on every return. Each
 * counts from what it allowed itself, because a Passport for friends can stand beside a public profile for good. A no that
 * the page has begun again for is answered for both, also when they give two different ones: nothing is read in circles.
 */
function useBeginningAgain(
  no: { passport: PassportNo | null; social: PassportNo | null },
  open: { passport: boolean; social: boolean },
  page: { answered: PassportNo[]; /** Something of the person is on it. */ stands: boolean; onRefused: (no: PassportNo) => void },
) {
  const openSince = useRef({ passport: false, social: false });
  useLayoutEffect(() => {
    if (open.passport) openSince.current.passport = true;
    if (open.social) openSince.current.social = true;
    if (!page.stands) return;
    for (const from of ['social', 'passport'] as const) {
      const said = no[from];
      if (said && readsPageAgain({ no: said, answered: page.answered.includes(said) ? said : null, readSince: openSince.current[from] })) return page.onRefused(said);
    }
  }, [no.passport, no.social, open.passport, open.social, page.stands]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** These reads have no limit of their own, and while one of them waits the page cannot be refreshed again. */
const NOBODY = { ok: false, data: null };
const inTime = <T,>(ask: () => Promise<T>): Promise<T | typeof NOBODY> => answerWithin<T, typeof NOBODY>(READ_ANSWER_MS, ask, NOBODY).catch(() => NOBODY);

/**
 * An account that is deleted, deactivated or suspended: the server answers 404 with no code (services/friends). Its "not_found"
 * is not taken for that, because it is also said when the name could not be looked up.
 */
const saysGone = (res: { ok: boolean; message?: string }): boolean => !res.ok && res.message === 'API 404';

/** Whether the part that asks is still on the screen, for an answer that comes later. */
function useStillHere(): () => boolean {
  const here = useRef(false);
  useLayoutEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  return () => here.current;
}

/** "Unfriend" was pressed when the page that asked had begun again. The question was about this person, and so is the answer. */
async function unfriendAfterAll(userId: string) {
  const res = await removeFriend(userId);
  if (!res.ok) { Alert.alert('Could not update friendship', errorCopy(res.message, 'Please try again.')); return; }
  bumpSocialVersion(); emitFriendsChanged(); noteAccessReduced(userId);
}
