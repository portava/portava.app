/**
 * CompassFeedbackMenu — ⋯ feedback menu for Compass-backed cards.
 *
 * Action list (per spec):
 *   Why am I seeing this? · Not Now · More Like This · Not Interested ·
 *   Hide This · Wrong City · Already Went · Not Safe · Too Expensive ·
 *   Wrong Vibe · Hide this category · Mute #topic · Report
 *
 * The two last ones are saved with the preferences, not as feedback on this one
 * card, so that the page Compass Preferences can take them back (useHideRows).
 *
 * Optimistic UX: dismissing actions call onDismiss() IMMEDIATELY (before API)
 * so the card vanishes at once. If the API fails, onRestore?() is called to
 * put the card back. Only confirmed actions get success feedback.
 *
 * "Report" routes to the existing moderation endpoint (reportContent) AND
 * logs the action to the Compass feedback endpoint.
 */
import React, { useState, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import {
  View, Text, Pressable, StyleSheet, Platform, Animated, ScrollView,
} from 'react-native';
import { Modal } from '../ui/Modal.tsx';
import { SheetEnd, SheetHandle, SheetHeader, SheetRow, sheetLook } from '../ui/SheetParts.tsx';
import {
  MoreHorizontal, HelpCircle, ThumbsUp, XCircle, EyeOff,
  MapPin, CheckCircle, ShieldOff, DollarSign, Meh, Flag, Clock, BellOff, type LucideIcon,
} from 'lucide-react-native';
import { brand } from '../../theme/brand.ts';
import { shadow } from '../../theme/tokens.ts';
import { useCompassFeedback } from '../../hooks/compass/useCompassFeedback.ts';
import { postCompassAnalyticsEvent, COMPASS_ENGINE_VERSION } from '../../services/compass.ts';
import { reportGem } from '../../services/hiddenGems.ts';
import { reportContent } from '../../services/reports.ts';
import { reportablePlaceId } from '../../lib/compassDestination.ts';
import { useIsOnScreen } from '../../hooks/useIsOnScreen.ts';
import { useMenuFocusReturn } from '../../hooks/useMenuFocusReturn.ts';
import { captureMessagingLogin } from '../../services/messagingOwnerRequest.ts';
import { currentAccountKey } from '../../services/observedOwnerSnapshot.ts';
import { currentDiscoveryScope } from '../../services/discoveryViewerScope.ts';
import { useMenuFocusScope } from '../interaction/MenuFocusScope.tsx';
import { announceResult, holdAnnouncements, holdForWindowReturn } from '../interaction/menuAnnouncements.ts';
import type { CompassFeedbackAction } from '../../services/compass.ts';
import { useHideRows, type HideRow } from './useHideRows.ts';
import type { HideableCard } from '../../services/hiddenChoices.ts';

// Post action row icon-spacing spec: 20-21px icons with a 44x44 minimum
// touch target via hitSlop. See src/components/PostActionRow.tsx.
const MORE_ICON_SIZE = 20;
const MORE_HIT_PAD = 12;
const focusReturn = { onSchedule: holdForWindowReturn };

interface Props {
  session?: import('../../services/messagingOwnerRequest.ts').MessagingOwnerRequest;
  canAct?: () => boolean;
  recommendationId: string;
  /** This row's name in the list's focus order. The receipt changes with every
   *  response, so a list that can be refreshed must give the row's own key. */
  focusKey?: string;
  /** Exact signed feed identity, including place: or gem: where applicable. */
  servedItemId?: string;
  /** Underlying entity ID (place/event/user) for moderation reports.
   *  Distinct from the recommendation token; decoded from the token at
   *  the call site when available. Falls back to recommendationId if absent. */
  itemId?:          string;
  itemType:         string;
  category?:        string;
  city?:            string;
  topic?:           string;
  /** What can be hidden from here, when `category` is only the kind of card. */
  hideable?:        HideableCard;
  targetUserId?:    string;
  sectionName?:     string;
  /** Receives the More options button, for the Why sheet to return focus to. */
  onWhyPress?:      (opener: RefObject<View | null>) => void;
  onDismiss?:       () => void;
  /** The change was refused: put the card back and show `message` on it. */
  onRestore?:       (message: string) => void;
  onTagShowMore?:   () => void;
  /** A choice was saved, so an earlier refusal shown on the card no longer applies. */
  onAccepted?:      () => void;
}

interface ActionItem {
  key:        CompassFeedbackAction | 'why';
  label:      string;
  Icon:       LucideIcon;
  danger?: boolean;
  dismisses?: boolean;
  tags?:      boolean;
}

const ACTIONS: ActionItem[] = [
  { key: 'why',            label: 'Why am I seeing this?', Icon: HelpCircle                                },
  { key: 'not_now',        label: 'Not now',               Icon: Clock,       dismisses: true              },
  { key: 'show_more',      label: 'More like this',        Icon: ThumbsUp,    tags: true                   },
  { key: 'not_interested', label: 'Not interested',        Icon: XCircle,     dismisses: true              },
  { key: 'hide_this',      label: 'Hide this',             Icon: EyeOff,      dismisses: true              },
  { key: 'wrong_city',     label: 'Wrong city',            Icon: MapPin                                    },
  { key: 'already_went',   label: 'Already went',          Icon: CheckCircle, dismisses: true              },
  { key: 'not_safe',       label: 'Not safe',              Icon: ShieldOff                                 },
  { key: 'too_expensive',  label: 'Too expensive',         Icon: DollarSign                                },
  { key: 'not_my_vibe',    label: 'Wrong vibe',            Icon: Meh                                       },
  { key: 'report',         label: 'Report',                Icon: Flag,        danger: true,
                            dismisses: true                                                                 },
];

const TOAST_LABELS: Partial<Record<CompassFeedbackAction | 'why', string>> = {
  not_now:        'Dismissed for now',
  show_more:      'Got it. Showing more like this',
  not_interested: 'Got it. Fewer like this',
  hide_this:      'This item will be hidden',
  wrong_city:     'Noted. Adjusting city picks',
  already_went:   'Marked as visited',
  not_safe:       'Feedback noted. Thank you',
  too_expensive:  'Got it. Adjusting picks',
  not_my_vibe:    'Got it. Adjusting picks',
  report:         'Reported. Thank you',
};

// ── Inline toast ──────────────────────────────────────────────────────────────

function FeedbackToast({ message, onHide }: { message: string; onHide: () => void }) {
  const opacity = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.sequence([
      Animated.timing(opacity, { toValue: 1, duration: 200, useNativeDriver: true }),
      Animated.delay(1800),
      Animated.timing(opacity, { toValue: 0, duration: 300, useNativeDriver: true }),
    ]).start(({ finished }) => { if (finished) onHide(); });
  }, []);
  return (
    <Animated.View style={[toast.wrap, { opacity }]} pointerEvents="none">
      <Text style={toast.text}>{message}</Text>
    </Animated.View>
  );
}

const toast = StyleSheet.create({
  wrap: {
    position: 'absolute',
    bottom: 12,
    left: 16,
    right: 16,
    backgroundColor: brand.ink,
    borderRadius: 24,
    paddingVertical: 12,
    paddingHorizontal: 18,
    alignItems: 'center',
    zIndex: 10,
    ...shadow.float,
  },
  text: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.paper, textAlign: 'center' },
});

// ── Menu component ────────────────────────────────────────────────────────────

export function CompassFeedbackMenu({
  session,
  canAct,
  recommendationId,
  focusKey = recommendationId,
  servedItemId,
  itemId,
  itemType,
  category,
  city,
  topic,
  hideable = { category },
  targetUserId,
  sectionName,
  onWhyPress,
  onDismiss,
  onRestore,
  onTagShowMore,
  onAccepted,
}: Props) {
  const [open,     setOpen]     = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const { sendFeedback } = useCompassFeedback(session);
  const pending = useRef(false);
  const focus = useMenuFocusReturn(open, focusReturn);
  const close = () => {
    holdAnnouncements();
    focus.request();
    setOpen(false);
  };
  const onScreen = useIsOnScreen();
  // iOS drops a sheet shown while the menu is still closing, so Why waits for the menu to go.
  const whyAfterDismiss = useRef(false);
  const showWhy = () => { if (onScreen()) onWhyPress?.(focus.opener); };

  // The card, and this button with it, can leave the list while focus is in the menu.
  const scope = useMenuFocusScope();
  const leaving = useRef(false);
  const isOpen = useRef(false);
  useLayoutEffect(() => { isOpen.current = open; }, [open]);
  useLayoutEffect(() => {
    const unregister = scope?.register(focusKey, { opener: focus.opener, isOpen: () => isOpen.current, cancelReturn: focus.cancelReturn });
    return () => {
      unregister?.();
      if (isOpen.current || leaving.current) scope?.leave(focusKey);
    };
  }, [scope, focusKey, focus.opener, focus.cancelReturn]);
  const available = () => !pending.current && session?.isCurrent() !== false && canAct?.() !== false;

  const reported = itemId ?? recommendationId;
  const isPerson = itemType === 'buddy' || itemType === 'traveler';
  // The server refuses a report about oneself.
  const own = isPerson && currentAccountKey() === `u:${reported}`;
  const reportTarget = own ? null : itemType === 'place' ? reportablePlaceId(reported) : reported;
  const visibleActions = ACTIONS.filter((a) =>
    a.key === 'why' ? onWhyPress !== undefined : a.key !== 'report' || reportTarget !== null);

  // The marketplace's cards are people: there is no category of them to hide.
  const { rows: hideRows, choosing } = useHideRows(isPerson ? {} : hideable, open);
  const handleHide = async (row: HideRow) => {
    if (!available()) return;
    if (row.choose) { row.choose(); return; }
    close();
    leaving.current = true;
    const saved = await row.hide!();
    leaving.current = false;
    if (!saved || session?.isCurrent() === false) return;
    postCompassAnalyticsEvent({
      event_name: 'compass_feedback_submitted', compass_engine_version: COMPASS_ENGINE_VERSION, item_type: itemType,
      section_name: sectionName, city, metadata: { action: row.key === 'hide-category' ? 'hide_category' : 'mute_hashtag', category },
    }, session);
  };

  const handleAction = async (key: CompassFeedbackAction | 'why') => {
    if (!available()) return;
    if (key === 'why') {
      setOpen(false);
      if (Platform.OS === 'ios') whyAfterDismiss.current = true;
      else showWhy();
      return;
    }

    close();
    const actionDef = visibleActions.find((a) => a.key === key);
    pending.current = true;
    // The card can be gone by the time the answer arrives, and a toast with it.
    const account = currentAccountKey();
    const failed = key === 'report' ? 'Could not send the report. Try again.' : 'Could not update your picks. Try again.';
    // `session` ends when the feed is replaced. A report must outlive that, but not the login.
    const login = key === 'report' && session ? captureMessagingLogin() ?? session : session;
    const sameLogin = () => (login ? login.isCurrent() : account === undefined || currentAccountKey() === account);
    const say = (message: string) => announceResult(message, currentDiscoveryScope().viewer);
    leaving.current = Boolean(actionDef?.dismisses);
    if (actionDef?.dismisses) onDismiss?.();
    // Dismissal can unmount this menu. The parent owns the response and
    // decides whether that specific card can still be restored.
    try {
      const ok = await sendFeedback(key, {
        recommendationId, servedItemId, itemType, category, topic, targetUserId,
      });
      if (!sameLogin()) return;
      if (key === 'report' && reportTarget !== null) {
        const target = reportTarget;
        const detail = `Compass card report — section ${sectionName ?? 'unknown'}`;
        let refusal = failed;
        const confirmed = itemType === 'hidden_gem'
          ? (await reportGem(target, 'other', detail, login)).ok
          : await reportContent({
              target_type: isPerson ? 'user' : itemType,
              target_id: target,
              reason_code: 'other',
              reason_detail: detail,
            }, login).then(result => {
              if (result.limited) refusal = 'You have reached the report limit. Try again later.';
              return result.ok && Boolean(result.data?.reportId);
            });
        if (!sameLogin()) return;
        if (!confirmed) {
          say(refusal);
          onRestore?.(refusal);
          return;
        }
      } else if (!ok) {
        say(failed);
        if (actionDef?.dismisses) onRestore?.(failed);
        else setToastMsg(failed);
        return;
      }
      onAccepted?.();
      if (actionDef?.tags) onTagShowMore?.();
      const outcome = TOAST_LABELS[key] ?? null;
      if (outcome) say(outcome);
      setToastMsg(outcome);
      if (!ok) return;
    } catch {
      if (sameLogin()) {
        say(failed);
        if (actionDef?.dismisses) onRestore?.(failed);
      }
      return;
    } finally {
      pending.current = false;
      leaving.current = false;
    }

    // ── Analytics event ───────────────────────────────────────────────────────
    postCompassAnalyticsEvent({
      event_name:             'compass_feedback_submitted',
      compass_engine_version: COMPASS_ENGINE_VERSION,
      item_type:              itemType,
      section_name:           sectionName,
      city,
      metadata:               { action: key, category },
    }, session);
  };

  return (
    <>
      <Pressable
        ref={focus.opener}
        onPress={() => {
          if (!available()) return;
          whyAfterDismiss.current = false;
          scope?.using(focusKey);
          setOpen(true);
        }}
        hitSlop={MORE_HIT_PAD}
        style={styles.trigger}
        accessibilityRole="button" accessibilityLabel="More options"
      >
        <MoreHorizontal size={MORE_ICON_SIZE} color={brand.secondary} strokeWidth={2.2} />
      </Pressable>

      <Modal
        visible={open}
        transparent
        animationType={Platform.OS === 'android' ? 'fade' : 'slide'}
        onRequestClose={close}
        onDismiss={() => {
          const why = whyAfterDismiss.current;
          whyAfterDismiss.current = false;
          if (why) { showWhy(); return; }
          holdAnnouncements();
          focus.onDismiss();
        }}
      >
        {/* The iOS escape gesture closes the menu like system back does. */}
        <Pressable
          accessible={false}
          style={sheetLook.scrimAround}
          onPress={close}
          onAccessibilityEscape={close}
        >
          <View style={[sheetLook.page, styles.sheet]}>
            <SheetHandle />
            <SheetHeader title={choosing ? 'Mute a topic' : 'Feedback'} onClose={close} closeLabel="Cancel" />
            <ScrollView bounces={false} style={styles.rows} showsVerticalScrollIndicator={false}>
              {hideRows.map((row) => (
                <SheetRow key={row.key} icon={row.key === 'hide-category' ? EyeOff : BellOff} label={row.label} onPress={() => { void handleHide(row); }} style={styles.row} />
              ))}
              {(choosing ? [] : visibleActions).map((a) => (
                <SheetRow
                  key={a.key} icon={a.Icon} danger={a.danger} style={styles.row}
                  label={a.key === 'wrong_city' && city ? `Wrong city, not in ${city}` : a.label}
                  onPress={() => { void handleAction(a.key); }}
                />
              ))}
            </ScrollView>
            <SheetEnd />
          </View>
        </Pressable>
      </Modal>

      {toastMsg && (
        <FeedbackToast message={toastMsg} onHide={() => setToastMsg(null)} />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  trigger: {
    padding: 4,
  },
  sheet: { maxHeight: '88%' }, // up to 13 rows: more than a small phone is high
  rows: { flexGrow: 0, flexShrink: 1 },
  row: { minHeight: 54, paddingVertical: 8 },
});
