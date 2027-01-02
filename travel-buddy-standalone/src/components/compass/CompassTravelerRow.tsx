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
  AccessibilityInfo, View, Text, ScrollView, Pressable, StyleSheet,
} from 'react-native';
import { useMediaSurfaceActivity } from '../../hooks/useMediaSurfaceActivity.ts';
import { useInputAccountEpoch } from '../../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { currentDiscoveryScope, isCurrentDiscoveryScope, isCurrentDiscoveryRequest } from '../../services/discoveryViewerScope.ts';
import { Avatar } from '../ui/Avatar.tsx';
import { router } from 'expo-router';
import { UserOverflowMenu } from '../interaction/UserOverflowMenu.tsx';
import { brand, corner, voice } from '../../theme/brand.ts';
import { ShimmerBox } from '../ui/ShimmerBox.tsx';
import { VerifiedStamp } from '../ui/VerifiedStamp.tsx';
import { primaryIdentityText, secondaryIdentityText } from '../../lib/displayIdentity.ts';
import {
  fetchCompassSettings,
  fetchCompassTravelerMatches,
  type CompassTravelerResult,
} from '../../services/compass.ts';
import { confirmedFollowStatus, followUser } from '../../services/follows.ts';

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
  if (card.availability?.openToPlans === true) return 'Open to plans';
  return null;
}

const FACE = 92;

function TravelerSkeleton() {
  return (
    <View style={s.card}>
      <ShimmerBox width={FACE} height={FACE} borderRadius={FACE / 2} />
      <ShimmerBox width={112} height={17} borderRadius={9} style={{ marginTop: 14 }} />
      <ShimmerBox width={84} height={12} borderRadius={6} style={{ marginTop: 8 }} />
      <ShimmerBox width="100%" height={46} borderRadius={23} style={{ marginTop: 'auto' }} />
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
    : (d.isPrivate ? 'Private Traveler' : primaryIdentityText({ username: d.username }));
  const usernameSubline = secondaryIdentityText({ displayName: d.displayName, username: d.username });
  const initials = displayName.replace(/^@/, '').slice(0, 2).toUpperCase();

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
      AccessibilityInfo.announceForAccessibility?.(`${displayName}. Could not confirm. Try again.`);
    }
  };

  const handlePress = () => {
    if (!d.isPrivate || followed) {
      router.push(`/profile/${d.userId}` as any);
    }
  };

  const btnLabel = friends ? 'Friends' : followed ? 'Following' : requested ? 'Requested' : d.isPrivate ? 'Request' : 'Follow';
  const btnDisabled = relationship !== null || inFlight;
  // What each control says: only what the card shows, never an id.
  const canOpenProfile = !d.isPrivate || followed;
  const identity = d.verified ? `${displayName}, verified` : displayName;
  const followA11yLabel = friends ? `Friends with ${displayName}`
    : followed ? `Following ${displayName}`
    : requested ? `Requested to follow ${displayName}`
    : d.isPrivate ? `Request to follow ${displayName}` : `Follow ${displayName}`;

  if (hidden) return null;

  return (
    // The card keeps its whole-card touch target, but is not one accessibility
    // stop: the name opens the profile, and Follow and More options are reached
    // separately. The menu stands beside the card and not in it, so that nothing
    // pressed in its sheets can reach the card.
    <View>
    <Pressable
      style={({ pressed }) => [s.card, pressed && s.pressed]}
      onPress={handlePress}
      accessible={false}
    >
      {/* Avatar */}
      <View>
        <Avatar uri={d.avatarUrl} name={initials} size={FACE} style={s.face} />
        {d.verified && (
          <View style={s.verifiedBadge}>
            <VerifiedStamp size="md" />
          </View>
        )}
      </View>

      {/* Name */}
      <Text
        style={s.name}
        numberOfLines={1}
        accessible
        accessibilityRole={canOpenProfile ? 'button' : undefined}
        accessibilityLabel={canOpenProfile ? `Open ${displayName}'s profile${d.verified ? ', verified' : ''}` : identity}
        accessibilityActions={canOpenProfile ? [{ name: 'activate' }] : undefined}
        onAccessibilityAction={(e) => { if (e.nativeEvent.actionName === 'activate') handlePress(); }}
      >{displayName}</Text>

      {/* Username — hidden for unfollowed private profiles */}
      {usernameSubline && !d.isPrivate ? (
        <Text style={s.quiet} numberOfLines={1}>{usernameSubline}</Text>
      ) : null}

      {/* Passport presence (CP-02) — traveller state or "open to plans", as
          the server's discovery_card projection permits. Absent when it does
          not, and the card says nothing rather than guessing. */}
      {presence ? (
        <Text style={s.presence} numberOfLines={1}>{presence}</Text>
      ) : null}

      {/* City — hidden for unfollowed private profiles */}
      {d.homeCity && !d.isPrivate ? (
        <Text style={s.quiet} numberOfLines={1}>{d.homeCity}</Text>
      ) : null}

      {/* Shared interests — hidden for unfollowed private profiles */}
      {!d.isPrivate && d.sharedInterests && d.sharedInterests.length > 0 ? (
        <Text style={s.why} numberOfLines={2}>{d.sharedInterests.slice(0, 2).join(', ')}</Text>
      ) : (
        <Text style={s.why} numberOfLines={2}>{item.reason}</Text>
      )}

      {/* Follow / Requested / Following button */}
      <Pressable
        style={({ pressed }) => [
          s.followBtn,
          relationship && s.followedBtn,
          inFlight && { opacity: 0.7 },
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

      {failed ? <Text style={s.followError}>Could not confirm. Try again.</Text> : null}

    </Pressable>
    <View style={s.overflow}>
      <UserOverflowMenu userId={d.userId} displayName={displayName} onBlockSuccess={() => setHidden(true)} iconColor={brand.ink} iconSize={22} roomy />
    </View>
    </View>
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
        <Text style={s.header} accessibilityRole="header">Travelers You May Vibe With</Text>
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
      <Text style={s.header} accessibilityRole="header">Travelers You May Vibe With</Text>
      <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.strip}>
        {items.map((item) => (
          <TravelerCard key={item.id} item={item} />
        ))}
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { paddingTop: 10, paddingBottom: 18 },
  header: { ...voice.section, color: brand.ink, paddingHorizontal: 20, paddingBottom: 14 },
  strip: { paddingHorizontal: 20, gap: 10 },
  card: { width: 172, minHeight: 272, flexGrow: 1, padding: 16, borderRadius: corner.card, backgroundColor: brand.soft, alignItems: 'flex-start' },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  face: { backgroundColor: brand.tint },
  verifiedBadge: { position: 'absolute', bottom: 2, right: -2, padding: 2, borderRadius: 14, backgroundColor: brand.soft },
  name: { ...voice.card, fontSize: 19, lineHeight: 23, color: brand.ink, marginTop: 12, alignSelf: 'stretch' },
  quiet: { fontSize: 14, lineHeight: 19, letterSpacing: -0.2, color: brand.secondary },
  presence: { fontSize: 14, lineHeight: 19, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },
  why: { fontSize: 14, lineHeight: 19, letterSpacing: -0.2, color: brand.ink, marginBottom: 14 },
  followBtn: { alignSelf: 'stretch', minHeight: 46, marginTop: 'auto', borderRadius: 23, paddingHorizontal: 12, paddingVertical: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.ink },
  followedBtn: { backgroundColor: brand.paper },
  followText: { ...voice.button, fontSize: 15, color: brand.paper },
  followedText: { color: brand.ink },
  followError: { fontSize: 14, lineHeight: 19, letterSpacing: -0.2, color: brand.ink, marginTop: 8 },
  overflow: { position: 'absolute', top: 8, right: 8 },
});
