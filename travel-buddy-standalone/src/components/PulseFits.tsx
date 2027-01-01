import { HideCardMenu } from './compass/HideCardMenu.tsx';
import { EventMenuScrollView } from '../features/eventMenu/EventMenuScrollView.tsx';
import React, { useState } from 'react';
import { Platform, View, Text, Pressable, StyleSheet } from 'react-native';
import { Avatar } from './ui/Avatar.tsx';
import { router } from 'expo-router';
import type { CityEvent } from '../types/models.ts';
import { brand, corner, voice } from '../theme/brand.ts';
import { HighlightRing } from './HighlightRing.tsx';
import { HighlightViewer } from './HighlightViewer.tsx';
import { useHighlightRingState } from '../hooks/useHighlightRingState.ts';
import { useVisibleEventOnce } from './pulse/serveOnce.tsx';
import { eventHref } from '../lib/feedAttribution.ts';
import { eventHour, eventOtherDay } from '../lib/eventDateTime.ts';
import { EventClock } from './events/EventClock.tsx';
import { EventPhoto } from './events/EventPhoto.tsx';
import { TicketTear } from './ui/Ticket.tsx';

const VIBE: Partial<Record<string, string>> = {
  food: 'Food', nightlife: 'Nightlife', beach: 'Beach', adventure: 'Adventure',
  culture: 'Culture', wellness: 'Wellness', events: 'Live Music',
};

/** "Food in Tokyo". A category without a name of its own is printed as the host wrote it, with a capital. */
function kindAndPlace(ev: CityEvent): string {
  const kind = VIBE[ev.category] ?? ev.category ?? '';
  return [kind.charAt(0).toUpperCase() + kind.slice(1), ev.city].filter(Boolean).join(' in ');
}

/** Host avatar with HighlightRing support. */
function HostAvatar({ host }: { host: NonNullable<CityEvent['host']> }) {
  const ringState = useHighlightRingState(host.id);
  const [viewerOpen, setViewerOpen] = useState(false);

  return (
    <>
      <HighlightRing
        hasActive={ringState?.hasActive ?? false}
        allViewed={ringState?.allViewed ?? false}
        size={24}
        ringWidth={1.5}
        gap={1.5}
        accessibilityLabel={host.name ? `Open highlights for ${host.name}` : undefined}
        onPress={ringState?.hasActive ? () => setViewerOpen(true) : undefined}
      >
        <Avatar uri={host.avatarUrl} name={host.name} size={24} />
      </HighlightRing>
      {ringState?.highlights && (
        <HighlightViewer
          visible={viewerOpen}
          highlights={ringState.highlights}
          onClose={() => setViewerOpen(false)}
        />
      )}
    </>
  );
}

/**
 * An event as a ticket, for a rail: what kind of evening it is as a photograph, the hour in large print, and a stub that
 * carries who is going and the way in.
 */
export function FitsCard({
  ev,
  sessionId,
}: {
  ev: CityEvent;
  /**
   * Feed session from useCityPulse, threaded onto the event route so an RSVP
   * on the destination screen attributes back to this impression
   * (signal-audit §3a). Undefined when there is no session — the outcome then
   * records unattributed rather than wrongly attributed.
   */
  sessionId?: string | null;
}) {
  'use no memo'; const visibleRef=useVisibleEventOnce(ev.id,ev.evidenceResponse);
  const time = eventHour(ev.startAt, ev.timezone);
  const otherDay = eventOtherDay(ev.startAt, ev.timezone);
  const joinLabel = ev.capacity != null && (ev.attendeeCount ?? 0) >= ev.capacity ? 'Full' : 'View event';
  const full = joinLabel === 'Full';
  return (
    <Pressable ref={visibleRef} accessible={false} tabIndex={Platform.OS === 'web' ? -1 : undefined /* its title is the named stop */} collapsable={false} style={({ pressed }) => [styles.card, pressed && styles.pressed]} onPress={() => router.push(eventHref(ev.id, sessionId, ev.evidenceResponse) as any)}>
      <EventPhoto category={ev.category} width={TICKET} style={styles.photo}>
        {otherDay ? <Text style={styles.day}>{otherDay}</Text> : null}
        <EventClock iso={ev.startAt} zone={ev.timezone} size={46} color={brand.paper} />
      </EventPhoto>
      <View style={styles.body}>
        <Text
          style={styles.title}
          numberOfLines={2}
          accessible
          accessibilityRole="button"
          accessibilityLabel={`${ev.title}, ${time}, ${ev.city}, ${joinLabel}`}
          accessibilityActions={[{ name: 'activate' }]}
          onAccessibilityAction={({ nativeEvent }) => {
            if (nativeEvent.actionName === 'activate') router.push(eventHref(ev.id, sessionId, ev.evidenceResponse) as any);
          }}
        >{ev.title}</Text>
        <Text style={styles.quiet} numberOfLines={2}>{kindAndPlace(ev)}</Text>
        {ev.host && (
          <View style={styles.hostRow}>
            <HostAvatar host={ev.host} />
            <Text style={[styles.quiet, styles.host]} numberOfLines={1}>Hosted by {ev.host.name.split(' ')[0]}</Text>
          </View>
        )}
      </View>
      <TicketTear ground={brand.paper} line="#5A5A62" />
      <View style={styles.stub}>
        <Text style={styles.going}>{ev.attendeeCount ?? 0} going</Text>
        <HideCardMenu card={ev.hideable ?? {}} label={`Hide or mute from ${ev.title}`} tint={brand.onInk} />
        <View style={[styles.joinBtn, full && styles.joinBtnFull]}>
          <Text style={[styles.joinText, full && styles.joinTextFull]}>{joinLabel}</Text>
        </View>
      </View>
    </Pressable>
  );
}

export function FlexibleStrip({ events, sessionId }: { events: CityEvent[]; sessionId?: string | null }) {
  if (!events.length) return null;
  return (
    <View style={fx.wrap}>
      <View style={fx.head}><Text style={fx.title}>When you’re flexible</Text></View>
      <EventMenuScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={fx.strip}>
        {events.map(event => <FitsCard key={event.id} ev={event} sessionId={sessionId} />)}
      </EventMenuScrollView>
    </View>
  );
}

/** The width of a ticket in a rail. The next one shows at the edge of a phone of 320 points. */
const TICKET = 272;

const styles = StyleSheet.create({
  card: { width: TICKET, borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.ink },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.92 },
  photo: { minHeight: 176, justifyContent: 'flex-end', paddingHorizontal: 18, paddingTop: 48, paddingBottom: 8 },
  day: { ...voice.button, color: brand.paper },
  body: { flexGrow: 1, gap: 5, paddingHorizontal: 18, paddingTop: 8 },
  title: { ...voice.card, color: brand.paper },
  quiet: { fontSize: 14, lineHeight: 19, fontWeight: '500', letterSpacing: -0.2, color: brand.onInk },
  hostRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4 },
  host: { flexShrink: 1 },
  stub: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 4, paddingLeft: 18, paddingRight: 14, paddingBottom: 14 },
  going: { ...voice.button, fontVariant: ['tabular-nums'], color: brand.paper, flexGrow: 1 },
  joinBtn: { minHeight: 44, borderRadius: 22, justifyContent: 'center', paddingHorizontal: 18, paddingVertical: 10, backgroundColor: brand.orange },
  joinBtnFull: { backgroundColor: brand.inkLine },
  joinText: { ...voice.button, fontSize: 15, color: brand.ink },
  joinTextFull: { color: brand.onInk },
});

const fx = StyleSheet.create({
  wrap: { marginTop: 34 },
  head: { paddingHorizontal: 20, marginBottom: 14 },
  title: { ...voice.section, color: brand.ink },
  strip: { gap: 12, paddingHorizontal: 20, paddingBottom: 8 },
});
