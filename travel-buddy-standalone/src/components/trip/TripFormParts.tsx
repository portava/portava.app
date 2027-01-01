/**
 * The parts New trip and Edit trip are made of. Both begin with the place: a photograph with one question, which turns
 * into the chosen city. Then the days, large, like the print of a ticket. The rest of the form stands on white paper.
 *
 * Nothing here knows what a trip is stored as: the pages keep their own state, checks and saving.
 */
import React, { useState } from 'react';
import {
  ActivityIndicator, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions,
  type LayoutChangeEvent, type StyleProp, type TextInputProps, type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AlertCircle, ArrowLeft, ArrowRight, CalendarDays, ImagePlus, MapPin, X } from 'lucide-react-native';
import { brand, corner, displayText, displayWidth, fitDisplay, voice } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { cityPhotoUri, type SceneName } from '../../lib/visuals/cityPhotos.ts';
import { formatISODay, fromISODate } from '../../lib/dateTime/formatters.ts'; import { spokenValue } from '../../lib/spokenValue.ts';
import { SettingsButton, SettingsSwitch, TextField } from '../settings/SettingsUI.tsx';
import { CachedImage } from '../CachedImage.tsx';
import { PhotoShade } from '../events/PhotoShade.tsx';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { TicketTear } from '../ui/Ticket.tsx';
import { TiltHeading } from '../ui/TiltHeading.tsx';

/** The column of the form on a screen wider than a phone. */
const COLUMN = 720;
const DANGER = '#B3261E';

// ── The place ───────────────────────────────────────────────────────────────

/** A headline out of what was chosen. Only its last word hangs. */
export function placeHeadline(cities: readonly string[]): { lead: string; accent: string } {
  if (cities.length === 0) return { lead: 'Where are you', accent: 'going?' };
  if (cities.length > 1) return { lead: `Off to ${cities.length}`, accent: 'cities' };
  const words = cities[0].trim().split(/\s+/);
  const accent = words.pop() ?? '';
  return { lead: ['Off to', ...words].join(' '), accent };
}

interface PlaceHeroProps {
  /** The name of the page, small beside the way back: the headline below is the question. */
  title: string;
  onBack: () => void;
  /** What was chosen so far: none, one city, or the stops of a trip through several. */
  cities: readonly string[];
  /** Shown while no city is chosen, or for one we have no photograph of. */
  scene: SceneName;
  onLayout?: (event: LayoutChangeEvent) => void;
  children?: React.ReactNode;
}

export function PlaceHero({ title, onBack, cities, scene, onLayout, children }: PlaceHeroProps) {
  const insets = useSafeAreaInsets();
  const { width: windowWidth, height, fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(Math.min(windowWidth, COLUMN));
  const { lead, accent } = placeHeadline(cities);
  const scale = Math.max(1, Math.min(fontScale, 1.35));
  // "Ho Chi Minh City" breaks into two lines: what has to fit is its longest word, not all of it.
  const longest = [...lead.split(' '), accent].reduce((most, word) => (displayWidth(word) > displayWidth(most) ? word : most), '');
  const room = Math.min(width, COLUMN) - 48;
  const size = Math.round(Math.min(fitDisplay([lead.length > 14 ? longest : lead, accent], room, 74, 26), room / displayWidth(longest)) / scale);
  const known = cities.find(city => cityPhotoUri(city));
  return (
    <CityPhoto city={known} scene={known ? undefined : scene} shade="hero" width={1000} height={1200}
      style={[s.hero, { minHeight: Math.max(430, Math.min(620, height * 0.6)) }]}>
      <View onLayout={event => { setWidth(event.nativeEvent.layout.width); onLayout?.(event); }} style={StyleSheet.absoluteFill} pointerEvents="none" />
      <View style={[s.column, s.bar, { paddingTop: Platform.OS === 'web' ? insets.top + 12 : Math.max(insets.top + 4, 54) }]}>
        <Pressable onPress={onBack} hitSlop={9} accessibilityRole="button" accessibilityLabel="Back"
          style={({ pressed }) => [s.round, pressed && s.pressed]}>
          <ArrowLeft size={22} color={brand.ink} strokeWidth={2.3} />
        </Pressable>
        <Text style={s.barTitle} accessibilityRole="header" numberOfLines={1}>{title}</Text>
      </View>
      <View style={[s.column, s.heroWords]}>
        <TiltHeading key={accent} lead={lead} accent={accent} size={size} color={brand.paper} />
        {children}
      </View>
    </CityPhoto>
  );
}

/** The answer to the question. Open and clear are siblings: each is its own 48pt target, and clearing never opens the picker. */
export function PlaceAnswer({ name, onOpen, onClear, wrong }: {
  name: string | null; onOpen: () => void; onClear: () => void; /** The form was sent without it. */ wrong?: boolean;
}) {
  return (
    <View style={[s.answer, wrong && s.answerWrong]}>
      <Pressable style={({ pressed }) => [s.answerOpen, pressed && s.dim]} onPress={onOpen} accessibilityRole="button"
        accessibilityLabel={`Destination: ${name ?? 'Choose a city…'}`}>
        <MapPin size={22} strokeWidth={2.3} color={brand.orange} />
        <Text style={s.answerText} numberOfLines={2}>{name ?? 'Choose a city…'}</Text>
      </Pressable>
      {name ? (
        <Pressable style={s.answerClear} onPress={onClear} accessibilityRole="button" accessibilityLabel="Clear destination">
          <X size={20} strokeWidth={2.3} color={brand.ink} />
        </Pressable>
      ) : <View style={s.answerGo}><ArrowRight size={20} strokeWidth={2.4} color={brand.ink} /></View>}
    </View>
  );
}

/** Under the answer: one city, or a trip through several. */
export function MultiCityChoice({ value, onChange, testID }: { value: boolean; onChange: (value: boolean) => void; testID?: string }) {
  return (
    <View style={s.multi}>
      <Text style={s.multiText}>Multi-city</Text>
      <SettingsSwitch value={value} onValueChange={onChange} accessibilityLabel="Toggle multi-city mode" testID={testID} />
    </View>
  );
}

// ── The form ────────────────────────────────────────────────────────────────

/** White paper under the photograph, one column wide. */
export function FormBody({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[s.column, s.body, style]}>{children}</View>;
}

export function FormBlock({ title, hint, children, onLayout }: {
  title: string; hint?: string; children: React.ReactNode; onLayout?: (event: LayoutChangeEvent) => void;
}) {
  return (
    <View style={s.block} onLayout={onLayout}>
      <View style={s.blockHead}>
        <Text style={s.blockTitle}>{title}</Text>
        {hint ? <Text style={s.blockHint}>{hint}</Text> : null}
      </View>
      {children}
    </View>
  );
}

/** The name of the trip, written as large as it will be read. */
export function NameField({ wrong, ...input }: TextInputProps & { wrong?: boolean }) {
  return <TextField autoCapitalize="words" placeholderTextColor="#8A8A92" {...input} style={[s.name, wrong && s.nameWrong]} />;
}

export function NotesField(input: TextInputProps) {
  return <TextField multiline numberOfLines={4} textAlignVertical="top" {...input} style={s.notes} />;
}

// ── The days ────────────────────────────────────────────────────────────────

const DAY_WIDTH = 118, DAY_GAP = 16;
const MS_PER_DAY = 86_400_000;
/** Nights between two stored days. Both are read as UTC, so a change of the clocks in between counts for nothing. */
function nightsBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) / MS_PER_DAY);
}

/** The size at which every one of these days stands on one line: two next to each other where a card has the room, else below each other. */
export function daySize(days: readonly string[], room: number, fontScale: number, max: number, locale?: string): number {
  const half = (room - DAY_GAP) / 2, each = days.length > 1 && half >= DAY_WIDTH ? half : room;
  const longest = Math.max(...days.map(day => displayWidth(formatISODay(day, locale, { month: 'short', day: 'numeric' }))));
  return Math.min(max, Math.floor(each / longest)) / Math.max(1, fontScale);
}

/** One day, as large as an airport code. The year stands with the weekday: a trip is planned long before it. */
export function BigDay({ word, date, size = 46, color = brand.paper, quiet = brand.onInk, locale }: {
  word: string; date: string; size?: number; color?: string; quiet?: string; locale?: string;
}) {
  return (
    <View style={s.day}>
      <Text style={[s.dayWord, { color: quiet }]}>{word}</Text>
      <Text style={[displayText(size), s.dayNumber, { color }]} numberOfLines={1} adjustsFontSizeToFit>
        {formatISODay(date, locale, { month: 'short', day: 'numeric' })}
      </Text>
      <Text style={[s.dayWord, { color: quiet }]}>
        {`${formatISODay(date, locale, { weekday: 'long' })}, ${formatISODay(date, locale, { year: 'numeric' })}`}
      </Text>
    </View>
  );
}

export { PageClock } from '../ui/DarkPage.tsx';

/** What the days come to, in words. */
export function nightsText(from: string, to: string): string {
  const nights = nightsBetween(from, to);
  return nights <= 0 ? 'A day trip' : nights === 1 ? '1 night' : `${nights} nights`;
}

/** Both days as the print of a ticket. The whole of it opens the calendar; the stub below clears them. */
export function DaysTicket({ start, end, text, onOpen, onClear }: {
  start: string | null; end: string | null;
  /** The same in one line, for a screen reader, and what stands here while no day is chosen. */
  text: string;
  onOpen: () => void; onClear: () => void;
}) {
  const { width, fontScale } = useWindowDimensions();
  const from = start && fromISODate(start) ? start : null, to = end && fromISODate(end) ? end : null;
  if (!from && !to) {
    return (
      <Pressable style={({ pressed }) => [s.daysEmpty, pressed && s.pressed]} onPress={onOpen} accessibilityRole="button" accessibilityLabel={`Trip dates: ${text}`}>
        <CalendarDays size={26} strokeWidth={2.1} color={brand.ink} />
        <Text style={s.daysEmptyText}>{text}</Text>
        <View style={s.daysGo}><ArrowRight size={20} strokeWidth={2.4} color={brand.paper} /></View>
      </Pressable>
    );
  }
  const size = daySize([from, to].filter((day): day is string => !!day), Math.min(width, COLUMN) - 80, fontScale, 48);
  return (
    <View style={s.days}>
      <Pressable style={({ pressed }) => [s.daysOpen, pressed && s.dim]} onPress={onOpen} accessibilityRole="button" accessibilityLabel={`Trip dates: ${text}`}>
        {from ? <BigDay word="First day" date={from} size={size} /> : null}
        {to ? <BigDay word="Last day" date={to} size={size} /> : null}
      </Pressable>
      <TicketTear ground={brand.paper} line="#5A5A62" />
      <View style={s.daysStub}>
        <Text style={s.daysNights}>{from && to ? nightsText(from, to) : from ? 'No last day yet' : 'No first day yet'}</Text>
        <Pressable style={s.daysClear} onPress={onClear} accessibilityRole="button" accessibilityLabel="Clear trip dates">
          <X size={20} strokeWidth={2.3} color={brand.paper} />
        </Pressable>
      </View>
    </View>
  );
}

// ── The cover ───────────────────────────────────────────────────────────────

/** An empty cover lies on the photograph the trip has without one. */
export function CoverEmpty({ city, scene, words, onPress, busy, accessibilityLabel, ...said }: {
  city?: string | null; scene: SceneName; words: string; onPress: () => void; busy: boolean;
  accessibilityLabel: string; accessibilityHint?: string; testID?: string;
}) {
  const known = cityPhotoUri(city) ? city : null;
  return (
    <Pressable {...said} accessibilityLabel={accessibilityLabel} accessibilityValue={spokenValue(words)} onPress={onPress} disabled={busy} accessibilityRole="button" accessibilityState={{ busy }}
      style={({ pressed }) => [s.cover, pressed && s.pressed]}>
      <CityPhoto city={known} scene={known ? undefined : scene} shade="even" width={900} height={600} style={s.coverPhoto}>
        <View style={s.coverPill}>
          {busy ? <ActivityIndicator size="small" color={brand.ink} /> : <ImagePlus size={20} strokeWidth={2.3} color={brand.ink} />}
          <Text style={s.coverPillText}>{words}</Text>
        </View>
      </CityPhoto>
    </Pressable>
  );
}

export function CoverChosen({ uri, video, onChange, onRemove, busy, changeLabel, removeLabel }: {
  uri: string; /** The page draws its own film: only it knows the length. */ video?: React.ReactNode;
  onChange: () => void; onRemove: () => void; busy: boolean; changeLabel: string; removeLabel: string;
}) {
  return (
    <View style={[s.cover, s.coverChosen]}>
      {video ?? <CachedImage source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" />}
      <View pointerEvents="none" style={StyleSheet.absoluteFill}><PhotoShade shade="foot" /></View>
      <View style={s.coverActions}>
        <SettingsButton small tone="paper" label="Change" accessibilityLabel={changeLabel} onPress={onChange} busy={busy} disabled={busy} />
        <SettingsButton small tone="ink" label="Remove" accessibilityLabel={removeLabel} onPress={onRemove} disabled={busy} />
      </View>
    </View>
  );
}

// ── The foot ────────────────────────────────────────────────────────────────

/** The one main button stays in reach, and what went wrong stands right above it. */
export function FormFoot({ error, hint, label, busy, onPress }: {
  error: string | null; hint?: string | null; label: string; busy: boolean; onPress: () => void;
}) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[s.foot, { paddingBottom: Math.max(insets.bottom, 14) }]}>
      <View style={s.footColumn}>
        {error ? (
          <View style={s.error}>
            <AlertCircle size={18} color={DANGER} strokeWidth={2.3} />
            <Text style={s.errorText} accessibilityRole="alert">{error}</Text>
          </View>
        ) : null}
        {hint ? <Text style={s.footHint}>{hint}</Text> : null}
        <SettingsButton tone="main" label={label} onPress={onPress} busy={busy} disabled={busy} />
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  column: { width: '100%', maxWidth: COLUMN, alignSelf: 'center' },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
  dim: { opacity: 0.8 },

  hero: { borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8, justifyContent: 'space-between' },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20 },
  round: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: brand.paper, alignItems: 'center', justifyContent: 'center' },
  barTitle: { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.35, color: brand.paper, flexShrink: 1 },
  heroWords: { paddingHorizontal: 24, paddingTop: 40, paddingBottom: 20, gap: 14 },

  answer: { flexDirection: 'row', alignItems: 'stretch', minHeight: 64, borderRadius: 32, backgroundColor: brand.paper, borderWidth: 3, borderColor: brand.paper },
  answerWrong: { borderColor: brand.orange },
  answerOpen: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 58, paddingLeft: 18, paddingVertical: 8 },
  answerText: { flex: 1, fontSize: 19, lineHeight: 24, fontWeight: '800', letterSpacing: -0.45, color: brand.ink },
  answerClear: { width: 48, minHeight: 48, marginRight: 6, alignItems: 'center', justifyContent: 'center' },
  answerGo: {
    width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, margin: 7, alignSelf: 'center', backgroundColor: brand.orange,
    alignItems: 'center', justifyContent: 'center', pointerEvents: 'none',
  },
  multi: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 44, paddingHorizontal: 4 },
  multiText: { ...voice.button, color: brand.paper },

  body: { paddingHorizontal: 20, paddingTop: 30, paddingBottom: 40, gap: 38 },
  block: { gap: 14 },
  blockHead: { gap: 4 },
  blockTitle: { ...voice.section, color: brand.ink },
  blockHint: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },
  name: {
    fontSize: 27, fontWeight: '800', letterSpacing: -0.9, minHeight: 64, paddingHorizontal: 0, paddingVertical: 10,
    borderWidth: 0, borderBottomWidth: 3, borderBottomColor: brand.ink, borderRadius: 0,
  },
  nameWrong: { borderBottomColor: DANGER },
  notes: { minHeight: 132, paddingTop: 14, borderRadius: corner.tile },

  daysEmpty: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 88, borderRadius: corner.ticket, backgroundColor: brand.soft, paddingHorizontal: 20, paddingVertical: 16 },
  daysEmptyText: { ...voice.card, fontSize: 19, lineHeight: 24, flex: 1, color: brand.ink },
  daysGo: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: brand.ink, alignItems: 'center', justifyContent: 'center' },
  days: { borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.ink },
  daysOpen: { flexDirection: 'row', flexWrap: 'wrap', columnGap: DAY_GAP, rowGap: 14, minHeight: 96, paddingHorizontal: 20, paddingTop: 20, paddingBottom: 8 },
  day: { flexGrow: 1, flexShrink: 1, flexBasis: DAY_WIDTH, gap: 3 },
  dayWord: { fontSize: 14, lineHeight: 18, fontWeight: '600', letterSpacing: -0.15 },
  dayNumber: { fontVariant: ['tabular-nums'] },
  daysStub: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingLeft: 20, paddingRight: 10, paddingBottom: 8, marginTop: -4 },
  daysNights: { ...voice.button, color: brand.paper, flex: 1 },
  daysClear: { width: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' },

  cover: { borderRadius: corner.card, overflow: 'hidden' },
  coverPhoto: { minHeight: 190, alignItems: 'center', justifyContent: 'center', padding: 20 },
  coverPill: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, borderRadius: 26, paddingHorizontal: 22, paddingVertical: 12, backgroundColor: brand.paper },
  coverPillText: { ...voice.button, color: brand.ink, flexShrink: 1, textAlign: 'center' },
  coverChosen: { minHeight: 230, justifyContent: 'flex-end', backgroundColor: brand.soft },
  coverActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, padding: 16 },

  foot: { backgroundColor: brand.paper, borderTopWidth: 1, borderTopColor: brand.line, paddingHorizontal: 20, paddingTop: 12 },
  footColumn: { width: '100%', maxWidth: COLUMN - 40, alignSelf: 'center', gap: 10 },
  error: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  errorText: { flex: 1, fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.2, color: DANGER },
  footHint: { fontSize: 14, lineHeight: 19, color: brand.secondary },
});
