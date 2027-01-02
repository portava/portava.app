/**
 * CompassTelegraphTray — bottom sheet for the Ask Compass chip in Telegraph.
 *
 * Shows up to 4 Compass recommendation cards relevant to the current chat
 * thread. Each card has a "Share to chat" button that the user must tap
 * explicitly to send the card as a message — no card is sent automatically.
 *
 * Privacy: the tray calls the backend telegraph surface endpoint; the backend
 * filters to public-only items accessible to all thread participants.
 *
 * Empty state: "No suggestions right now" with a dismiss button — no fake cards.
 * Unavailable state (flag off or error): shows a brief notice and dismisses.
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  ActivityIndicator,
  ScrollView,
} from 'react-native';
import { Modal } from './ui/Modal.tsx';
import { CachedImage } from './CachedImage.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CalendarDays, Check, Compass, Gem, MapPin, Send, Sparkles, type LucideIcon } from 'lucide-react-native';
import { icon } from '../theme/tokens.ts';
import { useTelegraphTheme, type TelegraphPalette } from '../features/telegraph/theme/telegraphTheme.ts';
import { makeSheetLook, pressedLook, say } from '../features/telegraph/ui/look.ts';
import { SheetHead } from '../features/telegraph/ui/SheetParts.tsx';
import { fetchCompassTelegraphCards, type CompassTelegraphCard } from '../services/compass.ts'; import { compassShareRef } from '../features/telegraph/sharing/shareApi.ts';

const TYPE_LABELS: Record<string, string> = {
  event:      'Event',
  place:      'Place',
  hidden_gem: 'Hidden Gem',
  activity:   'Activity',
};

function typeLabel(type: string): string {
  return TYPE_LABELS[type] ?? type.charAt(0).toUpperCase() + type.slice(1);
}

/** The mark of a card without a picture. */
const TYPE_ICON: Record<string, LucideIcon> = { event: CalendarDays, place: MapPin, hidden_gem: Gem, activity: Sparkles };

export interface CompassTelegraphTrayProps {
  visible:     boolean;
  threadId:    string;
  onDismiss:   () => void;
  onShareCard: (card: CompassTelegraphCard) => void;
}

export function CompassTelegraphTray({
  visible,
  threadId,
  onDismiss,
  onShareCard,
}: CompassTelegraphTrayProps) {
  const insets = useSafeAreaInsets();
  const { palette, styles: s } = useTelegraphTheme(makeStyles);
  const [cards, setCards]           = useState<CompassTelegraphCard[]>([]);
  const [city, setCity]             = useState<string | null>(null);
  const [loading, setLoading]       = useState(false);
  const [sharedId, setSharedId]     = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!threadId) return;
    setLoading(true);
    setCards([]);
    setCity(null);
    try {
      const result = await fetchCompassTelegraphCards(threadId);
      if (result.ok && result.cards) {
        setCards(result.cards);
        setCity(result.city ?? null);
      }
    } finally {
      setLoading(false);
    }
  }, [threadId]);

  useEffect(() => {
    if (visible) {
      setSharedId(null);
      setSelectedId(null);
      load();
    }
  }, [visible, load]);

  function handleShare(card: CompassTelegraphCard) {
    setSharedId(card.id);
    onShareCard(card);
    setTimeout(() => {
      onDismiss();
    }, 300);
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onDismiss}
    >
      <Pressable accessible={false} style={s.overlay} onPress={onDismiss} />
      <View style={[s.sheet, { paddingBottom: Math.max(insets.bottom + 12, 20) }]}>
        <SheetHead title="Ask Compass" onClose={onDismiss} closeLabel="Close recommendations" />
        {city ? (
          <View style={s.cityRow}>
            <MapPin size={icon.s16} strokeWidth={2.2} color={palette.recvText} />
            <Text style={s.cityLabel}>{city}</Text>
          </View>
        ) : null}

        <Text style={s.subtitle}>
          {cards.length === 0 || cards.some(compassShareRef) ? 'Tap a card to preview, then share it to the chat.' : 'Tap a card to preview it.'}
        </Text>

        {/* Content */}
        {loading ? (
          <View style={s.emptyWrap}>
            <ActivityIndicator size="small" color={palette.mute} />
            <Text style={s.emptyText}>Finding suggestions…</Text>
          </View>
        ) : cards.length === 0 ? (
          <View style={s.emptyWrap}>
            <Text style={s.emptyTitle}>No suggestions right now</Text>
            <Text style={s.emptyBody}>
              Compass couldn't find relevant recommendations for this chat. Try again later.
            </Text>
            <Pressable accessibilityRole="button" style={({ pressed }) => [s.dismissBtn, pressed && pressedLook]} onPress={onDismiss}>
              <Text style={s.dismissBtnText}>Dismiss</Text>
            </Pressable>
          </View>
        ) : (
          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={s.cardList}
          >
            {cards.map((card) => (
              <CardRow
                key={card.id}
                card={card}
                isSelected={selectedId === card.id}
                isShared={sharedId === card.id}
                onSelect={() => setSelectedId(card.id)}
                onShare={handleShare}
              />
            ))}
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}

function CardRow({
  card,
  isSelected,
  isShared,
  onSelect,
  onShare,
}: {
  card:       CompassTelegraphCard;
  isSelected: boolean;
  isShared:   boolean;
  onSelect:   () => void;
  onShare:    (card: CompassTelegraphCard) => void;
}) {
  const { palette, styles: cr } = useTelegraphTheme(makeCardStyles);
  const Mark = TYPE_ICON[card.type] ?? Compass;

  return (
    <View style={[cr.card, isSelected && cr.cardSelected]}>
      {/* Image (optional) */}
      <Pressable accessible={false} onPress={onSelect}>
        {card.imageUrl ? (
          <CachedImage source={{ uri: card.imageUrl }} style={cr.image} resizeMode="cover" />
        ) : (
          <View style={[cr.image, cr.imageFallback]}>
            <Mark size={icon.s26} strokeWidth={2} color={palette.recvText} />
          </View>
        )}
      </Pressable>
      <View style={cr.body}>
        <Pressable
          style={({ pressed }) => [{ gap: 3 }, pressed && pressedLook]}
          onPress={onSelect}
          accessibilityRole="button"
          accessibilityLabel={`Preview ${card.title ?? card.category ?? typeLabel(card.type)}`} accessibilityValue={{ text: [typeLabel(card.type), card.city, card.description].filter(Boolean).join(', ') }}
        >
          <Text style={cr.typeText} numberOfLines={1}>
            <Text>{typeLabel(card.type)}</Text>
            {card.city ? <Text>{` · ${card.city}`}</Text> : null}
          </Text>

          <Text style={cr.title} numberOfLines={2}>
            {card.title ?? card.category ?? typeLabel(card.type)}
          </Text>

          {card.description ? (
            <Text style={cr.desc} numberOfLines={isSelected ? undefined : 2}>{card.description}</Text>
          ) : null}
        </Pressable>
        {isSelected && compassShareRef(card) && (
          <Pressable
            accessibilityRole="button"
            style={({ pressed }) => [cr.shareBtn, isShared && cr.shareBtnSent, pressed && pressedLook]}
            onPress={() => onShare(card)}
            disabled={isShared}
          >
            {isShared ? <Check size={icon.s18} strokeWidth={2.4} color={palette.recvText} /> : <Send size={icon.s16} strokeWidth={2.3} color={palette.mainOn} />}
            <Text style={[cr.shareBtnText, isShared && cr.shareBtnTextSent]}>
              {isShared ? 'Shared' : 'Share to chat'}
            </Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

const makeStyles = (p: TelegraphPalette) => {
  const look = makeSheetLook(p);
  return StyleSheet.create({
    overlay: look.overlay, sheet: look.sheet,
    cityRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: -6, marginBottom: 6 },
    cityLabel: { ...say.label, color: p.recvText },
    subtitle: look.intro,
    emptyWrap: { alignItems: 'flex-start', paddingVertical: 12, gap: 8 },
    emptyTitle: { ...say.title, color: p.recvText },
    emptyText: { ...say.body, color: p.mute },
    emptyBody: { ...say.body, color: p.mute },
    dismissBtn: { ...look.main, alignSelf: 'stretch', marginTop: 14 },
    dismissBtnText: look.mainText,
    cardList: { gap: 10, paddingBottom: 12 },
  });
};

const makeCardStyles = (p: TelegraphPalette) => StyleSheet.create({
  card: { flexDirection: 'row', gap: 14, backgroundColor: p.soft, borderRadius: 22, padding: 10, borderWidth: 2, borderColor: p.soft },
  cardSelected: { borderColor: p.main },
  image: { width: 92, height: 92, borderRadius: 14, overflow: 'hidden' },
  imageFallback: { alignItems: 'center', justifyContent: 'center', backgroundColor: p.surfaceRaised },
  body: { flex: 1, minWidth: 0, paddingVertical: 4, paddingRight: 6, gap: 10 },
  typeText: { ...say.small, color: p.mute },
  title: { ...say.name, color: p.recvText },
  desc: { ...say.body, fontSize: 14, lineHeight: 19, color: p.mute },
  shareBtn: { minHeight: 44, borderRadius: 22, flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start', backgroundColor: p.main, paddingHorizontal: 18 },
  shareBtnSent: { backgroundColor: p.surfaceRaised },
  shareBtnText: { ...say.button, color: p.mainOn },
  shareBtnTextSent: { color: p.recvText },
});
