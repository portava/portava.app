/**
 * CircleCompassSuggestions — "Suggested for your Circle" feed card.
 *
 * Calls GET /api/circle/compass-suggestions (via getCompassSuggestions) and
 * surfaces actionable Circle prompts in the Compass/Pulse "For You" feed.
 * Suppressed entirely when the cards array is empty.
 * Guarded by the find_your_circle_enabled feature flag (via useCircleFlag).
 *
 * Each card row maps to one CompassCircleCard returned by the endpoint.
 * Tapping a row or its button opens the /circle-presence screen for that
 * context. The button names what that screen offers for the card's type (it
 * used to say "Invite" for every type, and the screen has no invite at all).
 */
import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  Image,
} from 'react-native';
import { router } from 'expo-router';
import { Users, Radio, MapPin } from 'lucide-react-native';
import { getCompassSuggestions, type CompassCircleCard } from '../services/circle.ts';
import { useSession } from '../context/SessionContext.tsx';
import { color, space, radius, type as t, avatar } from '../theme/tokens.ts'; import { tr } from '../i18n/index.ts';

const MAX_CARDS = 3;

function AvatarIcon({ cardType }: { cardType: CompassCircleCard['cardType'] }) {
  const bg =
    cardType === 'circle_active' ? color.signal + '18'
    : cardType === 'turn_on_circle' ? '#8B5CF618'
    : '#F59E0B18';

  return (
    <View style={[styles.avatarWrap, { backgroundColor: bg }]}>
      {cardType === 'circle_active' && <Radio size={18} color={color.signal} />}
      {cardType === 'turn_on_circle' && <Users size={18} color="#8B5CF6" />}
      {cardType === 'set_meeting_point' && <MapPin size={18} color="#F59E0B" />}
    </View>
  );
}

function subLabel(card: CompassCircleCard): string {
  switch (card.cardType) {
    case 'circle_active': {
      const n = card.metadata.activeCount ?? 0;
      return tr('circle.membersSharingNow', { count: n });
    }
    case 'turn_on_circle': {
      const n = card.metadata.othersActiveCount ?? 0;
      return n > 0
        ? tr('circle.membersAlreadyActive', { count: n })
        : tr('circle.enableLocationSharingGroup');
    }
    case 'set_meeting_point':
      return tr('circle.noMeetingPointSetYet');
    default:
      return '';
  }
}

interface CardRowProps {
  card: CompassCircleCard;
}

/**
 * What the Circle screen offers for each card type, named on the button.
 * set_meeting_point is sent only to the context's host (server: GET
 * /api/circle/compass-suggestions), so it opens the screen with the host's
 * "Update meeting point" action shown; the server still checks the host.
 */
function cardAction(card: CompassCircleCard): { label: string; isHost: boolean } {
  switch (card.cardType) {
    case 'circle_active': return { label: tr('circle.seeWhosHere'), isHost: false };
    case 'set_meeting_point': return { label: tr('circle.setMeetingPoint'), isHost: true };
    default: return { label: tr('circle.openCircle'), isHost: false };
  }
}

function CardRow({ card }: CardRowProps) {
  const action = cardAction(card);
  function handleOpen() {
    router.push({
      pathname: '/circle-presence',
      params: {
        contextType: card.contextType,
        contextId: card.contextId,
        contextLabel: card.contextTitle,
        ...(action.isHost ? { isHost: 'true' } : {}),
      },
    } as any);
  }

  return (
    <Pressable style={styles.row} onPress={handleOpen} accessibilityRole="button"
      accessibilityLabel={tr('ui.labelAndValue', { label: action.label, value: card.contextTitle })}>
      <AvatarIcon cardType={card.cardType} />
      <View style={styles.rowBody}>
        <Text style={styles.rowTitle} numberOfLines={1}>{card.contextTitle}</Text>
        <Text style={styles.rowSub} numberOfLines={1}>{subLabel(card)}</Text>
      </View>
      <View style={styles.inviteBtn}>
        <Text style={styles.inviteBtnText}>{action.label}</Text>
      </View>
    </Pressable>
  );
}

export function CircleCompassSuggestions({ refreshKey = 0 }: { refreshKey?: number } = {}) {
  const { isAuthed, userId } = useSession();
  const [cards, setCards] = useState<CompassCircleCard[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let current = true;
    setCards([]);
    if (isAuthed && userId) {
      setLoading(true);
      void getCompassSuggestions().then(result => {
        if (current && result.ok) setCards((result.data.cards ?? []).slice(0, MAX_CARDS));
      }).catch(() => {}).finally(() => { if (current) setLoading(false); });
    }
    return () => { current = false; };
  }, [isAuthed, userId, refreshKey]);

  if (!isAuthed) return null;
  if (loading) return null;
  if (cards.length === 0) return null;

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Users size={16} color={color.ink} />
        <Text style={styles.title}>{tr('circle.suggestedForYourCircle')}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('circle.manageCircle')} onPress={() => router.push('/circle' as any)} hitSlop={8}>
          <Text style={styles.seeAll}>{tr('circle.manage')}</Text>
        </Pressable>
      </View>
      <View style={styles.card}>
        {cards.map((c, i) => (
          <View key={`${c.contextType}-${c.contextId}-${c.cardType}`}>
            {i > 0 && <View style={styles.divider} />}
            <CardRow card={c} />
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    marginTop: space.xl,
    marginHorizontal: space.lg,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginBottom: space.md,
  },
  title: {
    ...t.title,
    color: color.ink,
    fontSize: 17,
    flex: 1,
  },
  seeAll: {
    ...t.small,
    color: color.signal,
    fontWeight: '700',
  },
  card: {
    backgroundColor: color.paperRaised,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.md,
    paddingVertical: 12,
    gap: space.md,
  },
  avatarWrap: {
    width: avatar.s40, height: avatar.s40,
    borderRadius: avatar.s40 / 2,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  rowBody: {
    flex: 1,
    gap: 2,
  },
  rowTitle: {
    ...t.bodyStrong,
    color: color.ink,
    fontSize: 14,
  },
  rowSub: {
    ...t.small,
    color: color.mute,
    fontSize: 11,
  },
  inviteBtn: {
    backgroundColor: color.deep,
    borderRadius: radius.pill,
    paddingHorizontal: 14,
    paddingVertical: 7,
    maxWidth: '48%',
  },
  inviteBtnText: {
    ...t.bodyStrong,
    color: '#fff',
    fontSize: 13,
  },
  divider: {
    height: 1,
    backgroundColor: color.haze,
    marginHorizontal: space.md,
  },
});
