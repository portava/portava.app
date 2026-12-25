/**
 * CompassTravelerRow — horizontal strip of Compass-matched traveler cards.
 *
 * Appears on:
 *   • Search screen empty state (below recent history)
 *   • Discovery → For You tab (above place cards)
 *
 * Self-hides when:
 *   - show_people_recommendations is false in compass_settings
 *   - the API returns 0 results
 *   - loading fails
 *
 * Each card shows avatar, name, shared interests, and a Follow button.
 * Private profiles show a "Request Follow" button instead.
 *
 * census-compass CP-02 — "Compass consumes its Passport projection variant".
 * The card ALSO asks `GET /api/compass/people/:userId/passport` for the one
 * thing the ranked list cannot carry: whether this person is travelling or open
 * to plans RIGHT NOW (§8). That endpoint has existed, gated and projected,
 * since census-passport and no client called it — so the traveler strip is
 * where the §35 loop ("two Passport projections per traveler") actually closes.
 * Everything about the answer is the server's: the `allowDiscoveryPersonCard`
 * gate decides whether there is a card at all, and the `discovery_card`
 * projection decides which of availability / traveler state this viewer may
 * see. A refusal, a failure and a person with nothing to say all render
 * identically here — nothing — so the client never infers from a silence.
 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo, View, Text, ScrollView, Pressable, StyleSheet, Alert,
} from 'react-native';
import { useMediaSurfaceActivity } from '../../hooks/useMediaSurfaceActivity.ts';
import { useInputAccountEpoch } from '../../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { currentDiscoveryScope, isCurrentDiscoveryScope, isCurrentDiscoveryRequest } from '../../services/discoveryViewerScope.ts';
import { Avatar } from '../ui/Avatar.tsx';
import { router } from 'expo-router';
import { Users, Sparkles, CheckCircle, MapPin, MoreHorizontal } from 'lucide-react-native';
import { color, space, radius, type as t, avatar } from '../../theme/tokens.ts';
import { primaryIdentityText, secondaryIdentityText } from '../../lib/displayIdentity.ts';
import {
  fetchCompassSettings,
  fetchCompassTravelerMatches,
  type CompassTravelerResult,
} from '../../services/compass.ts';
import { confirmedFollowStatus, followUser } from '../../services/follows.ts';
import { reportContent } from '../../services/reports.ts'; import { forThisAccount } from '../../services/forThisAccount.ts';
import { blockUser } from '../../services/blocks.ts'; import { codeText, tr } from '../../i18n/index.ts'; import { signOf } from '../../lib/signNames.ts';

interface Props {
  city?: string | null;
  limit?: number;
}

/**
 * The slice of the `discovery_card` Passport projection this card reads.
 * Every field is optional because the server omits whatever this viewer is not
 * entitled to — an absent field is an answer, not an error.
 */
interface CompassPersonCard {
  travelerState?: { label?: string | null } | null;
  availability?:  { openToPlans?: boolean | null } | null;
}

/**
 * CP-02 — the Compass person card, for one traveler, as this viewer may see it.
 * Returns null for every unhappy path (no token, no API base, the fail-closed
 * gate answering 404, a network fault, a body that is not what we expect).
 */
async function fetchCompassPersonCard(userId: string): Promise<CompassPersonCard | null> {
  try {
    const owner = currentDiscoveryScope();
    const { freshToken } = await import('../../services/apiToken.ts');
    const token = (await freshToken()) ?? '';
    const base  = (process.env.EXPO_PUBLIC_API_BASE_URL ?? '').replace(/\/$/, '');
    if (!token || !base || !isCurrentDiscoveryRequest(owner, token)) return null;
    const res = await fetch(`${base}/api/compass/people/${userId}/passport`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    const body = await res.json();
    if (!isCurrentDiscoveryScope(owner)) return null;
    const passport = (body as { passport?: CompassPersonCard } | null)?.passport;
    return passport ?? null;
  } catch {
    return null;
  }
}

/** The one line the card shows from that projection, or null for silence. */
function presenceLineFrom(card: CompassPersonCard | null): string | null {
  if (!card) return null;
  const stateLabel = card.travelerState?.label?.trim();
  if (stateLabel) return stateLabel;
  if (card.availability?.openToPlans === true) return tr('circle.openToPlans');
  return null;
}

function TravelerSkeleton() {
  return (
    <View style={[s.card, s.skeleton]}>
      <View style={[s.skBar, { width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, marginBottom: space.sm, alignSelf: 'center' }]} />
      <View style={[s.skBar, { width: 72, height: 10, marginBottom: 5 }]} />
      <View style={[s.skBar, { width: 56, height: 8, marginBottom: space.sm }]} />
      <View style={[s.skBar, { width: 68, height: 24, borderRadius: radius.md }]} />
    </View>
  );
}

function TravelerCard({ item }: { item: CompassTravelerResult }) {
  const d = item.data;
  const [relationship, setRelationship] = useState<'following' | 'friends' | 'outgoing_pending' | null>(
    d.followStatus === 'following' ? 'following' : d.followStatus === 'requested' ? 'outgoing_pending' : null,
  );
  const followed = relationship === 'following';
  const requested = relationship === 'outgoing_pending';
  const friends = relationship === 'friends';
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const generation = useRef(0);
  useLayoutEffect(() => () => { generation.current++; }, [d.userId]);
  const [inFlight, setInFlight] = useState(false);
  const [hidden, setHidden] = useState(false);
  // CP-02 — the Passport person card for this traveler. Null until it answers,
  // and null forever if the gate refuses: the card simply shows one line less.
  const [presence, setPresence] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const line = presenceLineFrom(await fetchCompassPersonCard(d.userId));
      if (!cancelled) setPresence(line);
    })();
    return () => { cancelled = true; };
  }, [d.userId]);

  const displayName = d.displayName
    ? primaryIdentityText({ displayName: d.displayName })
    : (d.isPrivate ? tr('circle.privateTraveler') : primaryIdentityText({ username: d.username }));
  const usernameSubline = secondaryIdentityText({ displayName: d.displayName, username: d.username });
  const initials = signOf(displayName) ?? displayName.replace(/^@/, '').slice(0, 2).toUpperCase();

  const handleFollow = async () => {
    if (relationship || pending.current) return;
    const scope = currentDiscoveryScope();
    const issued = generation.current;
    pending.current = true;
    setFailed(false);
    setInFlight(true);
    let receipt = null;
    try {
      receipt = await followUser(d.userId);
    } catch {
      // Leave the last confirmed status intact on a failed token refresh.
    }
    if (issued !== generation.current) return;
    setInFlight(false);
    const status = confirmedFollowStatus(d.userId, receipt);
    if (!isCurrentDiscoveryScope(scope)) { pending.current = false; return; }
    if (status) {
      setRelationship(status);
    } else {
      pending.current = false;
      setFailed(true);
      AccessibilityInfo.announceForAccessibility?.(tr('circle.couldNotConfirmTryAgain', { displayName }));
    }
  };

  const handlePress = () => {
    if (!d.isPrivate || followed) {
      router.push(`/profile/${d.userId}` as any);
    }
  };

  const submitReport = async (reason_code: 'spam' | 'harassment' | 'impersonation' | 'other') => {
    const res = await reportContent({ target_type: 'user', target_id: d.userId, reason_code });
    Alert.alert(
      res.ok ? tr('circle.reportSubmitted') : tr('circle.couldNotSubmitReport'),
      res.ok
        ? tr('circle.thanksHelpingKeepCommunitySafe')
        : tr('circle.somethingWentWrongPleaseTryAgainLater'),
    );
  };

  const handleOverflow = () => {
    Alert.alert(
      displayName,
      undefined,
      [
        {
          text: tr('common.report'),
          onPress: forThisAccount(() => {
            Alert.alert(
              tr('circle.reportThisTraveler'),
              tr('circle.whyReportingPerson'),
              [
                { text: tr('circle.spam'),          onPress: forThisAccount(() => submitReport('spam')) },
                { text: tr('circle.harassment'),    onPress: forThisAccount(() => submitReport('harassment')) },
                { text: tr('circle.impersonation'), onPress: forThisAccount(() => submitReport('impersonation')) },
                { text: tr('circle.other'),         onPress: forThisAccount(() => submitReport('other')) },
                { text: tr('common.cancel'), style: 'cancel' as const },
              ],
            );
          }),
        },
        {
          text: tr('common.block'),
          style: 'destructive' as const,
          onPress: forThisAccount(() => {
            Alert.alert(
              tr('circle.block', { displayName }),
              tr('circle.theyWillNotAbleSeeProfileContact'),
              [
                {
                  text: tr('common.block'),
                  style: 'destructive' as const,
                  onPress: forThisAccount(async () => {
                    const res = await blockUser(d.userId);
                    if (res.ok) setHidden(true);
                  }),
                },
                { text: tr('common.cancel'), style: 'cancel' as const },
              ],
            );
          }),
        },
        { text: tr('common.cancel'), style: 'cancel' as const },
      ],
    );
  };

  const btnLabel = friends ? tr('common.friends') : followed ? tr('common.following') : requested ? tr('circle.requested') : d.isPrivate ? tr('circle.request') : tr('common.follow');
  const btnDisabled = relationship !== null || inFlight;
  // What each control says: only what the card shows, never an id.
  const canOpenProfile = !d.isPrivate || followed;
  const identity = d.verified ? tr('circle.verified', { displayName }) : displayName;
  const followA11yLabel = friends ? tr('circle.friendsWith', { displayName })
    : followed ? tr('circle.following2', { displayName })
    : requested ? tr('circle.requestedToFollow', { displayName })
    : d.isPrivate ? tr('circle.requestToFollow', { displayName }) : tr('circle.follow', { displayName });

  if (hidden) return null;

  return (
    // The card keeps its whole-card touch target, but is not one accessibility
    // stop: the name opens the profile, and Follow and More options are reached
    // separately.
    <Pressable
      style={({ pressed }) => [s.card, pressed && { opacity: 0.85 }]}
      onPress={handlePress}
      accessible={false}
    >
      {/* Avatar */}
      <View style={s.avatarWrap}>
        <Avatar uri={d.avatarUrl} name={initials} size={48} />
        {d.verified && (
          <View style={s.verifiedBadge}>
            <CheckCircle size={11} color={color.success} fill={color.paper} />
          </View>
        )}
      </View>

      {/* Name */}
      <Text
        style={s.name}
        numberOfLines={1}
        accessible
        accessibilityRole={canOpenProfile ? 'button' : undefined}
        accessibilityLabel={canOpenProfile ? (d.verified ? tr('circle.openSProfileVerified', { displayName }) : tr('circle.openSProfile2', { displayName })) : identity}
        accessibilityActions={canOpenProfile ? [{ name: 'activate' }] : undefined}
        onAccessibilityAction={(e) => { if (e.nativeEvent.actionName === 'activate') handlePress(); }}
      >{displayName}</Text>

      {/* Username — hidden for unfollowed private profiles */}
      {usernameSubline && !d.isPrivate ? (
        <Text style={s.username} numberOfLines={1}>{usernameSubline}</Text>
      ) : null}

      {/* Passport presence (CP-02) — traveller state or "open to plans", as
          the server's discovery_card projection permits. Absent when it does
          not, and the card says nothing rather than guessing. */}
      {presence ? (
        <Text style={s.presence} numberOfLines={1}>{presence}</Text>
      ) : null}

      {/* City — hidden for unfollowed private profiles */}
      {d.homeCity && !d.isPrivate ? (
        <View style={s.cityRow}>
          <MapPin size={8} color={color.faint} />
          <Text style={s.cityText} numberOfLines={1}>{d.homeCity}</Text>
        </View>
      ) : null}

      {/* Shared interests — hidden for unfollowed private profiles */}
      {!d.isPrivate && d.sharedInterests && d.sharedInterests.length > 0 ? (
        <View style={s.interestRow}>
          <Sparkles size={8} color={color.signal} />
          <Text style={s.interestText} numberOfLines={1}>
            {d.sharedInterests.length > 1 ? tr('circle.twoInterests', { first: codeText(d.sharedInterests[0]), second: codeText(d.sharedInterests[1]) }) : codeText(d.sharedInterests[0])}
          </Text>
        </View>
      ) : (
        <View style={s.reasonRow}>
          <Text style={s.reasonText} numberOfLines={2}>{item.reason}</Text>
        </View>
      )}

      {/* Follow / Requested / Following button */}
      <Pressable
        style={({ pressed }) => [
          s.followBtn,
          relationship && s.followedBtn,
          (inFlight || btnDisabled) && { opacity: 0.7 },
          pressed && !btnDisabled && { opacity: 0.6 },
        ]}
        onPress={handleFollow}
        // Not `disabled`: a disabled Pressable declines the touch and the card
        // underneath would open the profile. handleFollow ignores these taps.
        accessibilityRole="button"
        accessibilityLabel={followA11yLabel}
        accessibilityState={{ disabled: btnDisabled, busy: inFlight }}
      >
        <Text style={[s.followText, relationship && s.followedText]}>
          {btnLabel}
        </Text>
      </Pressable>

      {failed ? <Text style={s.followError}>{tr('circle.couldNotConfirmTryAgain2')}</Text> : null}

      {/* Overflow — report / block */}
      <Pressable
        style={({ pressed }) => [s.overflowBtn, pressed && { opacity: 0.6 }]}
        hitSlop={12}
        onPress={handleOverflow}
        accessibilityRole="button"
        accessibilityLabel={tr('circle.moreOptionsFor', { displayName })}
      >
        <MoreHorizontal size={14} color={color.faint} />
      </Pressable>
    </Pressable>
  );
}

export function CompassTravelerRow({ city, limit = 6 }: Props) {
  const audience = useInputAccountEpoch();
  const { active, epoch } = useMediaSurfaceActivity(() => {});
  return active ? <TravelerMatches key={JSON.stringify([city, limit, audience, epoch])} city={city} limit={limit} /> : null;
}

function TravelerMatches({ city, limit }: Props) {
  const [loading, setLoading] = useState(true);
  const [items, setItems] = useState<CompassTravelerResult[]>([]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      // Settings gate — skip traveler API call if setting is off
      const settingsRes = await fetchCompassSettings();
      if (cancelled) return;
      if (!settingsRes.ok || settingsRes.data?.show_people_recommendations !== true) {
        setLoading(false);
        return;
      }

      const res = await fetchCompassTravelerMatches({ city, limit });
      if (!cancelled) {
        setItems((res.ok && !res.disabled) ? (res.data ?? []) : []);
        setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [city, limit]);

  if (loading) {
    return (
      <View style={s.wrap}>
        <View style={s.header}>
          <Users size={13} color={color.signal} />
          <Text style={s.headerText}>{tr('circle.travelersMayVibe')}</Text>
        </View>
        <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.strip}>
          <TravelerSkeleton />
          <TravelerSkeleton />
          <TravelerSkeleton />
        </ScrollView>
      </View>
    );
  }

  if (items.length === 0) return null;

  return (
    <View style={s.wrap}>
      <View style={s.header}>
        <Users size={13} color={color.signal} />
        <Text style={s.headerText}>{tr('circle.travelersMayVibe')}</Text>
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.strip}>
        {items.map((item) => (
          <TravelerCard key={item.id} item={item} />
        ))}
      </ScrollView>
    </View>
  );
}

const CARD_W = 120;

const s = StyleSheet.create({
  wrap: {
    marginBottom: space.lg,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    paddingHorizontal: space.lg,
    marginBottom: space.sm,
  },
  headerText: {
    ...t.bodyStrong,
    fontSize: 13,
    color: color.ink, flexShrink: 1,
  },
  strip: {
    paddingHorizontal: space.lg,
    gap: space.sm,
  },
  card: {
    width: CARD_W,
    backgroundColor: color.paper,
    borderRadius: radius.lg,
    padding: space.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.haze,
    gap: space.xs,
    alignItems: 'center',
  },
  skeleton: {
    opacity: 0.5,
  },
  skBar: {
    backgroundColor: color.haze,
    borderRadius: 4,
  },
  avatarWrap: {
    position: 'relative',
    marginBottom: space.xs,
  },
  verifiedBadge: {
    position: 'absolute',
    bottom: -1,
    end: -1,
    backgroundColor: color.paper,
    borderRadius: 8,
    padding: 1,
  },
  name: {
    ...t.bodyStrong,
    fontSize: 12,
    color: color.ink,
    textAlign: 'center',
  },
  username: {
    ...t.small,
    fontSize: 10,
    color: color.mute,
    textAlign: 'center',
  },
  presence: {
    ...t.small,
    fontSize: 9,
    color: color.success,
    textAlign: 'center',
  },
  cityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  cityText: {
    ...t.small,
    fontSize: 9,
    color: color.faint,
  },
  interestRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  interestText: {
    ...t.small,
    fontSize: 9,
    color: color.signal,
    fontStyle: 'italic',
    flex: 1,
    textAlign: 'center',
  },
  reasonRow: {
    paddingHorizontal: 2,
  },
  reasonText: {
    ...t.small,
    fontSize: 9,
    color: color.mute,
    textAlign: 'center',
    lineHeight: 13,
    fontStyle: 'italic',
  },
  followBtn: {
    backgroundColor: color.signal,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingVertical: 5,
    marginTop: space.xs,
  },
  followedBtn: {
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: color.haze,
  },
  followText: {
    ...t.small,
    fontSize: 11,
    color: color.onInk,
    fontWeight: '600', textAlign: 'center',
  },
  followError: {
    ...t.small,
    color: color.ink,
    textAlign: 'center',
  },
  followedText: {
    color: color.mute,
  },
  overflowBtn: {
    position: 'absolute',
    top: space.xs,
    end: space.xs,
    padding: 3,
  },
});
