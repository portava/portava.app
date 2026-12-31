/** The pieces of an event's page below its ticket, and the pages that stand in for it. */
import React from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions, type PressableProps } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, ArrowUpRight, Lock, type LucideIcon } from 'lucide-react-native';
import { brand, corner, displayText, sizeThatFits, voice } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { UserAvatarButton } from '../interaction/UserAvatarButton.tsx';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { FrontStatusBar } from '../ui/FrontStatusBar.tsx';
import { ShimmerBox } from '../ui/ShimmerBox.tsx';
import { TicketShape, TicketTear } from '../ui/Ticket.tsx';
import { TiltHeading } from '../ui/TiltHeading.tsx';
import { PAGE_EDGE, RoundButton } from './EventKit.tsx';

interface EventNoticeProps {
  /** Named in the bar: the event, where the viewer may know its name. */
  name: string;
  onBack: () => void;
  icon: LucideIcon;
  lead: string;
  accent: string;
  /** A word on the state, above the headline. */
  badge?: { label: string; bg: string; fg: string };
  /** What the way back is called. */
  back?: string;
  children?: React.ReactNode;
}

/** A page that has no event to show, and says why. */
export function EventNotice({ name, onBack, icon: Icon, lead, accent, badge, back = 'Go back', children }: EventNoticeProps) {
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  return (
    <>
      <FrontStatusBar style="dark" />
      <View style={[s.bar, { paddingTop: insets.top + 10 }]}>
        <RoundButton label={back} icon={ArrowLeft} onPress={onBack} />
        <Text style={s.barName} numberOfLines={1}>{name}</Text>
      </View>
      <View style={s.notice}>
        <View style={s.mark}>
          <View style={StyleSheet.absoluteFill}><TicketShape width={84} height={60} tilted /></View>
          <View><Icon size={32} color={brand.ink} strokeWidth={2.1} /></View>
        </View>
        {badge ? <View style={[s.badge, { backgroundColor: badge.bg }]}><Text style={[s.badgeText, { color: badge.fg }]}>{badge.label}</Text></View> : null}
        <TiltHeading lead={lead} accent={accent} size={sizeThatFits(`${lead} ${accent}`, Math.min(width, 520) - 2 * PAGE_EDGE, Math.max(1, fontScale), 48, 24)} accentColor={brand.strong} />
        {children}
      </View>
    </>
  );
}

/** What a notice says, and what can be done about it. */
export const noticeText = { fontSize: 17, lineHeight: 25, letterSpacing: -0.25, color: brand.secondary } as const;

/** The shape of the page while the event is on its way. `low` is the page of a meetup, which has no photograph. */
export function EventWaiting({ onBack, name = 'Event', back = 'Go back', low }: { onBack: () => void; name?: string; back?: string; low?: boolean }) {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  return (
    <>
      <FrontStatusBar style="light" />
      <View style={[s.waitPhoto, { minHeight: low ? 300 : Math.max(380, Math.min(600, height * 0.6)) }]}>
        <View style={[s.bar, { paddingTop: insets.top + 10 }]}>
          <RoundButton label={back} icon={ArrowLeft} on="raised" onPress={onBack} />
          <Text style={[s.barName, { color: brand.paper }]} numberOfLines={1}>{name}</Text>
        </View>
        <View style={s.waitWords}>
          <ShimmerBox height={46} width="84%" borderRadius={12} style={s.onInk} />
          <ShimmerBox height={46} width="58%" borderRadius={12} style={s.onInk} />
        </View>
      </View>
      <View style={s.waitStub}>
        <TicketTear ground={brand.paper} line="#5A5A62" />
        <View style={s.waitFacts}>
          <ShimmerBox height={26} width="52%" borderRadius={9} style={s.onInk} />
          <View style={s.waitWhen}>
            <ShimmerBox height={54} width={78} borderRadius={12} style={s.onInk} />
            <ShimmerBox height={54} width={176} borderRadius={12} style={s.onInk} />
          </View>
          <ShimmerBox height={16} borderRadius={8} style={s.onInk} />
        </View>
      </View>
    </>
  );
}

interface Face { id: string; handle: string | null; avatarUrl: string | null }

/** Who goes. Each face opens its Passport. */
export function Faces({ people, going }: { people: readonly Face[]; going: number }) {
  const { width } = useWindowDimensions();
  const size = width < 360 ? avatar.s48 : 58;
  const shown = people.slice(0, 5);
  return (
    <View style={s.faces}>
      {shown.map((one, at) => (
        <View key={one.id} style={[s.face, { borderRadius: size }, at > 0 && s.faceNext]}>
          <UserAvatarButton userId={one.id} handle={one.handle} avatarUrl={one.avatarUrl} size={size} />
        </View>
      ))}
      {going > 5 ? (
        <View style={[s.face, s.faceNext, { borderRadius: size }]}>
          <View style={[s.more, { width: size, height: size, borderRadius: size / 2 }]}><Text style={s.moreText} maxFontSizeMultiplier={1.3}>+{going - 5}</Text></View>
        </View>
      ) : null}
    </View>
  );
}

interface ToolProps extends Omit<PressableProps, 'children' | 'style'> {
  label: string;
  icon: LucideIcon;
  tone?: 'ink' | 'soft' | 'on';
  busy?: React.ReactNode;
}

/** A tile with one thing the viewer can do with the event. `on`: it is set. */
export function Tool({ label, icon: Icon, tone = 'soft', busy, ...rest }: ToolProps) {
  const ink = tone === 'ink' ? brand.paper : brand.ink, { fontScale } = useWindowDimensions();
  return (
    <Pressable accessibilityRole="button" style={({ pressed }) => [s.tool, { flexBasis: 102 * Math.max(1, fontScale) }, tone === 'ink' && s.toolInk, tone === 'on' && s.toolOn, pressed && s.pressed]} {...rest}>
      {busy ?? <Icon size={24} color={ink} strokeWidth={2.2} />}
      <Text style={[s.toolText, { color: ink }]}>{label}</Text>
    </Pressable>
  );
}

interface PlacePanelProps {
  name: string;
  city: string | null;
  /** The exact spot is held back from this viewer. */
  held: boolean;
  spoken: { text?: string } | undefined;
  onOpen: () => void;
  children?: React.ReactNode;
}

/** Where it is, on a photograph of the city. The whole panel opens the maps of the phone. */
export function PlacePanel({ name, city, held, spoken, onOpen, children }: PlacePanelProps) {
  const { fontScale } = useWindowDimensions();
  return (
    <CityPhoto city={city} shade="hero" width={800} height={640} style={s.place}>
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={onOpen}
        accessibilityRole="button"
        accessibilityLabel="Open location in maps"
        accessibilityValue={spoken}
      />
      <View style={s.placeWords} pointerEvents="none">
        <Text style={[displayText((name.length > 26 ? 27 : 33) / Math.max(1, fontScale)), s.placeName]}>{name}</Text>
        {city ? <Text style={s.placeCity}>{city}</Text> : null}
        {held ? (
          <View style={s.held}>
            <Lock size={15} color={brand.paper} strokeWidth={2.4} />
            <Text style={s.heldText}>Exact location shown after RSVP</Text>
          </View>
        ) : null}
      </View>
      {children}
    </CityPhoto>
  );
}

/** A row that leads to another page. */
export function WayRow({ title, note, ...rest }: Omit<PressableProps, 'children' | 'style'> & { title: string; note?: string }) {
  return (
    <Pressable style={({ pressed }) => [s.way, pressed && s.pressed]} {...rest}>
      <View style={s.wayWords}>
        <Text style={s.wayTitle}>{title}</Text>
        {note ? <Text style={s.wayNote}>{note}</Text> : null}
      </View>
      <ArrowUpRight size={24} color={brand.ink} strokeWidth={2.3} />
    </Pressable>
  );
}

/** One thing the host asks for. */
export function Demand({ icon: Icon, children }: { icon: LucideIcon; children: React.ReactNode }) {
  return (
    <View style={s.demand}>
      <Icon size={22} color={brand.ink} strokeWidth={2.2} />
      <Text style={s.demandText}>{children}</Text>
    </View>
  );
}

/** A panel that states something plainly: a refusal, a place in the queue. */
export function PlainPanel({ icon: Icon, title, children, tone = 'soft', ...rest }: {
  icon: LucideIcon; title?: string; children?: React.ReactNode; tone?: 'soft' | 'tint' | 'ink'; testID?: string;
}) {
  const ink = tone === 'ink' ? brand.paper : brand.ink;
  return (
    <View style={[s.panel, tone === 'tint' && s.panelTint, tone === 'ink' && s.panelInk]} {...rest}>
      <Icon size={24} color={ink} strokeWidth={2.2} />
      <View style={s.panelWords}>
        {title ? <Text style={[s.panelTitle, { color: ink }]}>{title}</Text> : null}
        {typeof children === 'string' ? <Text style={[s.panelText, { color: ink }]}>{children}</Text> : children}
      </View>
    </View>
  );
}

export const panelText = { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.ink } as const;

/** The host's own words, large while they are few. */
export function Story({ children }: { children: string }) {
  return <Text style={children.length > 260 ? s.storyLong : s.story}>{children}</Text>;
}

const s = StyleSheet.create({
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16 },
  barName: { flex: 1, fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },
  notice: { flex: 1, width: '100%', maxWidth: 520, alignSelf: 'center', justifyContent: 'center', alignItems: 'flex-start', paddingHorizontal: PAGE_EDGE, paddingBottom: 96, gap: 14 },
  mark: { width: 84, height: 60, alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  badge: { borderRadius: 16, paddingHorizontal: 13, paddingVertical: 6 },
  badgeText: { fontSize: 14, lineHeight: 19, fontWeight: '800', letterSpacing: -0.25 },
  waitPhoto: { backgroundColor: brand.ink, justifyContent: 'space-between' },
  waitWords: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: PAGE_EDGE, paddingBottom: 26, gap: 10 },
  waitStub: { backgroundColor: brand.ink, overflow: 'hidden', borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8 },
  waitFacts: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: PAGE_EDGE, paddingTop: 12, paddingBottom: 30, gap: 18 },
  waitWhen: { flexDirection: 'row', gap: 22 },
  onInk: { backgroundColor: brand.inkLine },
  faces: { flexDirection: 'row', alignItems: 'center' },
  face: { borderWidth: 3, borderColor: brand.paper, backgroundColor: brand.paper },
  faceNext: { marginLeft: -15 },
  more: { alignItems: 'center', justifyContent: 'center', backgroundColor: brand.ink },
  moreText: { fontSize: 17, lineHeight: 21, fontWeight: '800', letterSpacing: -0.4, color: brand.paper, fontVariant: ['tabular-nums'] },
  tool: { flexGrow: 1, minHeight: 102, borderRadius: corner.ticket, padding: 15, justifyContent: 'space-between', alignItems: 'flex-start', gap: 14, backgroundColor: brand.soft },
  toolInk: { backgroundColor: brand.ink },
  toolOn: { backgroundColor: brand.tint },
  toolText: { fontSize: 15, lineHeight: 19, fontWeight: '800', letterSpacing: -0.35 },
  place: { minHeight: 280, borderRadius: corner.card, justifyContent: 'flex-end', padding: 22, gap: 18 },
  placeWords: { gap: 4, paddingTop: 70 },
  placeName: { color: brand.paper },
  placeCity: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.3, color: brand.paper },
  held: { flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 6 },
  heldText: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.paper, flexShrink: 1 },
  way: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 52, paddingVertical: 6 },
  wayWords: { flex: 1 },
  wayTitle: { ...voice.card, color: brand.ink },
  wayNote: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },
  demand: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  demandText: { flex: 1, fontSize: 18, lineHeight: 24, fontWeight: '700', letterSpacing: -0.4, color: brand.ink },
  panel: { flexDirection: 'row', gap: 14, borderRadius: corner.ticket, padding: 20, backgroundColor: brand.soft },
  panelTint: { backgroundColor: brand.tint },
  panelInk: { backgroundColor: brand.ink },
  panelWords: { flex: 1, gap: 4 },
  panelTitle: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.4 },
  panelText,
  story: { fontSize: 21, lineHeight: 30, fontWeight: '500', letterSpacing: -0.45, color: brand.ink },
  storyLong: { fontSize: 17, lineHeight: 26, letterSpacing: -0.25, color: brand.ink },
});
