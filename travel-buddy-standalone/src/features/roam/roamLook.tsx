/**
 * What the pages for outings are drawn with. An outing is a ticket: where one meets, in the largest letters that fit,
 * over the tear line; the day, the hour and what can be done about it on the stub. The paper is the state, as with the
 * tickets of the Events page: ink for one to come, orange for one that is on, pale for one that is over.
 */
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';
import { AlertTriangle, MapPin, type LucideIcon } from 'lucide-react-native';
import { brand, corner, displayText, fitDisplay, sizeThatFits, voice } from '../../theme/brand.ts';
import { eventClock, eventDay } from '../../lib/eventDateTime.ts';
import { dayTime } from '../../lib/dateTime/dayTime.ts';
import { webName, webState } from '../../lib/spokenOnWeb.ts';
import { FieldInput, SwitchMark, choice, field } from '../../components/ui/formKit.tsx';
import { TicketTear } from '../../components/ui/Ticket.tsx';
import { TiltHeading } from '../../components/ui/TiltHeading.tsx';
import { PageHero } from '../../components/trips/PageHero.tsx';

export const ROAM_COLUMN = 720;

export const PAPERS = {
  ahead: { ground: brand.ink, words: brand.paper, quiet: brand.onInk, tear: '#5A5A62', sign: brand.paper },
  now: { ground: brand.orange, words: brand.ink, quiet: brand.ink, tear: '#7E2414', sign: brand.paper },
  past: { ground: brand.soft, words: brand.ink, quiet: '#5D5D64', tear: '#A9A9B1', sign: brand.paper },
} as const;
export type Paper = keyof typeof PAPERS;

const TONES = {
  /** The one main action of a view. */
  main: { box: { backgroundColor: brand.orange }, on: brand.ink },
  ink: { box: { backgroundColor: brand.ink }, on: brand.paper },
  soft: { box: { backgroundColor: brand.soft }, on: brand.ink },
  /** On a soft panel, or the main one on ink. */
  paper: { box: { backgroundColor: brand.paper }, on: brand.ink },
  /** Every other way on, on ink. */
  dim: { box: { backgroundColor: brand.inkLine }, on: brand.paper },
} as const;
export type Tone = keyof typeof TONES;
/** 5.3:1, on white and on the soft panel alike. */
const MISSING = { box: { backgroundColor: '#E6E7EB' }, on: '#5D5D64' };

/** Its name is what it says. `main` and `ink` take the width of their column, the others that of their words. */
export function RoamButton({ label, spoken, run, disabled = false, missing = false, tone = 'soft', icon: Icon, wide = tone === 'main' || tone === 'ink', style, testID }: {
  label: string; run: () => void; disabled?: boolean;
  /** What it belongs to, said after its label where the same button stands under each of several things. */
  spoken?: string;
  /** Something has to be filled in first. It is as shut as a `disabled` one, but calm and grey, not a faded orange. */
  missing?: boolean; tone?: Tone; icon?: LucideIcon; wide?: boolean; style?: StyleProp<ViewStyle>; testID?: string;
}) {
  const look = missing ? MISSING : TONES[tone], shut = disabled || missing;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={spoken ? `${label}, ${spoken}` : undefined} accessibilityState={{ disabled: shut }} disabled={shut} onPress={run} testID={testID}
      style={({ pressed }) => [s.button, wide && s.wide, look.box, disabled && !missing && s.off, pressed && choice.pressed, style]}>
      {Icon ? <Icon size={wide ? 21 : 18} strokeWidth={2.3} color={look.on} style={s.whole} /> : null}
      <Text style={[s.buttonText, wide && s.wideText, { color: look.on }]}>{label}</Text>
    </Pressable>
  );
}

/**
 * A yes or no. Its name says what is allowed, and stays the same; the mark, and what a screen reader says after the
 * name, tell whether it is. In a browser the space bar turns it through lib/spaceKeyOnWeb.ts, as every switch there.
 */
export function RoamSwitch({ label, help, on, run, disabled = false }: { label: string; /** What it does, where the name alone cannot say it. */ help?: string; on: boolean; run: () => void; disabled?: boolean }) {
  return (
    <Pressable accessibilityRole="switch" accessibilityLabel={label} accessibilityHint={help} accessibilityState={{ checked: on, disabled }}
      {...webState({ checked: on }, 'switch')} {...webName(label, help)} disabled={disabled} onPress={run}
      style={({ pressed }) => [s.switch, disabled && s.off, pressed && choice.pressed]}>
      <View style={[s.fill, { gap: 3 }]}>
        <Text style={s.strong}>{label}</Text>
        {help ? <Text style={roam.quiet}>{help}</Text> : null}
      </View>
      <SwitchMark on={on} />
    </Pressable>
  );
}

/** One line of a form. `large`: the question the whole page hangs on. */
export function RoamField({ label, spoken, value, set, number = false, large, placeholder }: {
  label: string; /** As on RoamButton. */ spoken?: string; value: string; set: (v: string) => void; number?: boolean; large?: boolean; placeholder?: string;
}) {
  return (
    <View style={s.field}>
      <Text style={field.label}>{label}</Text>
      <FieldInput accessibilityLabel={spoken ? `${label}, ${spoken}` : label} value={value} onChangeText={set} autoCapitalize="none" placeholder={placeholder}
        keyboardType={number ? 'number-pad' : 'default'} style={large ? s.large : undefined} />
    </View>
  );
}

/** What has to be read before anything is pressed. */
export function RoamNotice({ children, icon: Icon = AlertTriangle, loud, style }: { children: React.ReactNode; icon?: LucideIcon; loud?: boolean; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[s.notice, loud && s.loud, style]}>
      <Icon size={22} strokeWidth={2.4} color={brand.ink} style={s.noticeIcon} />
      <View style={s.noticeWords}>{children}</View>
    </View>
  );
}

/** The answer to the last press. It stands over the foot of the page, wherever that is scrolled to. */
export function RoamAnswer({ children }: { children: string }) {
  return (
    <View style={s.answer}>
      <Text style={s.answerText} accessibilityLiveRegion="polite">{children}</Text>
    </View>
  );
}

/** What is being read. The ring says that it still goes on. */
export function RoamWaiting({ children }: { children: string }) {
  return (
    <View style={s.waiting}>
      <ActivityIndicator size="small" color={brand.ink} />
      <Text style={[roam.title, { flexShrink: 1 }]}>{children}</Text>
    </View>
  );
}

/** The headline of a page below the phone's own bar: as large as its longer line allows, up to 58. */
export function RoamHeadline({ lead, accent }: { lead: string; accent: string }) {
  const { width, fontScale } = useWindowDimensions();
  const size = Math.round(fitDisplay([lead, accent], Math.min(width, ROAM_COLUMN) - 48, 58) / Math.max(1, Math.min(fontScale, 1.35)));
  return <TiltHeading lead={lead} accent={accent} size={size} accentColor={brand.strong} />;
}

/** The photograph at the top, no wider than the column under it. On a wide screen it is a sheet of its own there. */
export function RoamHero(props: React.ComponentProps<typeof PageHero>) {
  const wide = useWindowDimensions().width > ROAM_COLUMN;
  return <View style={[s.hero, wide && s.heroWide]}><PageHero {...props} /></View>;
}

const sameYear = (iso: string, other: string | Date = new Date()) => new Date(iso).getFullYear() === new Date(other).getFullYear();
/** The hour of a moment of an outing, and its day too when that is not the day it starts (`beside`): "Fri, Jan 1, 1:30 AM". */
export function hourBeside(iso: string, beside: string): string {
  const year = sameYear(iso, beside) ? null : { year: 'numeric' as const };
  const day = eventDay(iso, null, { weekday: 'short', month: 'short', day: 'numeric', ...year });
  return day && (year || day !== eventDay(beside)) ? `${day}, ${eventClock(iso)}` : eventClock(iso);
}
/** "1 place", "2 places". */
export const places = (count: number) => `${count} ${count === 1 ? 'place' : 'places'}`;
export const readable = (iso: string | null | undefined): iso is string => !!iso && Number.isFinite(Date.parse(iso));

/** The day in large figures beside the weekday and the hour. Spoken once, as one sentence. */
export function TicketWhen({ startsAt, endsAt, paper, unknown }: { startsAt?: string | null; endsAt?: string | null; paper: Paper; /** Said when there is no time that can be read. */ unknown?: string }) {
  'use no memo'; const look = PAPERS[paper], words = { color: look.words }, quiet = { color: look.quiet }; // the year is written unless it is this one
  if (!readable(startsAt)) return unknown ? <Text style={[s.strong, words]}>{unknown}</Text> : null;
  const until = readable(endsAt) ? hourBeside(endsAt, startsAt) : '';
  return (
    <View accessible accessibilityLabel={`Starts ${dayTime(startsAt)}${readable(endsAt) ? `, ends ${dayTime(endsAt)}` : ''}`} style={s.when}>
      <View style={s.date}>
        <Text style={[s.day, words]}>{eventDay(startsAt, null, { day: 'numeric' })}</Text>
        <Text style={[s.month, quiet]}>{eventDay(startsAt, null, { month: 'short', ...(sameYear(startsAt) ? null : { year: 'numeric' }) })}</Text>
      </View>
      <View style={s.hours}>
        <Text style={[s.hour, words]}>{eventDay(startsAt, null, { weekday: 'short' })}, {eventClock(startsAt)}</Text>
        {until ? <Text style={[s.line, quiet]}>until {until}</Text> : null}
      </View>
    </View>
  );
}

export interface TicketFact { icon: LucideIcon; text: string; /** In the strong ink of the ticket. */ strong?: boolean }

/** One outing. What can be done about it (`children`) stands on the same paper, under everything else. */
export function OutingTicket({ paper, over, title, place, sign, startsAt, endsAt, unknownStart, facts = [], picture, most = 38, children }: {
  paper: Paper;
  /** A quiet word over the name: what the name is. */
  over?: string;
  title: string; place?: string;
  /** The state, in words. */
  sign?: React.ReactNode;
  startsAt?: string | null; endsAt?: string | null; unknownStart?: string;
  facts?: TicketFact[];
  picture?: React.ReactNode;
  most?: number;
  children?: React.ReactNode;
}) {
  const look = PAPERS[paper], { width: windowWidth, fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(Math.min(windowWidth, ROAM_COLUMN) - 32);
  const size = sizeThatFits(title, width - 44, fontScale, most, 21);
  return (
    <View style={[s.ticket, { backgroundColor: look.ground }]} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
      {picture}
      <View style={s.head}>
        {sign ? <View style={s.signs}>{typeof sign === 'string' ? <View style={[s.sign, { backgroundColor: look.sign }]}><Text style={s.signText}>{sign}</Text></View> : sign}</View> : null}
        <View style={s.name}>
          {over ? <Text style={[s.line, { color: look.quiet }]}>{over}</Text> : null}
          <Text accessibilityRole="header" style={[displayText(size), { lineHeight: Math.ceil(size * 1.06), color: look.words }]}>{title}</Text>
          {place ? <View style={s.fact}><MapPin size={18} strokeWidth={2.3} color={look.quiet} style={s.factIcon} /><Text style={[s.place, { color: look.words }]}>{place}</Text></View> : null}
        </View>
      </View>
      <TicketTear ground={brand.paper} line={look.tear} />
      <View style={s.stub}>
        <TicketWhen startsAt={startsAt} endsAt={endsAt} paper={paper} unknown={unknownStart} />
        {facts.map(({ icon: Icon, text, strong }) => (
          <View key={text} style={s.fact}>
            <Icon size={18} strokeWidth={2.3} color={strong ? look.words : look.quiet} style={s.factIcon} />
            <Text style={[strong ? s.strong : s.line, s.fill, { color: strong ? look.words : look.quiet }]}>{text}</Text>
          </View>
        ))}
        {children}
      </View>
    </View>
  );
}

export const roam = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  /** The one column of a page. */
  body: { width: '100%', maxWidth: ROAM_COLUMN, alignSelf: 'center', paddingHorizontal: 16, paddingTop: 14, paddingBottom: 40, gap: 14 },
  /** Words directly on the page stand a little further in than the tickets. */
  words: { paddingHorizontal: 8 },
  chapter: { ...voice.section, color: brand.ink, paddingHorizontal: 8, marginTop: 18 },
  title: { ...voice.card, color: brand.ink },
  text: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.ink },
  quiet: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: '#5D5D64' },
  strong: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  panel: { backgroundColor: brand.soft, borderRadius: corner.card, padding: 18, gap: 12 },
  inset: { backgroundColor: brand.paper, borderRadius: 20, padding: 16, gap: 10 },
  /** Several small actions beside each other. */
  acts: { flexDirection: 'row', flexWrap: 'wrap', gap: 9 },
  fields: { gap: 16 },
});

const s = StyleSheet.create({
  fill: { flex: 1 },
  waiting: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 8, paddingVertical: 6 },
  strong: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  button: { alignSelf: 'flex-start', maxWidth: '100%', minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 24, paddingHorizontal: 18, paddingVertical: 11 },
  buttonText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, flexShrink: 1, textAlign: 'center' },
  wide: { alignSelf: 'stretch', minHeight: 56, borderRadius: 28, paddingHorizontal: 22, paddingVertical: 14, gap: 10 },
  wideText: { ...voice.button, fontWeight: '800' },
  whole: { flexShrink: 0 },
  off: { opacity: 0.45 },
  switch: { minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 14, borderRadius: 20, backgroundColor: brand.soft, paddingHorizontal: 16, paddingVertical: 13 },
  field: { gap: 8 },
  large: { minHeight: 66, fontSize: 24, fontWeight: '800', letterSpacing: -0.8 },
  notice: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, borderRadius: 20, backgroundColor: brand.tint, paddingHorizontal: 16, paddingVertical: 14 },
  loud: { backgroundColor: brand.orange },
  noticeIcon: { marginTop: 1 },
  noticeWords: { flex: 1, gap: 10 },
  answer: { backgroundColor: brand.ink, borderTopLeftRadius: 26, borderTopRightRadius: 26, paddingHorizontal: 24, paddingTop: 18, paddingBottom: 30 },
  answerText: { ...voice.card, fontSize: 18, lineHeight: 24, color: brand.paper, width: '100%', maxWidth: ROAM_COLUMN - 48, alignSelf: 'center' },

  hero: { width: '100%', maxWidth: ROAM_COLUMN, alignSelf: 'center' },
  heroWide: { marginTop: 12, borderTopLeftRadius: corner.card + 8, borderTopRightRadius: corner.card + 8, overflow: 'hidden' },
  ticket: { borderRadius: corner.card, overflow: 'hidden' },
  head: { paddingHorizontal: 22, paddingTop: 20, paddingBottom: 6, gap: 14 },
  signs: { alignItems: 'flex-start' },
  sign: { borderRadius: 16, paddingHorizontal: 13, paddingVertical: 7 },
  signText: { fontSize: 15, lineHeight: 19, fontWeight: '800', letterSpacing: -0.3, color: brand.ink },
  name: { gap: 5 },
  place: { ...voice.card, fontSize: 18, lineHeight: 23, flexShrink: 1 },
  stub: { paddingHorizontal: 22, paddingTop: 2, paddingBottom: 20, gap: 12 },
  when: { flexDirection: 'row', alignItems: 'flex-start', gap: 16, marginBottom: 2 },
  date: { minWidth: 46 },
  day: { ...voice.code, fontSize: 46, lineHeight: 47 },
  month: { fontSize: 15, lineHeight: 19, fontWeight: '700', letterSpacing: -0.2 },
  hours: { flex: 1, gap: 2, paddingTop: 7 },
  hour: { fontSize: 21, lineHeight: 26, fontWeight: '900', letterSpacing: -0.75 },
  line: { fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25 },
  fact: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  factIcon: { marginTop: 2 },
});
