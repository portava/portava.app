/**
 * What is on in the city, among the posts of the grid. A post is a rounded photograph. An event is a ticket with a tear
 * line, orange while it is on and ink before that. A hidden gem is an arch, the shape of a doorway.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { Gem, MapPin } from 'lucide-react-native';
import { brand, corner, displayText, displayWidth } from '../../theme/brand.ts';
import { usePlaceImage } from '../../hooks/usePlaceImage.ts';
import type { GemsFeedItem } from '../../hooks/useGemsFeed.ts';
import type { EventListItem } from '../../services/events.ts';
import { mediaSignalRecorder } from '../../services/mediaInteractions.ts';
import { emitMediaSignal } from '../../features/media/telemetry/mediaTelemetry.ts';
import { eventOtherDay, eventWhen } from '../../lib/eventDateTime.ts';
import { spokenValue } from '../../lib/spokenValue.ts';
import { EventPhoto } from '../events/EventPhoto.tsx';
import { eventLook } from '../events/eventPicture.ts';
import { ImageSourceBadge } from '../visuals/ImageSourceBadge.tsx';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { DisplayMediaImage } from '../ui/DisplayMediaImage.tsx'; import { ImagePressable } from '../ui/ImagePressable.tsx';
import { TicketTear } from '../ui/Ticket.tsx';
import { phaseOf, wordsFor, type Activity } from '../pulse/cityBeat.ts';
import type { RoamExtra } from './roamWeave.ts';
import { ARCH_SHADE, WordsShade } from './WordsShade.tsx';

/** The print grows with the column: a phone has two of about 175 points, a wide window two of 350. */
const PRINT = {
  small: { title: 17, titleLine: 20, big: 27, pad: 14, name: 22 },
  large: { title: 22, titleLine: 26, big: 40, pad: 20, name: 32 },
} as const;
const printFor = (width: number) => (width >= 250 ? PRINT.large : PRINT.small);
const LINE = 17, TEAR = 18, TITLE_LINES = 3, NAME_LINES = 4;
/** Above and below the title, above the stub's first line, below its last, and between its lines. */
const ROOM = 12 + 2 + 14 + 4;

/** The height of a tile is known before it is drawn: the grid places all tiles by it. */
export function extraTileHeight(extra: RoamExtra, width: number, fontScale: number): number {
  const print = printFor(width);
  if (extra.kind === 'gem') return Math.round(Math.max(width * 1.42, width * 0.62 + gemWords(width, fontScale)));
  return Math.round(width * 0.6 + ROOM + TEAR + fontScale * (TITLE_LINES * print.titleLine + 2 * LINE + Math.ceil(print.big * 1.02)));
}

/** The room that the words of a gem take when they are as long as they may be: a long name is printed smaller. */
const gemWords = (width: number, fontScale: number) =>
  Math.ceil(fontScale * (NAME_LINES * printFor(width).name * 0.8 + 2 * LINE)) + 6 + 18;

interface TileProps { width: number; height: number; fontScale: number; now: number; /** Its picture is loaded once it comes near. */ near: boolean }

export function RoamExtraTile({ extra, ...size }: TileProps & { extra: RoamExtra }) {
  return extra.kind === 'event'
    ? <EventTile {...size} event={extra.event} activity={extra.activity} again={extra.again} />
    : <GemTile {...size} gem={extra.gem} />;
}

/** Each pair of words and ground is above 4.5:1. */
const PAPER = {
  running: { ground: brand.orange, words: brand.ink, big: brand.ink, quiet: brand.ink, tear: '#7E2414' },
  soon: { ground: brand.ink, words: brand.paper, big: brand.accent, quiet: brand.onInk, tear: '#5A5A62' },
  later: { ground: brand.ink, words: brand.paper, big: brand.paper, quiet: brand.onInk, tear: '#5A5A62' },
  gone: { ground: brand.soft, words: brand.ink, big: brand.ink, quiet: '#5D5D64', tear: '#A9A9B1' },
} as const;

/** The stub: which of the three it is, and the figure that goes with it. */
export function ticketWords(activity: Activity, now: number): { state: string; big: string } {
  const phase = phaseOf(activity, now);
  // It ended while it was on the screen. The next list comes without it.
  if (phase === 'gone') return { state: 'Over', big: 'Ended' };
  const { state, big } = wordsFor(activity, now);
  return { state: (phase === 'later' && eventOtherDay(activity.startAt, activity.zone, new Date(now))) || state, big };
}

function EventTile({ event, activity, again, width, height, fontScale, now, near }: TileProps & { event: EventListItem; activity: Activity; again: boolean }) {
  'use no memo'; const paper = PAPER[phaseOf(activity, now)], print = printFor(width), room = width - 2 * print.pad;
  const { state, big } = ticketWords(activity, now);
  const place = [activity.full && 'Full', activity.place].filter(Boolean).join(' · ');
  const cover = usePlaceImage({
    url: event.coverUrl ?? null, disclaimerRequired: event.coverDisclaimerRequired ?? null, disclaimerText: event.coverDisclaimerText ?? null,
  });
  return (
    <View style={{ width, height }} testID={`roam-event-${event.id}`}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Event: ${event.title}${activity.place ? `, ${activity.place}` : ''}`}
        accessibilityValue={spokenValue([state, big, activity.full && 'Full', eventWhen(event.startsAt, event.timezone)].filter(Boolean).join(', '))}
        onPress={() => router.push(`/event/${event.id}` as never)}
        style={({ pressed }) => [s.ticket, { backgroundColor: paper.ground }, pressed && s.pressed]}
      >
        {!near ? <View style={s.photo} />
          : again ? <CityPhoto scene={eventLook(event.category).scene} shade="none" width={width * 2} height={width * 2} style={s.photo} />
            : <EventPhoto coverUrl={event.coverUrl} category={event.category} width={width} shade="none" style={s.photo} />}
        <View style={{ paddingHorizontal: print.pad, paddingTop: 12 }}>
          <Text style={[s.title, { fontSize: print.title, lineHeight: print.titleLine, color: paper.words }]} numberOfLines={TITLE_LINES}>{event.title}</Text>
        </View>
        <TicketTear ground={brand.paper} line={paper.tear} size={TEAR} />
        <View style={{ paddingHorizontal: print.pad, paddingBottom: 14, gap: 1 }}>
          <Text style={[s.line, { color: paper.words }]} numberOfLines={1}>{state}</Text>
          <Text numberOfLines={1} style={[displayText(Math.min(print.big, Math.floor(room / (displayWidth(big) * fontScale)))), { lineHeight: Math.ceil(print.big * 1.02), color: paper.big }]}>{big}</Text>
          {place ? <Text style={[s.line, { color: paper.quiet }]} numberOfLines={1}>{place}</Text> : null}
        </View>
      </Pressable>
      {/* Over the picture and not inside the button: a button in a button is one that a screen reader cannot reach. */}
      <View style={s.source} pointerEvents="box-none">
        <ImageSourceBadge sourceLabel={cover.sourceLabel} disclaimerRequired={cover.disclaimerRequired} disclaimerText={cover.disclaimerText} style={s.sourcePill} />
      </View>
    </View>
  );
}

function GemTile({ gem, width, height, fontScale, near }: TileProps & { gem: GemsFeedItem }) {
  const print = printFor(width), name = gem.location?.name ?? gem.caption ?? 'Hidden gem', room = width - 2 * print.pad;
  const picture = gem.media.find((one) => one.type === 'image') ?? gem.media[0];
  const uri = picture ? (picture.type === 'image' ? picture.url : picture.thumbnailUrl) : null;
  const longest = Math.max(...name.split(/\s+/).map(displayWidth));
  const size = Math.max(16, Math.min(print.name, Math.floor(room / (Math.max(longest, displayWidth(name) / 2.8) * fontScale))));
  // Without a picture of its own the arch shows the city, which is not the place that the tile names.
  const note = !uri || picture?.provenanceLabel === 'illustrative' ? 'Illustrative image' : gem.location?.city;
  const open = () => {
    emitMediaSignal(mediaSignalRecorder, 'gem_open', { mediaId: gem.id, gemId: gem.gemId, placeId: gem.location?.canonicalPlaceId, surface: 'grid_gems' });
    router.push(`/gems/${encodeURIComponent(gem.gemId ?? gem.id)}` as never);
  };
  return (
    <ImagePressable
      testID={`roam-gem-${gem.id}`}
      accessibilityRole="button" accessibilityLabel={`Hidden gem: ${name}`} accessibilityValue={spokenValue(note)}
      onPress={open}
      style={({ pressed }) => [s.arch, { width, height, borderTopLeftRadius: width / 2, borderTopRightRadius: width / 2 }, pressed && s.pressed]}
    >
      {near ? (
        <CityPhoto city={gem.location?.city} shade="none" width={width * 2} height={height * 2} style={StyleSheet.absoluteFill}>
          {uri ? <DisplayMediaImage uri={uri} width={width} height={height} thumbnailWidth={Math.round(width * 2)} resizeMode="cover" style={StyleSheet.absoluteFill} /> : null}
        </CityPhoto>
      ) : null}
      <View style={{ paddingHorizontal: print.pad, paddingBottom: 18 }}>
        <WordsShade colors={ARCH_SHADE} fade={72} />
        <View style={s.kind}>
          <Gem size={14} color={brand.accent} strokeWidth={2.4} />
          <Text style={[s.line, s.light]} numberOfLines={1}>Hidden gem</Text>
        </View>
        <Text style={[displayText(size), s.light, s.name]} numberOfLines={NAME_LINES}>{name}</Text>
        {note ? (
          <View style={s.kind}>
            {note === gem.location?.city ? <MapPin size={13} color={brand.paper} strokeWidth={2.2} /> : null}
            <Text style={[s.line, s.light]} numberOfLines={1}>{note}</Text>
          </View>
        ) : null}
      </View>
    </ImagePressable>
  );
}

const s = StyleSheet.create({
  ticket: { flex: 1, borderRadius: corner.ticket, overflow: 'hidden' },
  pressed: { opacity: 0.92, transform: [{ scale: 0.975 }] },
  photo: { flex: 1, minHeight: 0 },
  title: { fontWeight: '800', letterSpacing: -0.5 },
  line: { fontSize: 13, lineHeight: LINE, fontWeight: '700', letterSpacing: -0.2, flexShrink: 1 },
  light: { color: brand.paper },
  source: { position: 'absolute', top: 10, left: 10, right: 10 },
  sourcePill: { backgroundColor: brand.paper, borderColor: brand.paper },
  arch: { overflow: 'hidden', justifyContent: 'flex-end', backgroundColor: brand.ink, borderBottomLeftRadius: corner.tile, borderBottomRightRadius: corner.tile },
  kind: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  name: { marginTop: 3, marginBottom: 3 },
});
