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
  View, Text, Pressable, Modal, StyleSheet, Platform, Animated, ScrollView,
} from 'react-native';
import {
  MoreHorizontal, ThumbsUp, XCircle, EyeOff,
  MapPin, CheckCircle, ShieldOff, DollarSign, Meh, Flag, Clock, BellOff,
} from 'lucide-react-native'; import { HelpCircle } from '../icons/directional.tsx';
import { color, space, radius, type as t } from '../../theme/tokens.ts';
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
import type { HideableCard } from '../../services/hiddenChoices.ts'; import { tr } from '../../i18n/index.ts';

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
  Icon:       React.ComponentType<{ size: number; color: string }>;
  iconColor?: string;
  dismisses?: boolean;
  tags?:      boolean;
}

const ACTIONS: ActionItem[] = [
  { key: 'why',            label: tr('compass.whyAmISeeing'), Icon: HelpCircle                                },
  { key: 'not_now',        label: tr('common.notNow'),               Icon: Clock,       dismisses: true              },
  { key: 'show_more',      label: tr('compass.moreLikeThis'),        Icon: ThumbsUp,    tags: true                   },
  { key: 'not_interested', label: tr('compass.notInterested'),        Icon: XCircle,     dismisses: true              },
  { key: 'hide_this',      label: tr('compass.hideThis'),             Icon: EyeOff,      dismisses: true              },
  { key: 'wrong_city',     label: tr('compass.wrongCity'),            Icon: MapPin,      iconColor: color.warn        },
  { key: 'already_went',   label: tr('compass.alreadyWent'),          Icon: CheckCircle, dismisses: true              },
  { key: 'not_safe',       label: tr('compass.notSafe'),              Icon: ShieldOff,   iconColor: color.warn        },
  { key: 'too_expensive',  label: tr('compass.tooExpensive'),         Icon: DollarSign                                },
  { key: 'not_my_vibe',    label: tr('compass.wrongVibe'),            Icon: Meh                                       },
  { key: 'report',         label: tr('common.report'),                Icon: Flag,        iconColor: '#E53935',
                            dismisses: true                                                                 },
];

const TOAST_LABELS: Partial<Record<CompassFeedbackAction | 'why', string>> = {
  not_now:        tr('compass.dismissedForNow'),
  show_more:      tr('compass.gotShowingMoreLike'),
  not_interested: tr('compass.gotFewerLike'),
  hide_this:      tr('compass.thisItemWillHidden'),
  wrong_city:     tr('compass.notedAdjustingCityPicks'),
  already_went:   tr('compass.markedAsVisited'),
  not_safe:       tr('compass.feedbackNotedThankYou'),
  too_expensive:  tr('compass.gotItAdjustingPicks'),
  not_my_vibe:    tr('compass.gotItAdjustingPicks'),
  report:         tr('compass.reportedThankYou'),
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
    backgroundColor: color.ink + 'EE',
    borderRadius: radius.md,
    paddingVertical: 9,
    paddingHorizontal: 14,
    alignItems: 'center',
    zIndex: 10,
  },
  text: {
    ...t.small,
    color: color.onInk,
    fontSize: 12,
    fontWeight: '600' as const,
    textAlign: 'center',
  },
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
    const failed = key === 'report' ? tr('compass.couldNotSendReportTryAgain') : tr('compass.couldNotUpdatePicksTryAgain');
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
        const detail = `Compass card report — section ${sectionName ?? 'unknown'}`; // i18n-ignore: the moderators read it
        let refusal = failed;
        const confirmed = itemType === 'hidden_gem'
          ? (await reportGem(target, 'other', detail, login)).ok
          : await reportContent({
              target_type: isPerson ? 'user' : itemType,
              target_id: target,
              reason_code: 'other',
              reason_detail: detail,
            }, login).then(result => {
              if (result.limited) refusal = tr('compass.youHaveReachedReportLimitTryAgain');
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
        accessibilityRole="button" accessibilityLabel={tr('compass.moreOptions')}
      >
        <MoreHorizontal size={MORE_ICON_SIZE} color={color.faint} />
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
          style={styles.backdrop}
          onPress={close}
          onAccessibilityEscape={close}
        >
          <View style={styles.sheet}>
            <View style={styles.handle} />
            <Text style={styles.sheetTitle}>{choosing ? tr('compass.muteATopic') : tr('compass.feedback')}</Text>
            <ScrollView bounces={false}>{hideRows.map((row) => (
              <Pressable key={row.key} accessibilityRole="button" style={styles.row} onPress={() => { void handleHide(row); }}>
                {row.key === 'hide-category' ? <EyeOff size={18} color={color.deep} /> : <BellOff size={18} color={color.deep} />}
                <Text style={styles.rowLabel}>{row.label}</Text>
              </Pressable>
            ))}
            {(choosing ? [] : visibleActions).map((a, i) => (
              <Pressable
                key={a.key} accessibilityRole="button"
                style={[styles.row, i === visibleActions.length - 1 && styles.rowLast]}
                onPress={() => { void handleAction(a.key); }}
              >
                <a.Icon size={18} color={a.iconColor ?? color.deep} />
                <Text style={[styles.rowLabel, a.iconColor ? { color: a.iconColor } : undefined]}>
                  {a.key === 'wrong_city' && city
                    ? tr('compass.wrongCityNotIn', { city })
                    : a.label}
                </Text>
              </Pressable>
            ))}</ScrollView>
            <Pressable accessibilityRole="button" style={styles.cancel} onPress={close}>
              <Text style={styles.cancelText}>{tr('common.cancel')}</Text>
            </Pressable>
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
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: color.paper, maxHeight: '85%', // up to 13 rows: more than a small phone is high
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingBottom: 32,
    paddingHorizontal: space.lg,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: color.haze,
    alignSelf: 'center',
    marginTop: space.md,
    marginBottom: space.md,
  },
  sheetTitle: {
    ...t.bodyStrong,
    color: color.ink,
    marginBottom: space.md,
    textAlign: 'center',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.haze,
  },
  rowLast: {
    borderBottomWidth: 0,
  },
  rowLabel: {
    ...t.body,
    color: color.ink,
    flex: 1,
  },
  cancel: {
    marginTop: space.md,
    alignItems: 'center',
    paddingVertical: 12,
  },
  cancelText: {
    ...t.bodyStrong,
    color: color.mute,
  },
});
