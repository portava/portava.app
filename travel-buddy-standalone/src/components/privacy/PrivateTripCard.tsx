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
import { CachedImage } from '../CachedImage.tsx'; import { CityPhoto } from '../ui/CityPhoto.tsx';
import { Lock, Clock } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { space, radius } from '../../theme/tokens.ts';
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
            fallbackBg={brand.dark}
            accessibilityLabel="Trip cover"
          />
        ) : (
          <CityPhoto scene="wing" shade="none" width={760} height={400} style={s.coverImage} />
        )}
        {/* Private trip badge */}
        {open ? null : (
          <View style={s.coverBadge}>
            <Lock size={15} color={brand.paper} strokeWidth={2.3} />
            <Text style={s.coverBadgeText}>Private Trip</Text>
          </View>
        )}
      </View>

      <View style={s.body}>
        {/* Trip title */}
        <Text style={s.title}>
          {trip.title ?? (open ? 'Trip' : 'Private Trip')}
        </Text>
        {open ? <OpenTripFacts trip={open} /> : null}

        {/* Owner info */}
        <View style={s.ownerRow}>
          <Text style={s.ownerLabel}>Organized by</Text>
          <Text style={s.ownerName}>{ownerLine}</Text>
          {ownerHandle ? (
            <Text style={s.ownerHandle}>{ownerHandle}</Text>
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
              <Clock size={18} color={brand.secondary} strokeWidth={2.3} />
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
              {busy ? <ActivityIndicator size="small" color={brand.ink} /> : <Text style={s.cancelLinkText}>Withdraw request</Text>}
            </Pressable>
          </>
        ) : open && (open.closed || !open.allowJoinRequests) ? null : (
          <Pressable
            style={({ pressed }) => [s.btn, s.btnRequest, pressed && s.pressed]}
            onPress={handleRequest}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel={open ? 'Ask to join this trip' : 'Request access to this trip'} accessibilityState={{ busy }}
          >
            {busy
              ? <ActivityIndicator size="small" color={brand.ink} />
              : open ? null : <Lock size={18} color={brand.ink} strokeWidth={2.3} />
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
  cancelLink: { alignSelf: 'center', minHeight: 44, justifyContent: 'center', paddingHorizontal: space.lg },
  cancelLinkText: { ...voice.button, color: brand.ink, textDecorationLine: 'underline' },
  notice: { fontSize: 15, lineHeight: 21, color: brand.ink, textAlign: 'center' },
  card: { margin: 20, borderRadius: corner.card, backgroundColor: brand.soft, overflow: 'hidden' },
  cover: { height: 190 },
  coverImage: { width: '100%', height: '100%' },
  coverBadge: {
    position: 'absolute', top: space.lg, left: space.lg, flexDirection: 'row', alignItems: 'center', gap: 6,
    backgroundColor: brand.ink, borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 7,
  },
  coverBadgeText: { color: brand.paper, fontSize: 13, lineHeight: 17, fontWeight: '700' },
  body: { padding: space.xl, gap: space.md },
  title: { ...voice.section, color: brand.ink },
  ownerRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 5 },
  ownerLabel: { fontSize: 15, lineHeight: 20, color: brand.secondary },
  ownerName: { flexShrink: 1, fontSize: 15, lineHeight: 20, fontWeight: '700', color: brand.ink },
  ownerHandle: { flexShrink: 1, fontSize: 15, lineHeight: 20, color: brand.secondary },
  wallText: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.secondary },
  btn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm, minHeight: 56,
    paddingVertical: space.md, paddingHorizontal: space.xl, borderRadius: radius.pill, marginTop: space.xs,
  },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  btnRequest: { backgroundColor: brand.orange },
  btnPending: { backgroundColor: brand.paper },
  btnText: { ...voice.button, flexShrink: 1, textAlign: 'center' },
  btnTextRequest: { color: brand.ink },
  btnTextPending: { color: brand.secondary },
});
