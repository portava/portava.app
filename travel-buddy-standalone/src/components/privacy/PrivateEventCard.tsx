/**
 * PrivateEventCard — shared component for private / invite-only event views.
 *
 * Rendered when the API returns a private-event sentinel (isPrivate: true)
 * instead of the full EventDetail. Shows ONLY the minimal safe fields:
 * cover image or generic fallback, event name, "Private Event" badge,
 * host display name and @handle, and a Request to Join / Requested button.
 *
 * Deliberately does NOT render address, venue, times, description, attendee
 * info, or any other restricted field.
 */
import React, { useState } from 'react';
import {
  View, Text, Pressable, StyleSheet, ActivityIndicator,
} from 'react-native';
import { notDone } from '../../lib/notDone.ts';
import { CachedImage } from '../CachedImage.tsx'; import { CityPhoto } from '../ui/CityPhoto.tsx';
import { Lock, Clock } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { space, radius } from '../../theme/tokens.ts';
import { requestToJoinEvent } from '../../services/events.ts';

/** Minimal safe fields returned by the private-event sentinel. */
export interface PrivateEventPreview {
  /** Discriminant — always true when this shape is returned. */
  isPrivate: true;
  id: string;
  /** Event name — safe to expose (title is public-facing). */
  title: string | null;
  /** Cover image URL or null — fall back to generic private-event cover. */
  coverImageUrl: string | null;
  /** Host display name — safe to expose for the "hosted by" line. */
  hostDisplayName: string | null;
  /** Host @handle — used for the subline. */
  hostHandle: string | null;
  /** Host user ID — used if the host avatar is loaded later. */
  hostId: string | null;
  /**
   * Join request status for the current viewer:
   *   'pending' → "Requested" state (button disabled)
   *   null      → CTA "Request to Join" is shown
   */
  myJoinRequestStatus: 'pending' | null;
}

interface Props {
  event: PrivateEventPreview;
  /** Optional callback fired after a successful join request. */
  onRequestSent?: () => void;
}

export function PrivateEventCard({ event, onRequestSent }: Props) {
  const [pending, setPending] = useState(event.myJoinRequestStatus === 'pending');
  const [busy, setBusy] = useState(false);

  const hostLine = event.hostDisplayName ?? (event.hostHandle ? `@${event.hostHandle}` : 'Unknown host');
  const hostHandle = event.hostHandle ? `@${event.hostHandle}` : null;

  async function handleRequest() {
    if (pending || busy) return;
    setBusy(true);
    try {
      const res = await requestToJoinEvent(event.id);
      if (res.ok) {
        setPending(true);
        onRequestSent?.();
      } else notDone('send this request', res.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={s.card}>
      {/* Cover image or generic placeholder */}
      <View style={s.cover}>
        {event.coverImageUrl != null ? (
          <CachedImage
            source={{ uri: event.coverImageUrl }}
            style={s.coverImage}
            accessibilityLabel="Event cover"
          />
        ) : (
          <CityPhoto scene="friends" shade="none" width={760} height={400} style={s.coverImage} />
        )}
        {/* Private event badge overlaid on cover */}
        <View style={s.coverBadge}>
          <Lock size={15} color={brand.paper} strokeWidth={2.3} />
          <Text style={s.coverBadgeText}>Private Event</Text>
        </View>
      </View>

      <View style={s.body}>
        {/* Event title */}
        <Text style={s.title}>
          {event.title ?? 'Private Event'}
        </Text>

        {/* Host info */}
        <View style={s.hostRow}>
          <Text style={s.hostLabel}>Hosted by</Text>
          <Text style={s.hostName}>{hostLine}</Text>
          {hostHandle ? (
            <Text style={s.hostHandle}>{hostHandle}</Text>
          ) : null}
        </View>

        {/* Wall message */}
        <Text style={s.wallText}>
          {pending
            ? 'Your request is pending. The host must approve you before you can see event details.'
            : 'This is a private event. Request to join to see times, location, and details.'}
        </Text>

        {/* CTA */}
        {pending ? (
          <View style={[s.btn, s.btnPending]}>
            <Clock size={18} color={brand.secondary} strokeWidth={2.3} />
            <Text style={[s.btnText, s.btnTextPending]}>Request sent</Text>
          </View>
        ) : (
          <Pressable
            style={({ pressed }) => [s.btn, s.btnRequest, pressed && s.pressed]}
            onPress={handleRequest}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel="Request to join this event" accessibilityState={{ busy }}
          >
            {busy
              ? <ActivityIndicator size="small" color={brand.ink} />
              : <Lock size={18} color={brand.ink} strokeWidth={2.3} />
            }
            <Text style={[s.btnText, s.btnTextRequest]}>
              {busy ? 'Sending…' : 'Request to Join'}
            </Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  card: { margin: space.xl, borderRadius: corner.card, backgroundColor: brand.soft, overflow: 'hidden' },
  cover: { height: 190 },
  coverImage: { width: '100%', height: '100%' },
  coverBadge: {
    position: 'absolute', top: space.lg, left: space.lg, flexDirection: 'row', alignItems: 'center', gap: 6,
    backgroundColor: brand.ink, borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 7,
  },
  coverBadgeText: { color: brand.paper, fontSize: 13, lineHeight: 17, fontWeight: '700' },
  body: { padding: space.xl, gap: space.md },
  title: { ...voice.section, color: brand.ink },
  hostRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 5 },
  hostLabel: { fontSize: 15, lineHeight: 20, color: brand.secondary },
  hostName: { flexShrink: 1, fontSize: 15, lineHeight: 20, fontWeight: '700', color: brand.ink },
  hostHandle: { flexShrink: 1, fontSize: 15, lineHeight: 20, color: brand.secondary },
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
