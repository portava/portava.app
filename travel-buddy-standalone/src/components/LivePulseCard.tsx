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
  StyleSheet, Platform,
  ActivityIndicator, Alert, useWindowDimensions,
} from 'react-native';
import { notDone } from '../lib/notDone.ts';
import { router } from 'expo-router';
import { Compass, Gem, HandHeart, Luggage, ShieldCheck, Ticket, Users, UsersRound, X } from 'lucide-react-native';
import { brand, corner, voice } from '../theme/brand.ts';
import { TicketTear } from './ui/Ticket.tsx';
import { space, type as t } from '../theme/tokens.ts';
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
import { useOutcomeOnce } from './pulse/serveOnce.tsx';
import { useRankOutcome } from '../hooks/useRankOutcome.ts'; import { errorCopy } from '../lib/errorCopy.ts';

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

// ── Paper of the ticket ────────────────────────────────────────────────────────

interface Paper { ground: string; words: string; quiet: string; tear: string; button: string; buttonWords: string }
const PAPERS = {
  /** Wants an answer now. Ink on orange throughout: nothing lighter is readable on it. */
  now: { ground: brand.orange, words: brand.ink, quiet: brand.ink, tear: '#7E2414', button: brand.ink, buttonWords: brand.paper },
  /** On today. */
  today: { ground: brand.ink, words: brand.paper, quiet: brand.onInk, tear: '#5A5A62', button: brand.orange, buttonWords: brand.ink },
  later: { ground: brand.soft, words: brand.ink, quiet: '#5D5D64', tear: '#A9A9B1', button: brand.ink, buttonWords: brand.paper },
} as const satisfies Record<string, Paper>;

const STATUS_PAPER: Record<string, Paper> = {
  'Starting Soon': PAPERS.now,
  'Action Needed': PAPERS.now,
  'Ongoing':       PAPERS.today,
  'Ends Soon':     PAPERS.today,
  'Tonight':       PAPERS.today,
};

const TYPE_ICONS: Record<string, typeof Ticket> = {
  event: Ticket, trip: Luggage, trip_request: Luggage, buddy_request: HandHeart, available_buddy: HandHeart,
  hidden_gem: Gem, compass: Compass, circle: UsersRound, safe_return: ShieldCheck,
};

const TYPE_LABELS: Record<string, string> = {
  event:           'Event',
  trip:            'Trip',
  buddy_request:   'Buddy',
  available_buddy: 'Meet a Buddy',
  hidden_gem:      'Hidden Gem',
  compass:         'Compass',
  circle:          'Circle',
  safe_return:     'Safety',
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
        Alert.alert('Unavailable', "This circle can't be opened right now.");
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
      if (!res?.ok) Alert.alert('Could not RSVP', errorCopy(res?.message, 'Refresh the event and try again.'));
      else if (res.data?.status === 'waitlisted') Alert.alert('Added to waitlist', errorCopy(res.data.message, 'We will tell you when a place is free.'));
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
        Alert.alert('Could not save', `Could not confirm the save for ${item.title}. Try again.`);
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

/**
 * What the two buttons of a Live Pulse item do, and what they report. The card below and the ticket on the moving top of
 * Pulse share it, so a tap on either is the same tap.
 */
export function useLivePulseActions({ item, sessionId, onActionDone }: Pick<LivePulseCardProps, 'item' | 'sessionId' | 'onActionDone'>) {
  const [primaryLoading, setPrimaryLoading] = useState(false);
  const [secondaryLoading, setSecondaryLoading] = useState(false);
  // Keep the receipt until the next batch supplies the authoritative relationship.
  const [savedGem, setSavedGem] = useState<string | null>(null);
  const batchKey = JSON.stringify([item.id, item.item_id, sessionId, item.recommendationId]);
  const gemSaved = item.user_relationship === 'saved' || savedGem === batchKey;

  // Each poll has its own attribution, even if the same event remains first.
  const { reportSave, reportRsvp } = useRankOutcome({
    surface: 'live_pulse',
    sessionId: sessionId ?? null,
  });

  // The ticket at the top and the card below stand for the same serve: what one of them reported, the other does not.
  const first = useOutcomeOnce();
  const reportOutcome = useCallback(
    (outcome: CardOutcome) => {
      if (!OUTCOME_REPORTABLE_TYPES.has(item.item_type) || !isLivePulseSession(sessionId) || !item.recommendationId) return;
      if (!first(JSON.stringify([sessionId, item.recommendationId, item.item_id, outcome]))) return;
      if (outcome === 'save') reportSave(item.item_id, item.recommendationId);
      else reportRsvp(item.item_id, item.recommendationId);
    },
    [item.item_type, item.item_id, item.recommendationId, sessionId, reportSave, reportRsvp, first],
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
    const unavailable = () => Alert.alert('Safe Return not confirmed',
      'Refresh to check the current session before trying again.',
      [{ text: 'Cancel', style: 'cancel' }, { text: 'Refresh', onPress: () => { if (current()) refresh(); } }]);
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
        Alert.alert(extend ? 'Timer extended by 15 minutes' : 'Safe Return confirmed');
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
    Alert.alert(extend ? 'Extend this timer by 15 minutes?' : 'Confirm that you are safe?',
      extend ? 'Your check-in time will move 15 minutes later.' : 'This will close this Safe Return session.',
      [{ text: 'Cancel', style: 'cancel', onPress: () => { answered = true; } }, { text: extend ? 'Extend' : 'I’m safe', onPress: submit }]);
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
  const secondaryLabel = secondaryIsSave && gemSaved ? 'Saved' : item.secondary_action?.label;
  // Start the action and return nothing: a press handler's promise is not the
  // button's business, and the busy state already covers the wait.
  const onPrimary = () => { void runAction(item.primary_action, true); };
  const onSecondary = () => { void runAction(item.secondary_action, false); };
  return { onPrimary, onSecondary, primaryLoading, secondaryLoading, pendingSafety, safetyBusy, completed, gemSaved, secondaryIsSave, secondaryLabel };
}

export function LivePulseCard({ item, sessionId, onDismiss, onActionDone }: LivePulseCardProps) {
  const {
    onPrimary, onSecondary, primaryLoading, secondaryLoading, pendingSafety, safetyBusy, completed, gemSaved, secondaryIsSave, secondaryLabel,
  } = useLivePulseActions({ item, sessionId, onActionDone });
  const { width } = useWindowDimensions();
  const paper = STATUS_PAPER[item.status_label] ?? PAPERS.later;
  const quiet = { color: paper.quiet };
  const TypeIcon = TYPE_ICONS[item.item_type] ?? Ticket;
  const typeLabel = TYPE_LABELS[item.item_type] ?? item.item_type;
  const dismissible = isLivePulseDismissible(item);

  return (
    <View style={[styles.card, { width: Math.min(width - 58, 304), backgroundColor: paper.ground }]}>
      {/* Let the complete card respond to touch without grouping its buttons
          into one screen-reader target. The named primary control is below. */}
      <TouchableOpacity style={StyleSheet.absoluteFill} accessible={false} focusable={Platform.OS !== 'web'}
        disabled={safetyBusy || completed} onPress={onPrimary} />
      {/* Dismiss button */}
      {dismissible && onDismiss && (
        <TouchableOpacity
          style={styles.dismissBtn}
          accessibilityRole="button"
          accessibilityLabel={`Dismiss ${item.title}`}
          onPress={() => onDismiss(item.id)}
        >
          <X size={14} strokeWidth={2.4} color={paper.quiet} />
        </TouchableOpacity>
      )}

      <HideCardMenu card={fromFeedback(item.feedback)} label={`Hide or mute from ${item.title}`} style={[styles.dismissBtn, dismissible && onDismiss ? styles.besideDismiss : null]} tint={paper.quiet} /><View pointerEvents="none" style={styles.summary}>
        {/* What it is, and when */}
        <View style={styles.headerRow}>
          <TypeIcon size={17} strokeWidth={2.2} color={paper.words} aria-hidden />
          <Text style={[styles.typeLabel, quiet]}>{typeLabel}</Text>
        </View>
        <Text style={[styles.status, { color: paper.words }]}>{item.status_label}</Text>

        {/* Title */}
        <Text style={[styles.title, { color: paper.words }]} numberOfLines={2}>{item.title}</Text>

        {/* Subtitle */}
        {item.subtitle ? (
          <Text style={[styles.subtitle, quiet]} numberOfLines={1}>{item.subtitle}</Text>
        ) : null}

        {/* People count */}
        {item.people_count != null && item.people_count > 0 ? (
          <View style={styles.peopleRow}>
            <Users size={14} strokeWidth={2.2} color={paper.quiet} />
            <Text style={[styles.peopleText, quiet]}>{item.people_count}</Text>
          </View>
        ) : null}

        {/* Reason labels */}
        {item.reason_labels.length > 0 ? (
          <View style={styles.reasonRow}>
            {item.reason_labels.map((label) => (
              <View key={label} style={[styles.reasonChip, { borderColor: paper.tear }]}>
                <Text style={[styles.reasonText, { color: paper.words }]}>{label}</Text>
              </View>
            ))}
          </View>
        ) : null}
      </View>
      {/* Actions */}
      {(item.primary_action || item.secondary_action) ? (
        <>
        <TicketTear ground={brand.paper} line={paper.tear} />
        <View style={styles.actionsRow}>
          {item.primary_action ? (
            <TouchableOpacity style={[styles.primaryBtn, { backgroundColor: paper.button }]} onPress={onPrimary}
              disabled={safetyBusy || completed} accessibilityRole="button"
              accessibilityLabel={item.primary_action.label} accessibilityState={{ busy: primaryLoading || pendingSafety === 'confirm' }}>
              {primaryLoading || pendingSafety === 'confirm' ? (
                <ActivityIndicator size="small" color={paper.buttonWords} />
              ) : (
                <Text style={[styles.primaryBtnText, { color: paper.buttonWords }]}>{item.primary_action.label}</Text>
              )}
            </TouchableOpacity>
          ) : null}
          {item.secondary_action ? (
            <TouchableOpacity style={[styles.secondaryBtn, { borderColor: paper.tear }]} onPress={onSecondary}
              disabled={safetyBusy || completed || (secondaryIsSave && gemSaved)} accessibilityRole="button"
              accessibilityLabel={secondaryLabel}
              accessibilityState={{ busy: pendingSafety === 'extend' || secondaryLoading,
                ...(secondaryIsSave ? { selected: gemSaved, disabled: gemSaved } : {}) }}>
              {pendingSafety === 'extend' || secondaryLoading
                ? <ActivityIndicator size="small" color={paper.words} />
                : <Text style={[styles.secondaryBtnText, { color: paper.words }]}>{secondaryLabel}</Text>}
            </TouchableOpacity>
          ) : null}
        </View>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexGrow: 1,
    borderRadius: corner.ticket,
    overflow: 'hidden',
  },
  summary: { gap: 5, flex: 1, padding: 20, paddingBottom: 12 },
  besideDismiss: { right: 44 }, dismissBtn: {
    position: 'absolute',
    top: 0,
    right: 0,
    zIndex: 1,
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerRow: {
    paddingRight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  typeLabel: { ...voice.print, fontSize: 13 },
  status: { ...voice.section, fontSize: 30, lineHeight: 34, letterSpacing: -1.1, marginTop: 14 },
  title: { ...voice.card, fontSize: 18, lineHeight: 23, letterSpacing: -0.4 },
  subtitle: { ...t.small, fontSize: 14, letterSpacing: -0.1 },
  peopleRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 },
  peopleText: { ...voice.print, fontSize: 13 },
  reasonRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 },
  reasonChip: { borderRadius: 999, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 4 },
  reasonText: { ...voice.print },
  actionsRow: {
    flexDirection: 'row', flexWrap: 'wrap',
    gap: space.sm,
    paddingHorizontal: 16,
    paddingTop: 4,
    paddingBottom: 16,
  },
  primaryBtn: {
    flexGrow: 1, flexShrink: 1, flexBasis: 'auto', minHeight: 46, paddingHorizontal: 14,
    borderRadius: 23,
    justifyContent: 'center',
    alignItems: 'center',
  },
  primaryBtnText: { ...voice.button, fontSize: 15 },
  secondaryBtn: {
    flexGrow: 1, flexShrink: 1, flexBasis: 'auto', minHeight: 46, paddingHorizontal: 12,
    borderRadius: 23,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1.5,
  },
  secondaryBtnText: { ...voice.button, fontSize: 15 },
});
