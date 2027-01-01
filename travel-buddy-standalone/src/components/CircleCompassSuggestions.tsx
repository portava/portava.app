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
} from 'react-native';
import { router } from 'expo-router';
import { Users, Radio, MapPin } from 'lucide-react-native';
import { getCompassSuggestions, type CompassCircleCard } from '../services/circle.ts';
import { useSession } from '../context/SessionContext.tsx';
import { brand, corner, voice } from '../theme/brand.ts';
import { TicketShape } from './ui/Ticket.tsx'; import { spokenValue } from '../lib/spokenValue.ts';

const MAX_CARDS = 3;

const CARD_ICONS = { circle_active: Radio, turn_on_circle: Users, set_meeting_point: MapPin } as const;

/** The ticket of the logo behind what the card is about. */
function CardIcon({ cardType }: { cardType: CompassCircleCard['cardType'] }) {
  const Icon = CARD_ICONS[cardType] ?? Users;
  return (
    <View style={styles.icon}>
      <View style={StyleSheet.absoluteFill}><TicketShape width={50} height={36} tilted /></View>
      <View><Icon size={20} strokeWidth={2.2} color={brand.ink} /></View>
    </View>
  );
}

function subLabel(card: CompassCircleCard): string {
  switch (card.cardType) {
    case 'circle_active': {
      const n = card.metadata.activeCount ?? 0;
      return n === 1 ? '1 member sharing now' : `${n} members sharing now`;
    }
    case 'turn_on_circle': {
      const n = card.metadata.othersActiveCount ?? 0;
      return n > 0
        ? `${n} member${n > 1 ? 's' : ''} already active`
        : 'Enable location sharing with your group';
    }
    case 'set_meeting_point':
      return 'No meeting point set yet';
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
    case 'circle_active': return { label: "See who's here", isHost: false };
    case 'set_meeting_point': return { label: 'Set meeting point', isHost: true };
    default: return { label: 'Open Circle', isHost: false };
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
    <Pressable style={({ pressed }) => [styles.row, pressed && styles.pressed]} onPress={handleOpen} accessibilityRole="button"
      accessibilityLabel={`${action.label}: ${card.contextTitle}`} accessibilityValue={spokenValue(subLabel(card))}>
      <CardIcon cardType={card.cardType} />
      <View style={styles.rowBody}>
        <Text style={styles.rowTitle} numberOfLines={2}>{card.contextTitle}</Text>
        <Text style={styles.rowSub} numberOfLines={2}>{subLabel(card)}</Text>
        <View style={styles.inviteBtn}>
          <Text style={styles.inviteBtnText}>{action.label}</Text>
        </View>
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
        <Text accessibilityRole="header" style={styles.title}>Suggested for your Circle</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Manage Circle" style={styles.manage} onPress={() => router.push('/circle' as any)} hitSlop={8}>
          <Text style={styles.seeAll}>Manage →</Text>
        </Pressable>
      </View>
      {cards.map((c, i) => (
        <View key={`${c.contextType}-${c.contextId}-${c.cardType}`}>
          {i > 0 && <View style={styles.divider} />}
          <CardRow card={c} />
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { marginTop: 36, marginHorizontal: 16, paddingTop: 24, paddingBottom: 10, borderRadius: corner.card, backgroundColor: brand.ink },
  header: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', columnGap: 12, paddingHorizontal: 22, paddingBottom: 6 },
  title: { ...voice.section, color: brand.paper, flexGrow: 1, flexShrink: 1, flexBasis: 190 },
  manage: { minHeight: 44, justifyContent: 'center' },
  seeAll: { ...voice.button, fontSize: 15, color: brand.accent },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 18, paddingHorizontal: 22, paddingVertical: 18 },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  icon: { width: 50, height: 36, alignItems: 'center', justifyContent: 'center' },
  rowBody: { flex: 1, alignItems: 'flex-start', gap: 2 },
  rowTitle: { ...voice.card, fontSize: 18, lineHeight: 23, color: brand.paper },
  rowSub: { fontSize: 14, lineHeight: 19, letterSpacing: -0.15, color: brand.onInk },
  inviteBtn: { minHeight: 44, marginTop: 12, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 18, paddingVertical: 10, backgroundColor: brand.paper },
  inviteBtnText: { ...voice.button, fontSize: 15, color: brand.ink },
  divider: { height: 1, backgroundColor: brand.inkLine, marginHorizontal: 22 },
});
