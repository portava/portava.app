/**
 * PrivateTripCard — shared component for private / invite-only trip views.
 *
 * Rendered when the API returns a private-trip sentinel (isPrivate: true)
 * instead of the full TripDetail. Shows ONLY the minimal safe fields:
 * cover image or generic fallback, trip title, "Private Trip" badge,
 * owner display name and @handle, and a Request Access / Requested button.
 *
 * Deliberately does NOT render dates, hotel, route, members, itinerary,
 * destination details, or any other restricted field. The one exception is an
 * OPEN trip (`visitor`, from the server): where, when, and no word "private".
 *
 * WP-10 TRIP-F06 (census-trips §77): a pending requester can withdraw the
 * request. The request id comes from the join-request route itself, which
 * answers a repeat while one is pending with that request's id and files
 * nothing new (decision WP10-D3); the card then cancels it. A request that
 * could not be sent or withdrawn says so instead of silently doing nothing.
 */
import React, { useState } from 'react';
import {
  View, Text, Pressable, StyleSheet, ActivityIndicator,
} from 'react-native';
import { CachedImage } from '../CachedImage.tsx';
import { Lock, Plane, Clock } from 'lucide-react-native';
import { color, space, radius, type as t, shadow } from '../../theme/tokens.ts';
import { requestTripAccess, type VisitorTripDetails } from '../../services/trips.ts'; import { formatTripDateRange } from '../../lib/tripDateFormat.ts';
import { sendJoinRequest, cancelJoinRequest } from '../../features/trips/joinRequests/tripJoinRequests.ts';
import { writeFailureText } from '../../features/trips/shared/tripApi.ts'; import { errorCopy } from '../../lib/errorCopy.ts';

/** Minimal safe fields returned by the private-trip sentinel. `visitor` is set, and isPrivate false, for an open trip. */
export interface PrivateTripPreview { visitor?: VisitorTripDetails;
  isPrivate: boolean;
  id: string;
  /** Trip title — safe to expose (public-facing). */
  title: string | null;
  /** Cover image URL or null — fall back to generic private-trip cover. */
  coverImageUrl: string | null;
  /** Owner display name — safe to expose for the "organized by" line. */
  ownerDisplayName: string | null;
  /** Owner @handle — used for the subline. */
  ownerHandle: string | null;
  /** Owner user ID. */
  ownerId: string | null;
  /**
   * Join-request status for the current viewer (matches server field name):
   *   'pending' → "Requested" state (button disabled)
   *   null      → CTA "Request Access" is shown
   */
  myJoinRequestStatus: 'pending' | null;
}

interface Props {
  trip: PrivateTripPreview;
  /** Optional callback fired after a successful access request. */
  onRequestSent?: () => void;
}

export function PrivateTripCard({ trip, onRequestSent }: Props) {
  const [pending, setPending] = useState(trip.myJoinRequestStatus === 'pending');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const ownerLine = trip.ownerDisplayName ?? (trip.ownerHandle ? `@${trip.ownerHandle}` : 'Unknown');
  const ownerHandle = trip.ownerHandle && trip.ownerDisplayName ? `@${trip.ownerHandle}` : null; const open = trip.visitor;

  async function handleRequest() {
    if (pending || busy || open?.closed) return;
    setBusy(true);
    try {
      setNotice(null);
      const res = await requestTripAccess(trip.id);
      if (res.ok) {
        setPending(true);
        onRequestSent?.();
      } else {
        const unsent = "Your request couldn't be sent. Try again."; setNotice(res.alreadyMember ? 'You are already on this trip.' : errorCopy(res.said, unsent, unsent));
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleCancel() {
    if (!pending || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      // Idempotent while pending: returns the existing request's id, files nothing.
      const mine = await sendJoinRequest(trip.id);
      if (mine.state === 'member') { setNotice('You are already on this trip.'); return; }
      if (mine.state !== 'pending') { setNotice(writeFailureText(mine)); return; }
      const w = await cancelJoinRequest(trip.id, mine.requestId);
      if (w.state === 'done') { setPending(false); setNotice('Request withdrawn.'); }
      else setNotice(writeFailureText(w));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={s.card}>
      {/* Cover image or generic placeholder */}
      <View style={s.cover}>
        {trip.coverImageUrl != null ? (
          <CachedImage
            source={{ uri: trip.coverImageUrl }}
            style={s.coverImage}
            fallbackBg={color.deep}
            accessibilityLabel="Trip cover"
          />
        ) : (
          <View style={[s.coverImage, s.coverFallback]}>
            <Plane size={40} color={color.haze} />
          </View>
        )}
        {/* Private trip badge */}
        {open ? null : (
          <View style={s.coverBadge}>
            <Lock size={11} color="#fff" />
            <Text style={s.coverBadgeText}>Private Trip</Text>
          </View>
        )}
      </View>

      <View style={s.body}>
        {/* Trip title */}
        <Text style={s.title} numberOfLines={2}>
          {trip.title ?? (open ? 'Trip' : 'Private Trip')}
        </Text>
        {open ? <OpenTripFacts trip={open} /> : null}

        {/* Owner info */}
        <View style={s.ownerRow}>
          <Text style={s.ownerLabel}>Organized by </Text>
          <Text style={s.ownerName} numberOfLines={1}>{ownerLine}</Text>
          {ownerHandle ? (
            <Text style={s.ownerHandle} numberOfLines={1}> {ownerHandle}</Text>
          ) : null}
        </View>

        {/* Wall message */}
        <Text style={s.wallText}>
          {wallMessage(pending, open)}
        </Text>

        {/* CTA */}
        {pending ? (
          <>
            <View style={[s.btn, s.btnPending]}>
              <Clock size={15} color={color.mute} />
              <Text style={[s.btnText, s.btnTextPending]}>Request sent</Text>
            </View>
            <Pressable
              style={({ pressed }) => [s.cancelLink, pressed && { opacity: 0.7 }]}
              onPress={handleCancel}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel="Withdraw your request to join" accessibilityState={{ busy }}
              testID="private-trip-cancel-request"
            >
              {busy ? <ActivityIndicator size="small" color={color.mute} /> : <Text style={s.cancelLinkText}>Withdraw request</Text>}
            </Pressable>
          </>
        ) : open && (open.closed || !open.allowJoinRequests) ? null : (
          <Pressable
            style={({ pressed }) => [s.btn, s.btnRequest, pressed && { opacity: 0.8 }]}
            onPress={handleRequest}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel={open ? 'Ask to join this trip' : 'Request access to this trip'} accessibilityState={{ busy }}
          >
            {busy
              ? <ActivityIndicator size="small" color="#fff" style={{ marginRight: 4 }} />
              : open ? null : <Lock size={15} color="#fff" />
            }
            <Text style={[s.btnText, s.btnTextRequest]}>
              {busy ? 'Sending…' : open ? 'Ask to join' : 'Request Access'}
            </Text>
          </Pressable>
        )}
        {notice ? <Text style={s.notice} testID="private-trip-request-notice">{notice}</Text> : null}
      </View>
    </View>
  );
}

function wallMessage(pending: boolean, open?: VisitorTripDetails): string {
  if (!open) {
    return pending
      ? 'Your request is pending. The trip owner must approve you before you can see trip details.'
      : 'This is a private trip. Request access to see the itinerary, dates, and members.';
  }
  if (open.closed) return 'This trip has ended. Requests to join are closed.';
  if (pending) return 'You asked to join. The host decides who comes along.';
  return open.allowJoinRequests
    ? 'You can see the plans and the people once you are on this trip.'
    : 'Only people on this trip see its plans, and the host is not taking requests to join.';
}

/** Where and when, as far as the host shows them. A part the host hides is left out, not explained. */
function OpenTripFacts({ trip }: { trip: VisitorTripDetails }) {
  const dates = trip.startDate ? formatTripDateRange(trip.startDate, trip.endDate) : null;
  if (!trip.destination && !dates && !trip.openToMeet) return null;
  return (
    <View testID="open-trip-facts">
      {trip.destination ? <Text style={s.wallText}>{trip.destination}</Text> : null}
      {dates ? <Text style={s.wallText}>{dates}</Text> : null}
      {!trip.closed && trip.openToMeet ? <Text style={s.wallText}>Open to meeting other travelers</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  cancelLink: { alignSelf: 'center', marginTop: space.sm, padding: space.xs },
  cancelLinkText: { ...t.small, color: color.signal, fontWeight: '600' },
  notice: { ...t.small, color: color.mute, textAlign: 'center', marginTop: space.sm },
  card: {
    margin: space.lg,
    borderRadius: radius.lg,
    backgroundColor: color.paperRaised,
    borderWidth: 1,
    borderColor: color.haze,
    overflow: 'hidden',
    ...shadow.card,
  },
  cover: {
    height: 160,
    position: 'relative' as const,
  },
  coverImage: {
    width: '100%',
    height: '100%',
  },
  coverFallback: {
    backgroundColor: '#E8E5DE',
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  coverBadge: {
    position: 'absolute' as const,
    top: space.md,
    right: space.md,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 5,
    backgroundColor: 'rgba(0,0,0,0.62)',
    borderRadius: radius.pill,
    paddingHorizontal: space.md,
    paddingVertical: 5,
  },
  coverBadgeText: {
    color: '#fff',
    fontSize: 11,
    fontWeight: '700' as const,
    letterSpacing: 0.3,
  },
  body: {
    padding: space.lg,
    gap: space.md,
  },
  title: {
    ...t.heading,
    color: color.ink,
    fontSize: 20,
  },
  ownerRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    flexWrap: 'wrap' as const,
  },
  ownerLabel: {
    ...t.small,
    color: color.mute,
    fontSize: 13,
  },
  ownerName: {
    ...t.small,
    color: color.ink,
    fontWeight: '600' as const,
    fontSize: 13,
    flexShrink: 1,
  },
  ownerHandle: {
    ...t.small,
    color: color.mute,
    fontSize: 12,
    fontFamily: 'Courier',
  },
  wallText: {
    ...t.body,
    color: color.mute,
    fontSize: 13,
    lineHeight: 19,
  },
  btn: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: 6,
    paddingVertical: 12,
    paddingHorizontal: space.lg,
    borderRadius: radius.pill,
    marginTop: space.xs,
  },
  btnRequest: {
    backgroundColor: color.ink,
  },
  btnPending: {
    borderWidth: 1,
    borderColor: color.haze,
    backgroundColor: color.paper,
  },
  btnText: {
    ...t.small,
    fontWeight: '700' as const,
    fontSize: 14,
  },
  btnTextRequest: {
    color: '#fff',
  },
  btnTextPending: {
    color: color.mute,
  },
});
