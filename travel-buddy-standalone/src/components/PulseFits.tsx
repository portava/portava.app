import { HideCardMenu } from './compass/HideCardMenu.tsx';
import { EventMenuScrollView } from '../features/eventMenu/EventMenuScrollView.tsx';
import React, { useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { Avatar } from './ui/Avatar.tsx';
import { router } from 'expo-router';
import { MapPin } from 'lucide-react-native';
import type { CityEvent } from '../types/models.ts';
import { color, space, radius, type as t, shadow, icon } from '../theme/tokens.ts';
import { HighlightRing } from './HighlightRing.tsx';
import { HighlightViewer } from './HighlightViewer.tsx';
import { useHighlightRingState } from '../hooks/useHighlightRingState.ts';
import { useVisibleEvent } from '../features/eventMenu/useVisibleEvent.ts';
import { eventHref } from '../lib/feedAttribution.ts';
import { eventHour } from '../lib/eventDateTime.ts'; import { codeText, tr } from '../i18n/index.ts'; import { firstName } from '../lib/inLine.ts';

/* avatar stack for attendees — shows count without fixture data */
function AvatarStack({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <View style={styles.stack}>
      <View style={styles.plus}>
        <Text style={styles.plusText}>{count > 99 ? '99+' : count}</Text>
      </View>
    </View>
  );
}

const VIBE: Partial<Record<string, string>> = {
  food: tr('posts.food'), nightlife: tr('posts.nightlife'), beach: tr('posts.beach'), adventure: tr('posts.adventure'),
  culture: tr('posts.culture'), wellness: tr('posts.wellness'), events: tr('posts.event'),
};

/** Host avatar with HighlightRing support. */
function HostAvatar({ host }: { host: NonNullable<CityEvent['host']> }) {
  const ringState = useHighlightRingState(host.id);
  const [viewerOpen, setViewerOpen] = useState(false);

  return (
    <>
      <HighlightRing
        hasActive={ringState?.hasActive ?? false}
        allViewed={ringState?.allViewed ?? false}
        size={20}
        ringWidth={1.5}
        gap={1.5}
        accessibilityLabel={host.name ? tr('posts.openHighlightsFor', { name: host.name }) : undefined}
        onPress={ringState?.hasActive ? () => setViewerOpen(true) : undefined}
      >
        <Avatar uri={host.avatarUrl} name={host.name} size={20} />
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

/** Rich media plan card for "Fits your time". Horizontal-scroll width. */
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
  'use no memo'; const visibleRef=useVisibleEvent(ev.id,ev.evidenceResponse);
  const time = eventHour(ev.startAt, ev.timezone);
  const full = ev.capacity != null && (ev.attendeeCount ?? 0) >= ev.capacity; const joinLabel = full ? tr('posts.full') : tr('posts.viewEvent');
  return (
    <Pressable ref={visibleRef} accessible={false} collapsable={false} style={styles.card} onPress={() => router.push(eventHref(ev.id, sessionId, ev.evidenceResponse) as any)}>
      <View style={styles.media}>
        <View style={styles.timePill}><Text style={styles.timeText}>{time}</Text></View>
      </View>
      <View style={styles.body}>
        <View style={styles.locRow}>
          <MapPin size={12} color={color.mute} />
          <Text style={styles.loc} numberOfLines={1}>{ev.city}</Text>
        </View>
        <Text
          style={styles.title}
          numberOfLines={2}
          accessible
          accessibilityRole="button"
          accessibilityLabel={tr('posts.eventTimeCityAction', { title: ev.title, time, city: ev.city, action: joinLabel })}
          accessibilityActions={[{ name: 'activate' }]}
          onAccessibilityAction={({ nativeEvent }) => {
            if (nativeEvent.actionName === 'activate') router.push(eventHref(ev.id, sessionId, ev.evidenceResponse) as any);
          }}
        >{ev.title}</Text>
        {ev.host && (
          <View style={styles.hostRow}>
            <HostAvatar host={ev.host} />
            <Text style={styles.host}>{tr('posts.hostedBy', { name: firstName(ev.host.name) })}</Text>
          </View>
        )}
        <View style={styles.metaRow}>
          <AvatarStack count={ev.attendeeCount ?? 0} />
          <View style={{ flex: 1 }} />
          <Text style={styles.going}>{tr('posts.going', { count: ev.attendeeCount ?? 0 })}</Text>
        </View>
        <View style={styles.vibes}>
          <View style={styles.vibe}><Text style={styles.vibeText}>{VIBE[ev.category] ?? codeText(ev.category)}</Text></View>
          <View style={{ flex: 1 }} />
          <HideCardMenu card={ev.hideable ?? {}} label={tr('compass.hideOrMuteFrom', { name: ev.title })} />
        </View>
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
      <View style={fx.head}><Text style={fx.title}>{tr('posts.whenYoureFlexible')}</Text></View>
      <EventMenuScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={fx.strip}>
        {events.map(event => <FitsCard key={event.id} ev={event} sessionId={sessionId} />)}
      </EventMenuScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { width: 240, backgroundColor: color.paperRaised, borderRadius: radius.lg, borderWidth: 1, borderColor: color.haze, overflow: 'hidden', ...shadow.card },
  media: { minHeight: 40, backgroundColor: color.deep, justifyContent: 'space-between', flexDirection: 'row', padding: space.sm },
  timePill: { alignSelf: 'flex-start', backgroundColor: 'rgba(17,17,15,0.6)', paddingHorizontal: space.sm, paddingVertical: 3, borderRadius: radius.sm },
  timeText: { ...t.stamp, fontFamily: 'Courier', color: color.onInk },
  body: { padding: space.md, gap: 6 },
  locRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  loc: { ...t.small, color: color.mute },
  title: { ...t.heading, color: color.ink, fontSize: 16 },
  hostRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  host: { ...t.small, color: color.mute, flexShrink: 1 },
  metaRow: { flexDirection: 'row', alignItems: 'center', marginTop: 2 },
  stack: { flexDirection: 'row', alignItems: 'center' },
  stackImg: { width: icon.s24, height: icon.s24, borderRadius: icon.s24 / 2, borderWidth: 2, borderColor: color.paperRaised, backgroundColor: color.haze },
  plus: { width: icon.s24, height: icon.s24, borderRadius: icon.s24 / 2, backgroundColor: color.haze, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: color.paperRaised },
  plusText: { fontSize: 9, fontWeight: '700', color: color.mute },
  going: { ...t.small, color: color.mute },
  vibes: { flexDirection: 'row', gap: 6, flexWrap: 'wrap' },
  vibe: { backgroundColor: color.paper, borderWidth: 1, borderColor: color.haze, borderRadius: radius.pill, paddingHorizontal: space.sm, paddingVertical: 3 },
  vibeText: { ...t.small, color: color.ink, fontWeight: '600', fontSize: 11 },
  joinBtn: { marginTop: 4, borderWidth: 1.5, borderColor: color.signal, borderRadius: radius.md, paddingVertical: space.sm, alignItems: 'center' },
  joinBtnFull: { borderColor: color.haze },
  joinText: { ...t.small, fontWeight: '800', color: color.signal },
  joinTextFull: { color: color.mute },
});

const fx = StyleSheet.create({
  wrap: { marginTop: space.xl },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg, marginBottom: space.md, flexWrap: 'wrap' },
  title: { ...t.title, color: color.ink, fontSize: 20 },
  strip: { gap: space.md, paddingHorizontal: space.lg, paddingBottom: space.sm },
});
