/**
 * LivePulseCard — renders one item from the Live Pulse smart rail.
 *
 * Displays: status badge, object-type label, title, subtitle, people count,
 * reason labels, and up to two action buttons.
 * Dismissible cards show an "×" button.
 */
import { HideCardMenu } from './compass/HideCardMenu.tsx'; import { fromFeedback } from '../services/hiddenChoices.ts'; import React, { useCallback, useRef, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator, Alert,
} from 'react-native';
import { notDone } from '../lib/notDone.ts';
import { router } from 'expo-router';
import { Users, X } from 'lucide-react-native';
import { color, space, type as t } from '../theme/tokens.ts';
import {
  isLivePulseDismissible,
  type LivePulseItem,
  type LivePulseItemType,
} from '../services/livePulse.ts';
import { rsvpEvent, saveEvent, unsaveEvent } from '../services/events.ts';
import { saveGem } from '../services/hiddenGems.ts';
import { currentDiscoveryScope, isCurrentDiscoveryScope } from '../services/discoveryViewerScope.ts';
import { shareEventLink } from '../lib/shareEventLink.ts';
import { captureMessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import { getActiveSession, confirmSafe, extendTimer } from '../services/safeReturn.ts';
import { isLivePulseSession } from '../services/pendingVisibleEvidence.ts';
import { useRankOutcome } from '../hooks/useRankOutcome.ts'; import { errorCopy } from '../lib/errorCopy.ts'; import { codeText, tr } from '../i18n/index.ts';

interface LivePulseCardProps {
  item: LivePulseItem;
  /**
   * Identifies a single rail response. Older cards without a session or
   * recommendation id can still be used but receive no conversion credit.
   */
  sessionId?: string | null;
  onDismiss?: (id: string) => void;
  onActionDone?: () => void;
}

/**
 * Live Pulse item types whose rank_events serve row is keyed by the SAME id
 * this card carries in `item.item_id`, and is therefore reportable from here.
 *
 * Mirrors LIVE_PULSE_ITEM_KIND in the API's src/lib/rankLog.ts. Two categories
 * are absent on purpose:
 *
 *   circle / safe_return / compass / buddy_request — the server emits no serve
 *     row at all for these, so an outcome would find nothing to attribute to.
 *
 *   available_buddy — the server DOES emit a row, but keyed by the buddy's
 *     user_id (matching the ranked /pulse writer), whereas this card holds
 *     rent_buddy_profiles.id. The response carries no user_id, so an outcome
 *     posted from here could only reference the wrong namespace. Reporting
 *     nothing is a gap; reporting the profile id would be wrong data.
 *
 * `item.id` — the composite `${item_type}:${item_id}` presentation key — is
 * never used for reporting; only the canonical `item.item_id` is.
 */
const OUTCOME_REPORTABLE_TYPES: ReadonlySet<LivePulseItemType> = new Set<LivePulseItemType>([
  'event',
  'trip',
  'trip_request',
  'hidden_gem',
]);

/** Outcomes this card can produce, from the rank_events outcome vocabulary. */
type CardOutcome = 'save' | 'rsvp';

/** Where a buddy accepts or declines a booking request (with a reason). */
const BUDDY_REQUESTS = '/(rent-a-buddy)/buddy-dashboard/requests';

// ── Status badge colours ───────────────────────────────────────────────────────

const BADGE_STYLES: Record<string, { bg: string; text: string }> = {
  'Starting Soon': { bg: '#FFF3E0', text: '#E65100' },
  'Ongoing':       { bg: '#E8F5E9', text: '#2E7D32' },
  'Ends Soon':     { bg: '#FCE4EC', text: '#AD1457' },
  'Tonight':       { bg: '#EDE7F6', text: '#4527A0' },
  'Tomorrow':      { bg: '#E3F2FD', text: '#1565C0' },
  'Upcoming':      { bg: '#F3F4F6', text: '#374151' },
  'Action Needed': { bg: '#FFEBEE', text: '#B71C1C' },
  'My Plan':       { bg: '#F3F4F6', text: '#6B7280' },
};

const TYPE_LABELS: Record<string, string> = {
  event:           tr('posts.event'),
  trip:            tr('posts.trip'),
  buddy_request:   tr('posts.buddy'),
  available_buddy: tr('posts.meetABuddy'),
  hidden_gem:      tr('posts.hiddenGem'),
  compass:         tr('posts.compass'),
  circle:          tr('posts.circle'),
  safe_return:     tr('posts.safety'),
};

// ── Action handler ─────────────────────────────────────────────────────────────

/**
 * @param onOutcome Reports a completed conversion for this card. Called only
 *   after the underlying API call actually succeeded — an outcome row that
 *   claims a save the server rejected is worse than no row. Navigation actions
 *   report nothing: the destination screens report against surface 'events'
 *   (useEventRsvp) and a Live Pulse session belongs to surface 'live_pulse', so
 *   carrying it across would break the lookup rather than sharpen it — the
 *   session would be filtered against a surface that never wrote it.
 */
async function handleAction(
  type: string,
  item: LivePulseItem,
  current: () => boolean,
  onDone?: () => void,
  onOutcome?: (outcome: CardOutcome) => void,
): Promise<'saved' | void> {
  switch (type) {
    // ── Navigation ───────────────────────────────────────────────────────────
    // Route paths match actual Expo Router file structure:
    //   app/event/[id].tsx, app/trip/[id].tsx, app/gems/[id].tsx,
    //   app/(rent-a-buddy)/booking/[id].tsx, app/(rent-a-buddy)/buddy/[id].tsx
    //   app/circle-presence.tsx  (no ID in path — context passed as query param)
    case 'navigate_event':
      router.push(`/event/${item.item_id}` as any);
      break;
    case 'navigate_trip':
      router.push(item.item_type === 'trip'
        ? `/plan/${encodeURIComponent(item.item_id)}`
        : `/trip/${encodeURIComponent(item.item_id)}`);
      break;
    case 'navigate_buddy_booking':
      // The server sends this type for both sides of a request. The buddy's
      // card ("Respond", paired with "Decline") must open the screen where a
      // buddy can answer: the booking page has no Accept or Decline for them.
      if (item.secondary_action?.type === 'decline_buddy_booking') router.push(BUDDY_REQUESTS as any);
      else router.push(`/(rent-a-buddy)/booking/${item.item_id}` as any);
      break;
    case 'navigate_buddy_profile':
      router.push(`/(rent-a-buddy)/buddy/${item.item_id}` as any);
      break;
    case 'request_buddy':
      // item_id is the buddy profile ID; request-buddy screen initiates the booking flow
      router.push({ pathname: '/(rent-a-buddy)/checkout', params: { buddyId: item.item_id } } as any);
      break;
    case 'navigate_gem':
      router.push(`/gems/${item.item_id}` as any);
      break;
    case 'navigate_circle': {
      // The live gathering's Circle is /circle-presence for the selected trip
      // (the same destination CircleCompassSuggestions uses); /circle is the
      // viewer's personal Circle and reads no trip. Only the canonical item_id
      // is passed, never the composite `circle:<id>` key. No host flag and no
      // sharing consent travel with it: the destination applies its own checks.
      // A missing or inconsistent id opens nothing rather than another trip.
      const tripId = item.item_id;
      if (!tripId || (item.id && item.id !== `circle:${tripId}`)) {
        Alert.alert(tr('posts.unavailable'), tr('posts.thisCircleCantOpenedRightNow'));
        break;
      }
      router.push({
        pathname: '/circle-presence',
        params: { contextType: 'trip', contextId: tripId, contextLabel: item.title },
      } as any);
      break;
    }

    // ── Buddy booking actions ─────────────────────────────────────────────────
    // Neither cancels or declines from the card: each opens that screen's own
    // confirmation (refund wording, decline reason), where the rules live.
    case 'cancel_buddy_booking':
      router.push(`/(rent-a-buddy)/booking/${encodeURIComponent(item.item_id)}?intent=cancel` as any);
      break;
    case 'decline_buddy_booking':
      router.push(`${BUDDY_REQUESTS}?decline=${encodeURIComponent(item.item_id)}` as any);
      break;

    // ── Event actions ─────────────────────────────────────────────────────────
    case 'rsvp_event_going': {
      // Only 'going' is a commitment, and only a successful one converts —
      // same rule useEventRsvp applies on the event screen.
      const res = await rsvpEvent(item.item_id, 'going').catch(() => null);
      if (!current()) return;
      if (!res?.ok) Alert.alert(tr('posts.couldNotRsvp'), errorCopy(res?.message, tr('posts.refreshEventTryAgain')));
      else if (res.data?.status === 'waitlisted') Alert.alert(tr('posts.addedToWaitlist'), errorCopy(res.data.message, tr('posts.weWillTellWhenPlaceFree')));
      else if (res.data?.status === 'going' && res.data.eventId === item.item_id) onOutcome?.('rsvp');
      onDone?.();
      break;
    }
    case 'share_event':
      // "Invite": send the event's link, as the event page's Share does.
      await shareEventLink(item.item_id, item.title, current);
      break;

    // ── Trip actions ──────────────────────────────────────────────────────────
    case 'invite_to_trip':
      // "Invite": open the trip's own Invite sheet, which only the trip's
      // owner gets; the trip page tells anyone else why there is none.
      router.push(`/trip/${encodeURIComponent(item.item_id)}?focus=invite` as any);
      break;

    // ── Event save/unsave ─────────────────────────────────────────────────────
    case 'save_event': {
      const res = await saveEvent(item.item_id).catch(() => null);
      if (!current()) return;
      if (res?.ok) onOutcome?.('save');
      else notDone('save this event', res?.message);
      onDone?.();
      break;
    }
    case 'unsave_event': {
      // No outcome: rank_events has no "unsave" value, and downgrading an
      // already-recorded save is not something the outcome route supports.
      const res = await unsaveEvent(item.item_id).catch(() => null);
      if (!current()) return;
      if (!res?.ok) notDone('remove this event from your saves', res?.message);
      onDone?.();
      break;
    }

    // ── Gem / Compass actions ─────────────────────────────────────────────────
    case 'save_gem': {
      // saveGem rejects on failure and reports `alreadySaved` when the gem was
      // in the user's saves before this card was served. Only a fresh save is
      // a conversion of this impression — matching SaveButton, which fires
      // only on the transition into the saved state.
      const res = await saveGem(item.item_id).catch(() => null);
      if (!current()) return;
      if (typeof res?.alreadySaved !== 'boolean') {
        Alert.alert(tr('posts.couldNotSave'), tr('posts.couldNotConfirmSaveTryAgain', { title: item.title }));
        return;
      }
      if (!res.alreadySaved) onOutcome?.('save');
      onDone?.();
      return 'saved';
    }

    default:
      break;
  }
}

export function LivePulseCard({ item, sessionId, onDismiss, onActionDone }: LivePulseCardProps) {
  const [primaryLoading, setPrimaryLoading] = useState(false);
  const [secondaryLoading, setSecondaryLoading] = useState(false);
  // Keep the receipt until the next batch supplies the authoritative relationship.
  const [savedGem, setSavedGem] = useState<string | null>(null);
  const batchKey = JSON.stringify([item.id, item.item_id, sessionId, item.recommendationId]);
  const gemSaved = item.user_relationship === 'saved' || savedGem === batchKey;

  const badge = BADGE_STYLES[item.status_label] ?? BADGE_STYLES['My Plan'];
  const typeLabel = TYPE_LABELS[item.item_type] ?? codeText(item.item_type);
  const dismissible = isLivePulseDismissible(item);

  // Each poll has its own attribution, even if the same event remains first.
  const { reportSave, reportRsvp } = useRankOutcome({
    surface: 'live_pulse',
    sessionId: sessionId ?? null,
  });

  const reportOutcome = useCallback(
    (outcome: CardOutcome) => {
      if (!OUTCOME_REPORTABLE_TYPES.has(item.item_type) || !isLivePulseSession(sessionId) || !item.recommendationId) return;
      if (outcome === 'save') reportSave(item.item_id, item.recommendationId);
      else reportRsvp(item.item_id, item.recommendationId);
    },
    [item.item_type, item.item_id, item.recommendationId, sessionId, reportSave, reportRsvp],
  );

  const acting = useRef(false);
  const generation = useRef(0);
  React.useLayoutEffect(() => {
    setPrimaryLoading(false);
    setSecondaryLoading(false);
    setSavedGem(null);
    return () => { generation.current++; acting.current = false; };
  }, [batchKey]);
  const safetyEpoch = useRef(0);
  const [pendingSafety, setPendingSafety] = useState<'extend' | 'confirm' | null>(null);
  const safetyBusy = pendingSafety !== null;
  const [completed, setCompleted] = useState(false);
  React.useLayoutEffect(() => {
    if (item.item_type !== 'safe_return') return;
    setPendingSafety(null);
    setCompleted(false);
    return () => { safetyEpoch.current++; acting.current = false; };
  }, [item.item_type, item.id, item.item_id, item.ends_at, item.expires_at, item.timer_status, item.primary_action?.type, item.secondary_action?.type]);

  function reviewSafety(action: NonNullable<LivePulseItem['primary_action']>) {
    const refresh = () => { onActionDone?.(); };
    if (action.type === 'refresh_safe_return') { refresh(); return; }
    if (completed) return;
    const owner = captureMessagingOwnerRequest();
    const id = item.item_id;
    const end = item.ends_at;
    // Retire a previous prompt if a second tap arrives before native presentation.
    const epoch = ++safetyEpoch.current;
    const validId = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
    const current = () => epoch === safetyEpoch.current && owner?.isCurrent() === true;
    const fresh = () => !!end && Date.parse(end) > Date.now() && item.expires_at === end;
    const unavailable = () => Alert.alert(tr('posts.safeReturnNotConfirmed'),
      tr('posts.refreshCheckCurrentSessionBeforeTrying'),
      [{ text: tr('common.cancel'), style: 'cancel' }, { text: tr('common.refresh'), onPress: () => { if (current()) refresh(); } }]);
    if (!owner || !current() || !validId.test(id) || item.id !== 'safe_return:' + id || !end || !fresh()) {
      unavailable();
      return;
    }
    if (action.type === 'open_safe_return_layover') {
      if (action.layoverId && validId.test(action.layoverId)) router.push(`/layover/${action.layoverId}` as never);
      else unavailable();
      return;
    }
    const extend = action.type === 'extend_safe_return';
    if (!extend && action.type !== 'confirm_safe_return') return;
    let answered = false;
    const submit = async () => {
      if (answered || !current() || acting.current) return;
      answered = true;
      if (!fresh()) { unavailable(); return; }
      acting.current = true;
      setPendingSafety(extend ? 'extend' : 'confirm');
      try {
        const context = { owner, isCurrent: () => current() && fresh() };
        const { session, featureEnabled } = await getActiveSession(context);
        if (!current()) return;
        if (!session || featureEnabled === false || session.id !== id || session.timerEndAt !== end ||
            (item.timer_status != null && session.status !== item.timer_status) ||
            !(session.status === 'active' || (!extend && session.status === 'pending')) || !fresh()) {
          unavailable();
          return;
        }
        const review = { ...context, reviewedTimer: { status: session.status, endsAt: end } } as const;
        const result = extend ? await extendTimer(id, 15, review) : await confirmSafe(id, review);
        if (!current()) return;
        if (!result.ok) { unavailable(); return; }
        setCompleted(true);
        Alert.alert(extend ? tr('posts.timerExtended15Minutes') : tr('posts.safeReturnConfirmed'));
        refresh();
      } catch {
        if (current()) unavailable();
      } finally {
        if (epoch === safetyEpoch.current) {
          acting.current = false;
          setPendingSafety(null);
        }
      }
    };
    Alert.alert(extend ? tr('posts.extendTimer15Minutes') : tr('posts.confirmSafe'),
      extend ? tr('posts.yourCheckTimeWillMove15Minutes') : tr('posts.thisWillCloseSafeReturnSession'),
      [{ text: tr('common.cancel'), style: 'cancel', onPress: () => { answered = true; } }, { text: extend ? tr('posts.extend') : tr('posts.imSafe'), onPress: submit }]);
  }

  async function runAction(action: LivePulseItem['primary_action'], primary: boolean) {
    if (!action || acting.current) return;
    if (item.item_type === 'safe_return') { reviewSafety(action); return; }
    if (action.type === 'save_gem' && gemSaved) return;
    acting.current = true;
    const attempt = generation.current;
    const scope = currentDiscoveryScope();
    const current = () => attempt === generation.current && isCurrentDiscoveryScope(scope);
    if (primary) setPrimaryLoading(true); else setSecondaryLoading(true);
    try {
      const result = await handleAction(action.type, item, current, onActionDone, reportOutcome);
      if (current() && result === 'saved') setSavedGem(batchKey);
    } finally {
      if (attempt === generation.current) {
        acting.current = false;
        if (primary) setPrimaryLoading(false); else setSecondaryLoading(false);
      }
    }
  }
  const secondaryIsSave = item.secondary_action?.type === 'save_gem';
  const secondaryLabel = secondaryIsSave && gemSaved ? tr('posts.isSaved') : item.secondary_action?.label;
  // Start the action and return nothing: a press handler's promise is not the
  // button's business, and the busy state already covers the wait.
  const onPrimary = () => { void runAction(item.primary_action, true); };
  const onSecondary = () => { void runAction(item.secondary_action, false); };

  return (
    <View style={styles.card}>
      {/* Let the complete card respond to touch without grouping its buttons
          into one screen-reader target. The named primary control is below. */}
      <TouchableOpacity style={StyleSheet.absoluteFill} accessible={false}
        disabled={safetyBusy || completed} onPress={onPrimary} />
      {/* Dismiss button */}
      {dismissible && onDismiss && (
        <TouchableOpacity
          style={styles.dismissBtn}
          accessibilityRole="button"
          accessibilityLabel={tr('posts.dismiss', { title: item.title })}
          onPress={() => onDismiss(item.id)}
          hitSlop={{ top: 8, right: 8, bottom: 8, left: 8 }}
        >
          <X size={12} color={color.mute} />
        </TouchableOpacity>
      )}

      <HideCardMenu card={fromFeedback(item.feedback)} label={tr('compass.hideOrMuteFrom', { name: item.title })} style={[styles.dismissBtn, dismissible && onDismiss ? styles.besideDismiss : null]} /><View pointerEvents="none" style={styles.summary}>
        {/* Header row: type label + status badge */}
        <View style={styles.headerRow}>
          <Text style={styles.typeLabel}>{typeLabel.toUpperCase()}</Text>
          <View style={[styles.badge, { backgroundColor: badge.bg }]}>
            <Text style={[styles.badgeText, { color: badge.text }]}>{item.status_text ?? codeText(item.status_label)}</Text>
          </View>
        </View>

        {/* Title */}
        <Text style={styles.title} numberOfLines={2}>{item.title}</Text>

        {/* Subtitle */}
        {item.subtitle ? (
          <Text style={styles.subtitle} numberOfLines={1}>{item.subtitle}</Text>
        ) : null}

        {/* People count */}
        {item.people_count != null && item.people_count > 0 ? (
          <View style={styles.peopleRow}>
            <Users size={12} color={color.mute} />
            <Text style={styles.peopleText}>{item.people_count}</Text>
          </View>
        ) : null}

        {/* Reason labels */}
        {item.reason_labels.length > 0 ? (
          <View style={styles.reasonRow}>
            {item.reason_labels.map((label) => (
              <View key={label} style={styles.reasonChip}>
                <Text style={styles.reasonText}>{label}</Text>
              </View>
            ))}
          </View>
        ) : null}
      </View>
      {/* Actions */}
      {(item.primary_action || item.secondary_action) ? (
        <View style={styles.actionsRow}>
          {item.primary_action ? (
            <TouchableOpacity style={styles.primaryBtn} onPress={onPrimary}
              disabled={safetyBusy || completed} accessibilityRole="button"
              accessibilityLabel={item.primary_action.label} accessibilityState={{ busy: primaryLoading || pendingSafety === 'confirm' }}>
              {primaryLoading || pendingSafety === 'confirm' ? (
                <ActivityIndicator size="small" color="#fff" />
              ) : (
                <Text style={styles.primaryBtnText}>{item.primary_action.label}</Text>
              )}
            </TouchableOpacity>
          ) : null}
          {item.secondary_action ? (
            <TouchableOpacity style={styles.secondaryBtn} onPress={onSecondary}
              disabled={safetyBusy || completed || (secondaryIsSave && gemSaved)} accessibilityRole="button"
              accessibilityLabel={secondaryLabel}
              accessibilityState={{ busy: pendingSafety === 'extend' || secondaryLoading,
                ...(secondaryIsSave ? { selected: gemSaved, disabled: gemSaved } : {}) }}>
              {pendingSafety === 'extend' || secondaryLoading
                ? <ActivityIndicator size="small" color={color.mute} />
                : <Text style={styles.secondaryBtnText}>{secondaryLabel}</Text>}
            </TouchableOpacity>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    width: 200,
    backgroundColor: color.paper,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: color.haze,
    padding: space.md,
    gap: space.xs,
    shadowColor: '#000',
    shadowOpacity: 0.05,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  summary: { gap: space.xs },
  besideDismiss: { end: 32 }, dismissBtn: {
    position: 'absolute',
    top: space.sm,
    end: space.sm,
    zIndex: 1,
    padding: 2,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    flexWrap: 'wrap',
  },
  typeLabel: {
    fontSize: 9,
    fontWeight: '700',
    color: color.faint,
    letterSpacing: 1.2,
  },
  badge: {
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  badgeText: {
    fontSize: 10,
    fontWeight: '700',
  },
  title: {
    ...t.bodyStrong,
    fontSize: 14,
    color: color.ink,
    lineHeight: 19,
    marginTop: 2,
  },
  subtitle: {
    ...t.small,
    fontSize: 12,
    color: color.mute,
  },
  peopleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 2,
  },
  peopleText: {
    ...t.small,
    fontSize: 11,
    color: color.mute,
  },
  reasonRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 4,
    marginTop: 4,
  },
  reasonChip: {
    backgroundColor: color.paperRaised,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  reasonText: {
    fontSize: 10,
    color: color.deep,
    fontWeight: '500',
  },
  actionsRow: {
    flexDirection: 'row',
    gap: space.xs,
    marginTop: space.sm,
  },
  primaryBtn: {
    flex: 1, paddingHorizontal: space.xs,
    backgroundColor: color.signal,
    borderRadius: 8,
    paddingVertical: 7,
    alignItems: 'center',
  },
  primaryBtnText: {
    ...t.small, textAlign: 'center',
    fontSize: 12,
    fontWeight: '700',
    color: '#fff',
  },
  secondaryBtn: {
    flex: 1, paddingHorizontal: space.xs,
    backgroundColor: color.paperRaised,
    borderRadius: 8,
    paddingVertical: 7,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: color.haze,
  },
  secondaryBtnText: {
    ...t.small, textAlign: 'center',
    fontSize: 12,
    fontWeight: '600',
    color: color.ink,
  },
});
