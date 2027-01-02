/** What the pages of Trails and of Trending are made of: a line of stops, the tile of a Trail, and the words where there is nothing to show. */
import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Calendar, FileText, MapPin, Route as RouteIcon, type LucideIcon } from 'lucide-react-native';
import { brand, corner, displayText, voice } from '../../../theme/brand.ts';
import { icon } from '../../../theme/tokens.ts';
import { CachedImage } from '../../../components/CachedImage.tsx';
import { CityPhoto } from '../../../components/ui/CityPhoto.tsx';
import { TicketShape } from '../../../components/ui/Ticket.tsx';
import { PillButton } from '../../../components/place/PhotoPage.tsx';
import { cityPhotoUri } from '../../../lib/visuals/cityPhotos.ts';
import { codeWords } from '../../../lib/codeWords.ts';
import { haversineKm } from '../../../utils/geoDistance.ts';
import { spokenValue } from '../../../lib/spokenValue.ts';
import { usePlaceName, placeLabel, useItemTitle, type fetchItemTitle, type fetchPlaceName } from '../shared/placeNames.ts';
import { areaOf, pictureOf, pointOf, type Point } from './stop.ts';
import { hrefForItem, lifecycleNote, SOURCE_LABEL } from './trailModel.ts';
import type { Trail, TrailModuleItem } from './trailsApi.ts';

/** Nothing here, not switched on, or it could not be read: said large, with the way on where there is one. */
export function Notice({ icon: Icon, text, testID, action }: { icon: LucideIcon; text: string; testID?: string; action?: { label: string; onPress: () => void; testID?: string } }) {
  return (
    <View style={s.notice}>
      <View style={s.noticeMark}><View style={StyleSheet.absoluteFill}><TicketShape width={88} height={62} tilted /></View><View><Icon size={32} strokeWidth={2.1} color={brand.ink} /></View></View>
      <Text style={s.noticeText} testID={testID}>{text}</Text>
      {action ? <PillButton tone="ink" label={action.label} onPress={action.onPress} testID={action.testID} /> : null}
    </View>
  );
}

/** A travel scene stands here, no picture of this Trail or its city: said beside it. */
export const ANY_TRAIL = 'Illustrative photo, not of this Trail';

const nameOfCity = (city: string) => city.charAt(0).toUpperCase() + city.slice(1);

/** Which Trails of a list lie on a photograph: the first of each city. The same picture twice would say nothing about the second. */
export function onPhoto(trails: readonly Trail[]): boolean[] {
  const seen = new Set<string>();
  return trails.map(({ destination }) => {
    const picture = cityPhotoUri(destination) ?? 'elsewhere';
    return !seen.has(picture) && !!seen.add(picture);
  });
}

/** A Trail in a list: its name in large print, on the photograph of its city or on ink. */
export function TrailTile({ trail, photo, note, onPress, open, testID }: { trail: Trail; photo: boolean; /** In place of its description. */ note?: string | null; onPress: () => void; /** Before its name, for those who hear it. */ open: string; testID?: string }) {
  const life = note === undefined ? lifecycleNote(trail.lifecycle) : null, about = note === undefined ? trail.description : note, illustrated = photo && !cityPhotoUri(trail.destination) ? ANY_TRAIL : null;
  const words = (
    <>
      {trail.destination ? <Text style={[s.where, !photo && { color: brand.accent }]}>{nameOfCity(trail.destination)}</Text> : null}
      <Text style={s.name} numberOfLines={4}>{trail.title}</Text>
      {about ? <Text style={s.about} numberOfLines={note === undefined ? 2 : undefined}>{about}</Text> : null}
      {life ? <Text style={s.life}>{life}</Text> : null}
      {illustrated ? <Text style={s.life}>{illustrated}</Text> : null}
    </>
  );
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${open} ${trail.title}`} accessibilityValue={spokenValue([trail.destination, life, about, illustrated].filter(Boolean).join(', '))} testID={testID} onPress={onPress}
      style={({ pressed }) => [s.tile, pressed && s.pressed]}>
      {photo ? <CityPhoto city={trail.destination} scene={cityPhotoUri(trail.destination) ? undefined : 'trail'} shade="hero" width={1200} height={900} style={s.tilePhoto}>{words}</CityPhoto> : <View style={s.tileInk}>{words}</View>}
    </Pressable>
  );
}

/** Closer than two houses it is the same spot, or the two were only ever placed at the middle of their area. */
const farWords = (km: number) => (km < 0.02 ? null : km < 1 ? `${Math.round(km * 100) * 10} m` : `${km < 10 ? Math.round(km * 10) / 10 : Math.round(km)} km`);

/** The stops of a Trail along a line, each with its photograph where it has one, and how far it lies from the one above. */
export function StopLine({ items, onNavigate, loadPlaceName, loadItemTitle }: {
  items: readonly TrailModuleItem[]; onNavigate: (href: string) => void; loadPlaceName: typeof fetchPlaceName; loadItemTitle: typeof fetchItemTitle;
}) {
  const [points, setPoints] = useState<Record<string, Point>>({});
  const onPoint = useCallback((id: string, point: Point) => setPoints((old) => (old[id] ? old : { ...old, [id]: point })), []);
  return (
    <View>
      {items.map((item, i) => {
        const here = points[item.id], before = i > 0 ? points[items[i - 1].id] : undefined;
        const props = { item, onNavigate, far: here && before ? farWords(haversineKm(before.lat, before.lng, here.lat, here.lng)) : null };
        return (
          <View key={item.id} style={s.stop}>
            <View style={s.rail} aria-hidden>
              <View style={[s.line, i === 0 && s.lineFirst, i === items.length - 1 && s.lineLast]} />
              <View style={s.dot} />
            </View>
            {item.sourceType === 'place'
              ? <PlaceStop {...props} load={loadPlaceName} onPoint={onPoint} />
              : <OtherStop {...props} load={loadItemTitle} />}
          </View>
        );
      })}
    </View>
  );
}

interface StopProps { item: TrailModuleItem; onNavigate: (href: string) => void; /** From the stop above, as the crow flies. */ far: string | null }

function PlaceStop({ load, onPoint, ...rest }: StopProps & { load: typeof fetchPlaceName; onPoint: (id: string, point: Point) => void }) {
  const state = usePlaceName(rest.item.sourceId, load), place = state.state === 'ok' ? state.data : null, point = pointOf(place);
  const id = rest.item.id, lat = point?.lat, lng = point?.lng;
  useEffect(() => { if (lat !== undefined && lng !== undefined) onPoint(id, { lat, lng }); }, [id, lat, lng, onPoint]);
  return <Stop {...rest} picture={pictureOf(place)} title={placeLabel(state)} known={!!place} note={place ? [codeWords(place.category), areaOf(place)].filter(Boolean).join(', ') : null} />;
}

function OtherStop({ load, ...rest }: StopProps & { load: typeof fetchItemTitle }) {
  const title = useItemTitle(rest.item.sourceType, rest.item.sourceId, load), kind = SOURCE_LABEL[rest.item.sourceType] ?? 'Item';
  return <Stop {...rest} title={title ?? kind} known note={title ? kind : null} />;
}

function Stop({ item, onNavigate, far, picture, title, known, note }: StopProps & { picture?: string | null; title: string; known: boolean; note: string | null }) {
  const href = hrefForItem(item), Icon = item.sourceType === 'place' ? MapPin : item.sourceType === 'event' ? Calendar : item.sourceType === 'route' ? RouteIcon : FileText;
  return (
    <Pressable
      style={({ pressed }) => [s.stopBody, pressed && s.pressed]} onPress={href ? () => onNavigate(href) : undefined} disabled={!href}
      accessibilityRole={href ? 'button' : undefined} testID={`trail-item-${item.id}`}
    >
      {picture ? <CachedImage source={{ uri: picture }} thumbnailWidth={1000} style={s.stopPhoto} resizeMode="cover" fallbackLabel="" /> : null}
      <View style={s.stopWords}>
        <Text style={known ? s.stopName : s.stopUnknown} numberOfLines={3}>{title}</Text>
        {note ? <View style={s.stopKind}>{picture ? null : <Icon size={16} strokeWidth={2.2} color={brand.secondary} />}<Text style={s.small}>{note}</Text></View> : null}
        {far ? <Text style={s.small}>About {far} from the stop above</Text> : null}
        {!href ? <Text style={s.small}>Not viewable in the app</Text> : null}
      </View>
    </Pressable>
  );
}

const s = StyleSheet.create({
  pressed: { opacity: 0.9, transform: [{ scale: 0.98 }] },
  notice: { alignItems: 'flex-start', gap: 18, paddingVertical: 26 },
  noticeMark: { width: 88, height: 62, alignItems: 'center', justifyContent: 'center' },
  noticeText: { ...voice.section, fontSize: 24, lineHeight: 29, color: brand.ink },

  tile: { borderRadius: corner.card, overflow: 'hidden' },
  tilePhoto: { minHeight: 290, borderRadius: corner.card, justifyContent: 'flex-end', padding: 22, gap: 5 },
  tileInk: { minHeight: 150, borderRadius: corner.card, justifyContent: 'flex-end', padding: 22, gap: 5, backgroundColor: brand.ink },
  where: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.paper },
  name: { ...displayText(31), color: brand.paper },
  about: { fontSize: 16, lineHeight: 22, fontWeight: '500', letterSpacing: -0.25, color: brand.paper },
  life: { fontSize: 14, lineHeight: 19, fontWeight: '600', color: brand.paper },

  stop: { flexDirection: 'row', gap: 14 },
  rail: { width: icon.s18, alignItems: 'center' },
  line: { position: 'absolute', top: 0, bottom: 0, width: 4, backgroundColor: brand.orange },
  lineFirst: { top: 18, borderTopLeftRadius: 2, borderTopRightRadius: 2 },
  lineLast: { bottom: undefined, height: 18 },
  dot: { marginTop: 9, width: icon.s18, height: icon.s18, borderRadius: icon.s18 / 2, borderWidth: 5, borderColor: brand.orange, backgroundColor: brand.paper },
  stopBody: { flex: 1, minWidth: 0, minHeight: 48, paddingBottom: 26, gap: 12 },
  stopPhoto: { width: '100%', aspectRatio: 1.62, borderRadius: corner.tile, backgroundColor: brand.soft },
  stopWords: { gap: 3, paddingTop: 5 },
  stopName: { ...voice.card, color: brand.ink },
  stopUnknown: { fontSize: 17, lineHeight: 24, letterSpacing: -0.3, color: brand.secondary },
  stopKind: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  small: { flexShrink: 1, fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary, fontVariant: ['tabular-nums'] },
});
