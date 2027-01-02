/**
 * TelegraphRecommendationCard — AI activity recommendation rendered inside
 * a Telegraph thread as an ai_activity_recommendation message.
 *
 * Shows: title, category badge, reason, location context, estimated time,
 * price level, and the actions its host wires (Add to Trip, Save, Share,
 * Not interested, Dismiss). Each action runs once per tap burst; a handler that
 * throws or rejects leaves a message on the card and the action ready to retry.
 */
import React, { useRef, useState } from 'react';
import { AccessibilityInfo, Platform, View, Text, Pressable, StyleSheet } from 'react-native'; import { avatar } from '../theme/tokens.ts';
import { Bookmark, CalendarPlus, Clock, DollarSign, MapPin, Sparkles, ThumbsDown, X } from 'lucide-react-native';
import { PortavaShareIcon } from './icons/PortavaShareIcon.tsx';
import type { TelegraphActivityRecommendation } from '../types/models.ts';
import { corner } from '../theme/brand.ts';
import { useTelegraphTheme, type TelegraphPalette } from '../features/telegraph/theme/telegraphTheme.ts';
import { pressedLook, say } from '../features/telegraph/ui/look.ts';
import { RichText } from './RichText.tsx';

const PRICE_LABEL: Record<string, string> = {
  free: 'Free',
  '$':  '$',
  '$$': '$$',
  '$$$': '$$$',
  '$$$$': '$$$$',
};

type CardAction = 'add' | 'save' | 'share' | 'notInterested' | 'dismiss';

const FAILURE_TEXT: Readonly<Record<CardAction, string>> = {
  add:           'Couldn’t add this to a trip. Try again.',
  save:          'Couldn’t save this. Try again.',
  share:         'Couldn’t share this. Try again.',
  notInterested: 'Couldn’t record that you’re not interested. Try again.',
  dismiss:       'Couldn’t dismiss this. Try again.',
};

/** Taps of one action closer together than this are one tap, even when its handler returns at once. */
const REPEAT_TAP_MS = 600;

/** A handler may return a promise: its action is then busy until the promise settles. */
interface Props {
  rec: TelegraphActivityRecommendation;
  onAddToTrip?: (rec: TelegraphActivityRecommendation) => void;
  onDismiss?: (recId: string) => void;
  onSave?: (rec: TelegraphActivityRecommendation) => void;
  onShare?: (rec: TelegraphActivityRecommendation) => void;
  onNotInterested?: (rec: TelegraphActivityRecommendation) => void;
}

export function TelegraphRecommendationCard({ rec, onAddToTrip, onDismiss, onSave, onShare, onNotInterested }: Props) {
  const { palette, styles } = useTelegraphTheme(makeStyles);

  // Everything below is keyed by recommendation, so a card re-used for another
  // one never shows, blocks or fails on behalf of the one it replaced.
  const recKey = rec.id ?? rec.title;
  // A ref, not state: the second tap of a burst arrives before any re-render.
  const taps = useRef(new Map<string, { at: number; running: boolean }>());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [failures, setFailures] = useState<Readonly<Record<string, CardAction | undefined>>>({});
  const failure = failures[recKey];

  const isBusy = (action: CardAction) => busy.has(`${action}:${recKey}`);

  const run = (action: CardAction, handler: () => unknown) => {
    const key = `${action}:${recKey}`;
    const last = taps.current.get(key);
    // abs: a device clock set backwards must not hold the action shut.
    if (last && (last.running || Math.abs(Date.now() - last.at) < REPEAT_TAP_MS)) return;
    const tap = { at: Date.now(), running: true };
    taps.current.set(key, tap);
    setFailures((prev) => (prev[recKey] ? { ...prev, [recKey]: undefined } : prev));

    const fail = () => {
      tap.running = false; // ready to retry once the burst that failed is over
      setFailures((prev) => ({ ...prev, [recKey]: action }));
      // Android reads the live region below; iOS has none.
      if (Platform.OS === 'ios') {
        try { AccessibilityInfo.announceForAccessibility(FAILURE_TEXT[action]); } catch { /* not available */ }
      }
    };

    let result: unknown;
    try {
      result = handler();
    } catch {
      fail();
      return;
    }
    if (typeof (result as PromiseLike<unknown> | undefined)?.then !== 'function') {
      tap.running = false;
      return;
    }
    setBusy((prev) => new Set(prev).add(key));
    Promise.resolve(result).then(() => { tap.running = false; }, fail).then(() => {
      setBusy((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    });
  };

  /** What every action button shares: its role, and disabled + busy while it runs. */
  const buttonProps = (action: CardAction, handler: () => unknown) => ({
    accessibilityRole: 'button' as const,
    accessibilityState: { disabled: isBusy(action), busy: isBusy(action) },
    disabled: isBusy(action),
    onPress: () => run(action, handler),
  });

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          <View style={styles.kindRow}>
            <Sparkles size={15} strokeWidth={2.2} color={palette.mute} />
            <Text style={styles.kind}>Telegraph · {rec.category.charAt(0).toUpperCase() + rec.category.slice(1)}</Text>
          </View>
          <Text style={styles.title} numberOfLines={3}>{rec.title}</Text>
        </View>
        {onDismiss && (
          <Pressable
            style={({ pressed }) => [styles.iconBtn, isBusy('dismiss') && styles.busy, pressed && pressedLook]}
            hitSlop={2}
            accessibilityLabel={`Dismiss ${rec.title}`}
            {...buttonProps('dismiss', () => onDismiss(rec.id))}
          >
            <X size={18} strokeWidth={2.3} color={palette.recvText} />
          </Pressable>
        )}
      </View>

      {/* Reason — RichText renders tappable @mention and #hashtag spans when present */}
      <RichText
        content={rec.reason}
        tags={rec.tagSpans}
        hashtagUsages={rec.hashtagSpans}
        mentionColor={palette.recvText}
        hashtagColor={palette.recvText}
        style={styles.reason}
      />

      {/* Meta row */}
      <View style={styles.meta}>
        {rec.locationContext ? (
          <View style={styles.metaItem}>
            <MapPin size={15} strokeWidth={2.2} color={palette.mute} />
            <Text style={styles.metaText} numberOfLines={2}>{rec.locationContext}</Text>
          </View>
        ) : null}
        {rec.estimatedTime ? (
          <View style={styles.metaItem}>
            <Clock size={15} strokeWidth={2.2} color={palette.mute} />
            <Text style={styles.metaText}>{rec.estimatedTime}</Text>
          </View>
        ) : null}
        {rec.priceLevel ? (
          <View style={styles.metaItem}>
            <DollarSign size={15} strokeWidth={2.2} color={palette.mute} />
            <Text style={styles.metaText}>{PRICE_LABEL[rec.priceLevel] ?? rec.priceLevel}</Text>
          </View>
        ) : null}
      </View>

      {/* Actions */}
      {(onAddToTrip || onSave || onShare || onNotInterested) && (
        <View style={styles.actions}>
          {onAddToTrip && (
            <Pressable
              style={({ pressed }) => [styles.addBtn, isBusy('add') && styles.busy, pressed && pressedLook]}
              accessibilityLabel="Add to Trip"
              {...buttonProps('add', () => onAddToTrip(rec))}
            >
              <CalendarPlus size={17} strokeWidth={2.2} color={palette.mainOn} />
              <Text style={styles.addBtnText}>Add to Trip</Text>
            </Pressable>
          )}
          {onSave && (
            <Pressable
              style={({ pressed }) => [styles.iconBtn, isBusy('save') && styles.busy, pressed && pressedLook]}
              hitSlop={2}
              accessibilityLabel={`Save ${rec.title}`}
              {...buttonProps('save', () => onSave(rec))}
            >
              <Bookmark size={18} strokeWidth={2.2} color={palette.recvText} />
            </Pressable>
          )}
          {onShare && (
            <Pressable
              style={({ pressed }) => [styles.iconBtn, isBusy('share') && styles.busy, pressed && pressedLook]}
              hitSlop={2}
              accessibilityLabel="Share this recommendation"
              {...buttonProps('share', () => onShare(rec))}
            >
              <PortavaShareIcon size={18} color={palette.recvText} />
            </Pressable>
          )}
          {onNotInterested && (
            <Pressable
              style={({ pressed }) => [styles.iconBtn, isBusy('notInterested') && styles.busy, pressed && pressedLook]}
              hitSlop={2}
              accessibilityLabel={`Not interested in ${rec.title}`}
              {...buttonProps('notInterested', () => onNotInterested(rec))}
            >
              <ThumbsDown size={18} strokeWidth={2.2} color={palette.recvText} />
            </Pressable>
          )}
        </View>
      )}

      {failure ? (
        <Text style={styles.failure} accessibilityRole="alert" accessibilityLiveRegion="polite">
          {FAILURE_TEXT[failure]}
        </Text>
      ) : null}
    </View>
  );
}

// census T123/T124: the scheme's colours; one main action in ink, the smaller ones round beside it.
const makeStyles = (p: TelegraphPalette) => StyleSheet.create({
  card: { backgroundColor: p.recvBubble, borderRadius: corner.ticket, padding: 16, gap: 10, maxWidth: 340, alignSelf: 'flex-start' },
  header: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  headerLeft: { flex: 1, gap: 4 },
  kindRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  kind: { ...say.small, fontWeight: '600', color: p.mute, flexShrink: 1 },
  title: { ...say.title, color: p.recvText },
  reason: { ...say.body, color: p.recvText },
  meta: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 4 },
  metaItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  metaText: { ...say.small, color: p.mute, flexShrink: 1 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 2 },
  addBtn: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 7, backgroundColor: p.main, borderRadius: 22, paddingHorizontal: 18, marginRight: 2 },
  addBtnText: { ...say.button, color: p.mainOn },
  busy: { opacity: 0.5 },
  failure: { ...say.small, color: p.danger },
  iconBtn: { width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2, backgroundColor: p.scheme === 'dark' ? p.chipFill : p.surfaceRaised, alignItems: 'center', justifyContent: 'center' },
});
