/**
 * What the pages of a working Buddy share: the top of a page, the numbers of a Buddy, the tiles that lead on, a request
 * or a session as a pass, and the time that is left to answer.
 */
import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';
import { Image } from 'expo-image';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, ArrowRight, Timer, type LucideIcon } from 'lucide-react-native';
import { brand, corner, displayText, voice } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { fallbackUriFor } from '../../lib/visuals/fallbackAssets.ts';
import { cityPhotoUri, type SceneName } from '../../lib/visuals/cityPhotos.ts';
import { buddyServiceName } from '../../lib/buddyServices.ts';
import { showClock } from '../../lib/meetupTime.ts';
import { countOf, lengthWords } from '../../features/trips/shared/tripWords.ts';
import type { BuddyBooking } from '../../services/rentABuddy.ts';
import { CityPhoto, type SHADES } from '../ui/CityPhoto.tsx';
import { ShimmerBox } from '../ui/ShimmerBox.tsx';
import { widthOf } from '../rentBuddy/widthOf.ts';
import { Big, DayBlock, PAD, Panel, column, lineSize } from '../rentabuddy/BookingKit.tsx';

/** Quiet words on paper and on the soft ground, 5.9:1 on the darker of the two. */
export const QUIET = '#5E5E65';

// ── Photographs ─────────────────────────────────────────────────────────────

/** A service without a photograph of its city shows what it is about. The second name is a picture that comes with the app. */
const SERVICE_SCENE: Record<string, SceneName> = {
  food: 'dinner', nightlife: 'nightlife', nature: 'trail', adventure: 'boat', arrival: 'wing', layover: 'sunset',
  language: 'coffee', content: 'coast', wellness: 'beach', other: 'friends',
};
const SERVICE_PICTURE: Record<string, string> = { city: 'attraction', culture: 'landmark', shopping: 'shopping' };

/** The photograph of a service. With `city` it is the city, where there is a photograph of it. */
export function ServicePhoto({ service, city, shade = 'foot', style, children }: React.PropsWithChildren<{
  service: string; city?: string | null; shade?: keyof typeof SHADES | 'none'; style?: StyleProp<ViewStyle>;
}>) {
  const own = city && cityPhotoUri(city) ? city : null, picture = SERVICE_PICTURE[service];
  const place = own ? { city: own } : picture ? {} : { scene: SERVICE_SCENE[service] ?? ('friends' as const) };
  return (
    <CityPhoto {...place} shade={shade} width={720} height={520} style={style}
      fallback={picture && !own ? <Image source={fallbackUriFor(picture) ?? undefined} style={StyleSheet.absoluteFill} contentFit="cover" accessible={false} alt="" pointerEvents="none" /> : undefined}>
      {children}
    </CityPhoto>
  );
}

// ── Words about a booking ───────────────────────────────────────────────────

/** The hour, the length and the people of a booking, as one line. */
export const bookingFacts = (b: Pick<BuddyBooking, 'startTime' | 'durationH' | 'groupSize'>) =>
  [b.startTime && showClock(b.startTime, 'numeric'), `${b.durationH}h`, countOf(b.groupSize, 'person', 'people')].filter(Boolean).join(' · ');

export const TIME_IS_OVER = 'Time is over';
/** How long an answer is still possible, or null where the server set no end. */
export function answerTime(answerBy: string | null | undefined, now: number): string | null {
  const end = answerBy ? Date.parse(answerBy) : NaN;
  if (!Number.isFinite(end)) return null;
  const minutes = Math.floor((end - now) / 60_000);
  return end <= now ? TIME_IS_OVER : minutes < 1 ? 'Under 1 min' : lengthWords(minutes);
}

/** The time that is left, on a pill. Orange on ink and on photographs, ink on orange. */
export function TimeLeft({ time, words = 'left to answer', dark }: { time: string | null; words?: string; dark?: boolean }) {
  if (!time) return null;
  const on = dark ? brand.paper : brand.ink;
  return (
    <View style={[s.time, dark && s.timeDark]}>
      <Timer size={17} strokeWidth={2.5} color={on} />
      <Text style={[s.timeText, { color: on }]}>{time === TIME_IS_OVER ? time : `${time} ${words}`}</Text>
    </View>
  );
}

// ── The top of a page ───────────────────────────────────────────────────────

/** The round button that leads back, on a photograph or on ink. */
export function RoundBack({ onPress, icon: Icon = ArrowLeft, label = 'Back' }: { onPress: () => void; icon?: LucideIcon; label?: string }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={8} style={({ pressed }) => [s.round, pressed && s.pressed]}>
      <Icon size={22} strokeWidth={2.4} color={brand.ink} />
    </Pressable>
  );
}

/** The way to the whole of a list, beside its heading. */
export function SeeAll({ name, onPress }: { name: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={name} onPress={onPress} style={({ pressed }) => [s.round, s.roundSoft, pressed && s.pressed]}>
      <ArrowRight size={21} strokeWidth={2.4} color={brand.ink} />
    </Pressable>
  );
}

// ── Numbers and ways on ─────────────────────────────────────────────────────

/** A number in the large print of a ticket, and what it counts. They stand beside each other without boxes. An amount stays in
 * one piece: it is printed as large as its place allows. `beside`: the other amounts of the group, two in a row, all in one size. */
export function Figure({ value, label, sub, on = brand.ink, quiet = QUIET, beside, style }: { value: string; label: string; sub?: string; on?: string; quiet?: string; beside?: readonly string[]; style?: StyleProp<ViewStyle> }) {
  const [width, setWidth] = useState(120), { fontScale } = useWindowDimensions();
  return (
    <View accessible onLayout={widthOf(setWidth)} style={[s.figure, { minWidth: 92 * Math.max(1, fontScale) }, beside && s.figurePair, beside && fontScale <= 1.25 && s.figureHalf, style]}>
      <Text style={[displayText(lineSize([value, ...beside ?? []], width, fontScale, 38, 18)), s.figureValue, { color: on }]}>{value}</Text>
      <Text style={[s.figureLabel, { color: on }]}>{label}</Text>
      {sub ? <Text style={[s.figureSub, { color: quiet }]}>{sub}</Text> : null}
    </View>
  );
}

const TILE = {
  orange: { ground: brand.orange, words: brand.ink, quiet: brand.ink },
  ink: { ground: brand.ink, words: brand.paper, quiet: brand.onInk },
  soft: { ground: brand.soft, words: brand.ink, quiet: QUIET },
  tint: { ground: brand.tint, words: brand.ink, quiet: '#55555C' },
} as const;

/** One of the places somebody goes to most, as a tile. */
export function WorkTile({ icon: Icon, label, sub, badge, tone = 'soft', onPress }: { icon: LucideIcon; label: string; sub: string; badge?: number; tone?: keyof typeof TILE; onPress: () => void }) {
  const look = TILE[tone], { fontScale } = useWindowDimensions();
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [s.tile, { backgroundColor: look.ground }, fontScale > 1.25 && s.tileWide, pressed && s.pressed]}>
      <View style={s.tileTop}>
        <Icon size={27} strokeWidth={2.2} color={look.words} />
        {badge ? <View style={[s.badge, { backgroundColor: look.words }]}><Text style={[s.badgeText, { color: look.ground }]}>{badge}</Text></View> : null}
      </View>
      <View style={{ gap: 3 }}>
        <Text style={[s.tileLabel, { color: look.words }]}>{label}</Text>
        <Text style={[s.tileSub, { color: look.quiet }]}>{sub}</Text>
      </View>
    </Pressable>
  );
}

/** A way on as a line of its own: what it is, in large words, and what it is for. */
export function WorkLink({ icon: Icon, label, sub, onPress }: { icon: LucideIcon; label: string; sub: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [s.link, pressed && s.pressed]}>
      <Icon size={25} strokeWidth={2.2} color={brand.ink} />
      <View style={s.linkWords}>
        <Text style={s.linkLabel}>{label}</Text>
        <Text style={s.linkSub}>{sub}</Text>
      </View>
      <ArrowRight size={21} strokeWidth={2.3} color={brand.ink} />
    </Pressable>
  );
}

/** A panel inside a part of a page that keeps the margin of the page already. */
export const Slab = ({ style, ...rest }: React.ComponentProps<typeof Panel>) => <Panel {...rest} style={[s.slab, style]} />;

// ── Bookings ────────────────────────────────────────────────────────────────

/** The booking that comes next, as a pass with a photograph behind it: of its city, or of the service where `about` says so,
 * because the page shows the city already. */
export function BookingPhotoPass({ booking: b, status, about, onPress }: { booking: BuddyBooking; status: string; about?: 'service'; onPress: () => void }) {
  const running = b.status === 'in_progress';
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [s.pass, pressed && s.pressed]}>
      <ServicePhoto service={b.category} city={about ? null : b.city} style={StyleSheet.absoluteFill} />
      <View style={[s.status, running && s.statusOn]}><Text style={s.statusText}>{status}</Text></View>
      <View style={s.passFoot}>
        <DayBlock date={b.bookingDate} tone="orange" />
        <View style={s.words}>
          <Big byDay most={34} inset={2 * PAD + 32 + 14 + 84} style={{ color: brand.paper }}>{buddyServiceName(b.category)}</Big>
          <Text style={s.passFacts}>{bookingFacts(b)}</Text>
          <Text style={s.passFacts}>{b.city}</Text>
          {b.notes ? <Text style={s.passNote} numberOfLines={2}>{b.notes}</Text> : null}
        </View>
      </View>
    </Pressable>
  );
}

/** Which photograph the row at `index` gets, so that no picture stands twice in a list: its city, else its service, else none. */
export function pictureFor(rows: readonly { city: string; category: string }[], index: number): 'city' | 'service' | undefined {
  const { city, category } = rows[index]!;
  if (rows.findIndex((r) => r.city === city) === index) return 'city';
  return rows.findIndex((r) => r.category === category) === index ? 'service' : undefined;
}

/** The head of a pass that is worked with below it: the photograph of the city or the service, the day, and what it is. */
export function PassHead({ service, city, date, photo, pill, on, left, title, line }: { service: string; city?: string | null; date?: string | null; /** Without it the head stays ink. */ photo?: 'city' | 'service';
  pill?: string; /** It is running now. */ on?: boolean; /** The time left to answer. */ left?: string | null; /** Null: the line says it all. */ title?: null; line: string }) {
  return (
    <View style={[s.passHead, photo && s.passHeadPhoto]}>
      {photo ? <ServicePhoto service={service} city={photo === 'city' ? city : null} style={StyleSheet.absoluteFill} /> : null}
      {pill ? <View style={[s.status, on && s.statusOn]}><Text style={s.statusText}>{pill}</Text></View> : null}
      <TimeLeft time={left ?? null} words="left" />
      <View style={s.passHeadFoot}>
        {date ? <DayBlock date={date} tone="orange" /> : null}
        <View style={s.words}>
          {title === null ? null : <Big byDay={!!date} most={36} inset={24 + 36 + 14 + 70} style={{ color: brand.paper }}>{buddyServiceName(service)}</Big>}
          <Text style={title === null ? s.passLine : s.passFacts}>{line}</Text>
        </View>
      </View>
    </View>
  );
}

/** A booking as a row: its day as a block, what it is, and what stands beside it. */
export function BookingRow({ booking: b, status, tone = 'ink', onPress, right }: { booking: BuddyBooking; status?: string | null; tone?: 'ink' | 'orange' | 'soft'; onPress: () => void; right?: React.ReactNode }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [s.row, pressed && s.pressed]}>
      <DayBlock date={b.bookingDate} tone={tone} />
      <View style={s.words}>
        <Text style={s.rowTitle}>{buddyServiceName(b.category)}</Text>
        <Text style={s.rowFacts}>{bookingFacts(b)}</Text>
        <Text style={s.rowFacts}>{b.city}</Text>
        {b.notes ? <Text style={s.rowFacts} numberOfLines={2}>{b.notes}</Text> : null}
        {status ? <Text style={s.rowStatus}>{status}</Text> : null}
      </View>
      {right ?? <ArrowRight size={21} strokeWidth={2.3} color={brand.ink} />}
    </Pressable>
  );
}

/** A booking for what it came to: the amount in large print, then what it was for. `children` are the lines below. */
export function MoneyRow({ date, amount, title, capital, children, onPress }: React.PropsWithChildren<{ date: string | null; amount: string; title: string; /** The word comes from the server in small letters. */ capital?: boolean; onPress: () => void }>) {
  const { width: screen, fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(Math.min(720, screen) - 4 * PAD - 116);
  return (
    <Pressable accessibilityRole="button" accessibilityHint="Opens the booking" onPress={onPress} style={({ pressed }) => [s.moneyRow, pressed && s.pressed]}>
      <DayBlock date={date} tone="ink" />
      <View onLayout={widthOf(setWidth)} style={s.words}>
        <Text style={[s.moneyAmount, displayText(lineSize([amount], width, fontScale, 27, 16))]}>{amount}</Text>
        <Text style={[s.moneyTitle, capital && { textTransform: 'capitalize' }]}>{title}</Text>
        {children}
      </View>
      <ArrowRight size={21} strokeWidth={2.3} color={brand.ink} style={{ marginTop: 5 }} />
    </Pressable>
  );
}

/** A quiet line of a row of money. */
export const MoneyWords = ({ children }: { children: React.ReactNode }) => <Text style={s.rowFacts}>{children}</Text>;

/** Nothing there yet, said in the room of one row and not as an empty page. */
export function Nothing({ icon: Icon, title, sub }: { icon: LucideIcon; title: string; sub?: string }) {
  return (
    <View style={s.nothing}>
      <Icon size={28} strokeWidth={2.1} color={brand.ink} />
      <View style={{ flex: 1 }}>
        <Text style={[s.tileLabel, { color: brand.ink }]}>{title}</Text>
        {sub ? <Text style={s.rowFacts}>{sub}</Text> : null}
      </View>
    </View>
  );
}

// ── While it is read, and pages of one message ──────────────────────────────

/** The page in its shape while it is read, and in words what is being read. */
export function WorkLoading({ label, tall = 220, rows = 3, style }: { label: string; /** The height of the large part at the top. */ tall?: number; rows?: number; style?: StyleProp<ViewStyle> }) {
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label} accessibilityState={{ busy: true }} style={[column, s.loading, style]}>
      <Text style={s.loadingText}>{label}</Text>
      {tall > 0 ? <ShimmerBox width="100%" height={tall} borderRadius={corner.card} /> : null}
      {Array.from({ length: rows }, (_, i) => (
        <View key={i} style={s.loadingRow}>
          <ShimmerBox width={66} height={82} borderRadius={20} />
          <View style={{ flex: 1, gap: 9 }}><ShimmerBox width="56%" height={18} borderRadius={9} /><ShimmerBox width="82%" height={13} borderRadius={7} /></View>
        </View>
      ))}
    </View>
  );
}

/** A page with one message about somebody's own account. Calm: no photograph, and nothing hangs. */
export function MessagePage({ icon: Icon, title, body, onBack, children }: React.PropsWithChildren<{ icon: LucideIcon; title: string; body: string; onBack: () => void }>) {
  const { top, bottom } = useSafeAreaInsets();
  return (
    <View style={s.message}>
      <ScrollView contentContainerStyle={[column, s.messageBody, { paddingTop: top + 12, paddingBottom: bottom + 28 }]}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={onBack} hitSlop={8} style={({ pressed }) => [s.round, s.roundSoft, pressed && s.pressed]}>
          <ArrowLeft size={22} strokeWidth={2.4} color={brand.ink} />
        </Pressable>
        <View style={s.messageWords}>
          <Icon size={44} strokeWidth={2} color={brand.ink} />
          <Big accessibilityRole="header" most={46} inset={2 * PAD} style={{ color: brand.ink }}>{title}</Big>
          <Text style={s.messageText}>{body}</Text>
        </View>
        <View style={{ gap: 10 }}>{children}</View>
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  words: { flex: 1, gap: 2 },

  time: { flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start', minHeight: 36, borderRadius: 18, paddingLeft: 12, paddingRight: 15, paddingVertical: 6, backgroundColor: brand.orange },
  timeDark: { backgroundColor: brand.ink },
  timeText: { fontSize: 15, lineHeight: 20, fontWeight: '800', letterSpacing: -0.3, fontVariant: ['tabular-nums'], flexShrink: 1 },

  round: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  roundSoft: { backgroundColor: brand.soft },

  figure: { flexGrow: 1, flexBasis: '28%' },
  figurePair: { flexBasis: 104 },
  figureHalf: { maxWidth: '47%' },
  figureValue: { fontVariant: ['tabular-nums'] },
  figureLabel: { fontSize: 15, lineHeight: 19, fontWeight: '700', letterSpacing: -0.25, marginTop: 4 },
  figureSub: { fontSize: 14, lineHeight: 19, letterSpacing: -0.15 },

  tile: { flexGrow: 1, flexBasis: '45%', minHeight: 164, borderRadius: corner.tile, padding: 17, gap: 20, justifyContent: 'space-between' },
  tileWide: { flexBasis: '100%', minHeight: 130 },
  tileTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 32 },
  tileLabel: { ...voice.card },
  tileSub: { fontSize: 14, lineHeight: 19, fontWeight: '500', letterSpacing: -0.15 },
  badge: { minWidth: 32, minHeight: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 9 },
  badgeText: { fontSize: 17, lineHeight: 21, fontWeight: '900', letterSpacing: -0.3, fontVariant: ['tabular-nums'] },
  link: { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 74, paddingVertical: 10 },
  linkWords: { flex: 1, gap: 1 },
  linkLabel: { fontSize: 19, lineHeight: 24, fontWeight: '800', letterSpacing: -0.5, color: brand.ink },
  linkSub: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: QUIET },

  slab: { marginHorizontal: 0, marginTop: 0 },

  pass: { minHeight: 268, borderRadius: corner.card, overflow: 'hidden', justifyContent: 'space-between', padding: 16, gap: 16, backgroundColor: brand.ink },
  status: { alignSelf: 'flex-start', minHeight: 36, justifyContent: 'center', borderRadius: 18, paddingHorizontal: 16, paddingVertical: 6, backgroundColor: brand.paper },
  statusOn: { backgroundColor: brand.orange },
  statusText: { fontSize: 15, lineHeight: 20, fontWeight: '800', letterSpacing: -0.3, color: brand.ink },
  passFoot: { flexDirection: 'row', alignItems: 'flex-end', gap: 14, paddingTop: 44 },
  passFacts: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.3, color: brand.paper },
  passNote: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.paper },

  passHead: { padding: 18, paddingBottom: 2, gap: 20, justifyContent: 'space-between' },
  passHeadPhoto: { minHeight: 218, paddingBottom: 14 },
  passHeadFoot: { flex: 1, flexDirection: 'row', alignItems: 'flex-end', gap: 14 },
  passLine: { ...voice.card, color: brand.paper },

  row: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 98, paddingVertical: 8 },
  rowTitle: { ...voice.card, color: brand.ink },
  rowFacts: { fontSize: 15, lineHeight: 21, letterSpacing: -0.2, color: QUIET },
  rowStatus: { fontSize: 15, lineHeight: 21, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },

  moneyRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 14, minHeight: 98, paddingVertical: 8 },
  moneyAmount: { paddingBottom: 3, fontVariant: ['tabular-nums'], color: brand.ink },
  moneyTitle: { fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  nothing: { flexDirection: 'row', alignItems: 'center', gap: 16, borderRadius: corner.tile, paddingHorizontal: 20, paddingVertical: 20, backgroundColor: brand.soft },

  loading: { paddingHorizontal: PAD, paddingTop: 18, gap: 14 },
  loadingText: { fontSize: 15, lineHeight: 21, letterSpacing: -0.2, color: QUIET },
  loadingRow: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 8 },

  message: { flex: 1, backgroundColor: brand.paper },
  messageBody: { flexGrow: 1, paddingHorizontal: PAD },
  messageWords: { flex: 1, justifyContent: 'center', gap: 18, paddingVertical: 40 },
  messageText: { fontSize: 18, lineHeight: 27, letterSpacing: -0.3, color: brand.ink },
});

