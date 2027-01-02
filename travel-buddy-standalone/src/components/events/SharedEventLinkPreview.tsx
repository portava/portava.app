/**
 * SharedEventLinkPreview — what a shared event link opens (PLAT-F29).
 *
 * A host or co-host shares `/event/<id>?share=<token>` (event screen
 * `handleShare`). When the viewer could not otherwise see the event (a private
 * or invite-only event answers GET /api/events/:id with the private sentinel),
 * the event screen mounts this card above the join request: it reads
 * GET /api/events/share-link/:token/preview, which checks the token's expiry
 * and use limit, refuses a viewer blocked with the host, and returns the
 * event's details.
 *
 * States are true: loading; the preview; a link that is over (expired, used up,
 * or the event is gone) said as such; any other failure with Retry.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { MapPin, Link } from 'lucide-react-native';
import { previewSharedEvent, type EventSummary } from '../../services/events.ts';
import { brand, corner, displayText } from '../../theme/brand.ts';
import { ShimmerBox } from '../ui/ShimmerBox.tsx'; import { TicketTear } from '../ui/Ticket.tsx';
import { PillButton } from './EventKit.tsx'; import { EventPhoto } from './EventPhoto.tsx'; import { errorCopy } from '../../lib/errorCopy.ts';
import { eventWhen } from '../../lib/eventDateTime.ts';

interface Props {
  token: string;
}

type State =
  | { status: 'loading' }
  | { status: 'ready'; event: EventSummary }
  | { status: 'ended'; message: string }
  | { status: 'error'; message: string };

/** The preview route's 404 answers: the link or its event is over — retrying cannot help. */
const ENDED = /expired|usage limit|not found/i;

export function SharedEventLinkPreview({ token }: Props) {
  const [state, setState] = useState<State>({ status: 'loading' });

  const load = useCallback(async () => {
    setState({ status: 'loading' });
    const res = await previewSharedEvent(token);
    if (res.ok && res.data?.event) { setState({ status: 'ready', event: res.data.event }); return; }
    const message = errorCopy(res.message, "We couldn't open this share link.");
    setState(ENDED.test(message)
      ? { status: 'ended', message: 'This share link has expired or is no longer available.' }
      : { status: 'error', message });
  }, [token]);

  useEffect(() => { load(); }, [load]);

  if (state.status === 'loading') {
    return <View style={s.waiting} testID="shared-event-loading"><ShimmerBox height={320} borderRadius={corner.ticket} /></View>;
  }
  if (state.status === 'ended') {
    return (
      <View style={s.note} testID="shared-event-ended">
        <Link size={22} color={brand.ink} strokeWidth={2.2} />
        <Text style={s.noteText}>{state.message}</Text>
      </View>
    );
  }
  if (state.status === 'error') {
    return (
      <View style={[s.note, s.failed]} testID="shared-event-error">
        <Text style={[s.noteText, s.failedText]}>{state.message}</Text>
        <PillButton small tone="ink" label="Retry" accessibilityLabel="Retry" onPress={load} />
      </View>
    );
  }

  const ev = state.event;
  const place = [ev.locationName, ev.city].filter(Boolean).join(', ');
  return (
    <View style={s.ticket} testID="shared-event-preview">
      <EventPhoto coverUrl={ev.coverUrl} category={ev.category} width={360} style={s.photo}>
        <View style={s.badge}><Link size={16} color={brand.ink} strokeWidth={2.4} /><Text style={s.badgeText}>Shared with you</Text></View>
        <Text accessibilityRole="header" style={s.title}>{ev.title}</Text>
        {ev.hostHandle || ev.hostName ? <Text style={s.host}>{`Hosted by ${ev.hostName ?? `@${ev.hostHandle}`}`}</Text> : null}
      </EventPhoto>
      <TicketTear ground={brand.paper} line="#5A5A62" />
      <View style={s.stub}>
        <Text style={s.when}>{ev.startsAt ? eventWhen(ev.startsAt, ev.timezone) : 'Date to be announced'}</Text>
        {place ? <View style={s.place}><MapPin size={19} color={brand.onInk} strokeWidth={2.2} /><Text style={s.placeText} numberOfLines={2}>{place}</Text></View> : null}
        {ev.description ? <Text style={s.desc} numberOfLines={4}>{ev.description}</Text> : null}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  waiting:   { marginHorizontal: 16, marginTop: 20 },
  ticket:    { marginHorizontal: 16, marginTop: 20, borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.ink },
  photo:     { minHeight: 260, justifyContent: 'flex-end', alignItems: 'flex-start', padding: 20, paddingBottom: 12, gap: 6 },
  badge:     { flexDirection: 'row', alignItems: 'center', gap: 7, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 7, marginBottom: 6, backgroundColor: brand.paper },
  badgeText: { fontSize: 14, lineHeight: 18, fontWeight: '800', letterSpacing: -0.25, color: brand.ink },
  title:     { ...displayText(34), color: brand.paper },
  host:      { fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, color: brand.paper },
  stub:      { paddingHorizontal: 20, paddingTop: 2, paddingBottom: 22, gap: 9 },
  when:      { fontSize: 21, lineHeight: 26, fontWeight: '800', letterSpacing: -0.5, color: brand.paper, fontVariant: ['tabular-nums'] },
  place:     { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  placeText: { flex: 1, fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, color: brand.onInk },
  desc:      { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.paper, marginTop: 4 },
  note:      { flexDirection: 'row', alignItems: 'center', gap: 14, marginHorizontal: 16, marginTop: 20, padding: 20, borderRadius: corner.ticket, backgroundColor: brand.soft },
  noteText:  { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  failed:    { flexDirection: 'column', alignItems: 'flex-start' },
  failedText:{ flex: 0 },
});
