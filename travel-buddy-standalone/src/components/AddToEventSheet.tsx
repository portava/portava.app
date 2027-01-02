/**
 * AddToEventSheet — bottom sheet for attaching a place to one of the user's
 * upcoming events.
 *
 * Flow:
 *   1. Fetches GET /api/events/me (hosting + attending)
 *   2. Lists upcoming events; tapping one calls POST /api/events/:id/agenda-items
 *   3. "Create new event" row navigates to the event composer
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  View,
  Text,
  Pressable,
  ScrollView,
  StyleSheet,
} from 'react-native';
import { Modal } from './ui/Modal.tsx';
import { CalendarPlus } from 'lucide-react-native';
import { closeThenNavigate } from '../lib/deferredNavigate.ts';
import { space } from '../theme/tokens.ts';
import { brand } from '../theme/brand.ts';
import { SHEET_PAD, SheetEnd, SheetHandle, SheetHeader, SheetLabel, SheetMessage, SheetSkeleton, sheetLook } from './ui/SheetParts.tsx';
import { SheetNewTicket, SheetTicket } from './ui/SheetTicket.tsx';
import { eventDay } from '../lib/eventDateTime.ts';
import { listMyEvents, type EventListItem } from '../services/events.ts';
import { freshToken as freshApiToken } from '../services/apiToken.ts';
import { isSupabaseConfigured } from '../lib/supabase.ts'; import { errorCopy } from '../lib/errorCopy.ts'; import { TryAgain } from './ui/TryAgain.tsx'; import { spokenValue } from '../lib/spokenValue.ts';
import type { MapsPlace } from '../lib/maps.ts';

// ── API helpers ───────────────────────────────────────────────────────────────

const BASE = (() => {
  const domain = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
  return domain.endsWith('/') ? domain.slice(0, -1) : domain;
})();

/** Return the set of event IDs that already have this placeId on their agenda. */
async function fetchAlreadyAddedEventIds(
  eventIds: string[],
  placeId: string,
): Promise<Set<string>> {
  if (!isSupabaseConfigured || eventIds.length === 0) return new Set();
  let token: string | null = null;
  try { token = await freshApiToken(); } catch { /* ignore */ }
  if (!token) return new Set();

  const results = await Promise.allSettled(
    eventIds.map((eid) =>
      fetch(`${BASE}/api/events/${eid}/agenda-items`, {
        headers: { Authorization: `Bearer ${token}` },
      })
        .then((r) => (r.ok ? r.json() : Promise.resolve({ items: [] })))
        .then((json: { items?: { place_id?: string | null }[] }) => ({
          eid,
          items: json.items ?? [],
        }))
        .catch(() => ({ eid, items: [] })),
    ),
  );

  const alreadyAdded = new Set<string>();
  for (const r of results) {
    if (r.status === 'fulfilled') {
      const { eid, items } = r.value;
      if (items.some((item) => item.place_id === placeId)) {
        alreadyAdded.add(eid);
      }
    }
  }
  return alreadyAdded;
}

async function attachPlaceToEvent(
  eventId: string,
  place: MapsPlace & { id?: string },
): Promise<{ ok: boolean; message?: string }> {
  if (!isSupabaseConfigured) return { ok: false, message: 'Not authenticated' };
  let token: string | null = null;
  try { token = await freshApiToken(); } catch { /* ignore */ }
  if (!token) return { ok: false, message: 'Not authenticated' };

  try {
    const r = await fetch(`${BASE}/api/events/${eventId}/agenda-items`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        title: place.name,
        locationName: [place.name, place.city].filter(Boolean).join(', '),
        ...(place.lat != null && place.lng != null
          ? { locationLat: place.lat, locationLng: place.lng }
          : {}),
        ...(place.id ? { placeId: place.id } : {}),
      }),
    });
    const json = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, message: json.message ?? json.error ?? `HTTP ${r.status}` };
    return { ok: true };
  } catch (err: any) {
    return { ok: false, message: err?.message ?? 'Network error' };
  }
}

// ── Props ─────────────────────────────────────────────────────────────────────

export interface AddToEventSheetProps {
  visible: boolean;
  place: (MapsPlace & { id?: string }) | null;
  onClose: () => void;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function AddToEventSheet({ visible, place, onClose }: AddToEventSheetProps) {

  const [events, setEvents] = useState<EventListItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unread, setUnread] = useState(false); // the list itself: then nothing is said about how many there are
  const [attempt, setAttempt] = useState(0);
  const [submitting, setSubmitting] = useState<string | null>(null); // eventId being submitted
  const [addedIds, setAddedIds] = useState<Set<string>>(new Set());

  // Fetch events when sheet opens; pre-populate addedIds if place.id is known
  useEffect(() => {
    if (!visible) return;
    setLoading(true);
    setError(null); setUnread(false);
    setAddedIds(new Set());
    listMyEvents(30).then(async (result) => {
      if (result.ok && result.data) {
        // Filter to upcoming + open events
        const upcoming = result.data.events.filter(
          (e) => e.state === 'open' || e.state === 'draft' || e.state === 'started',
        );
        setEvents(upcoming);

        // Pre-mark events that already contain this place
        if (place?.id && upcoming.length > 0) {
          const alreadyAdded = await fetchAlreadyAddedEventIds(
            upcoming.map((e) => e.id),
            place.id,
          );
          if (alreadyAdded.size > 0) {
            setAddedIds(alreadyAdded);
          }
        }
      } else {
        setUnread(true); setError(errorCopy(result.message, 'Your events could not be loaded.'));
      }
    }).catch(() => {
      setUnread(true); setError('Your events could not be loaded.');
    }).finally(() => setLoading(false));
  }, [visible, place?.id, attempt]);

  const handleSelectEvent = useCallback(async (event: EventListItem) => {
    if (!place || submitting) return;
    setSubmitting(event.id);
    const result = await attachPlaceToEvent(event.id, place);
    setSubmitting(null);
    if (result.ok) {
      setAddedIds((prev) => new Set([...prev, event.id]));
      setTimeout(() => {
        onClose();
      }, 800);
    } else {
      setError(errorCopy(result.message, 'Could not add to event'));
    }
  }, [place, submitting, onClose]);

  const handleCreateEvent = useCallback(() => {
    // BUG CC/CD fix: defer navigation until after the sheet close animation.
    closeThenNavigate(onClose, '/events/create');
  }, [onClose]);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <Pressable accessible={false} tabIndex={-1} style={sheetLook.scrim} onPress={onClose} />
      <View style={[sheetLook.page, sheetLook.pageAtFoot, s.sheet]}>
        <SheetHandle />
        <SheetHeader
          title="Add to Event" onClose={onClose} closeLabel="Close Add to Event"
          subtitle={place ? [place.name, place.city].filter(Boolean).join(', ') : null}
        />

        {error ? <Text accessibilityRole="alert" style={s.error}>{error}</Text> : null}

        <ScrollView style={s.body} showsVerticalScrollIndicator={false}>
          {loading ? (
            <SheetSkeleton rows={3} round={false} face={64} label="Loading your events" />
          ) : unread ? (
            <View style={s.again}><TryAgain onPress={() => setAttempt((n) => n + 1)} /></View>
          ) : events.length === 0 ? (
            <SheetMessage icon={CalendarPlus} title="No upcoming events." text="Create one to attach this place." />
          ) : (
            <>
              <SheetLabel style={s.first}>Your upcoming events</SheetLabel>
              {events.map((event) => {
                const isAdded = addedIds.has(event.id);
                const isSubmitting = submitting === event.id;
                const when = [event.startsAt && eventDay(event.startsAt, event.timezone, { month: 'short', day: 'numeric', year: 'numeric' }), event.city].filter(Boolean).join(', ');
                return (
                  <SheetTicket
                    key={event.id}
                    title={event.title} sub={when || null}
                    state={isAdded ? 'done' : 'add'} busy={isSubmitting}
                    accessibilityLabel={event.title} accessibilityValue={spokenValue(when)} accessibilityState={{ selected: isAdded, busy: isSubmitting }}
                    onPress={() => handleSelectEvent(event)}
                    disabled={!!submitting || isAdded}
                  />
                );
              })}
            </>
          )}
          <SheetNewTicket label="Create new event" onPress={handleCreateEvent} />
        </ScrollView>
        <SheetEnd />
      </View>
    </Modal>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  sheet: { maxHeight: '85%' },
  body: { flexGrow: 0, flexShrink: 1 },
  first: { paddingTop: 0, paddingBottom: space.md },
  again: { paddingBottom: space.lg },
  error: { fontSize: 15, lineHeight: 21, fontWeight: '600', color: brand.strong, paddingHorizontal: SHEET_PAD, paddingBottom: space.md },
});
