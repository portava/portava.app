/**
 * A shared thing in a conversation: a place, an event, a trip, a gem, a post, a meetup.
 *
 * All of them are one ticket: what kind of thing it is, its name in large type, the one or two facts that decide,
 * and under the tear line the one thing to do with it. Yours is ink, theirs lies on soft ground, like the bubbles.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View, type AccessibilityState, type AccessibilityValue, type StyleProp, type ViewStyle } from 'react-native';
import { ArrowUpRight, type LucideIcon } from 'lucide-react-native';
import { ImagePressable } from '../../../components/ui/ImagePressable.tsx';
import { TicketTear } from '../../../components/ui/Ticket.tsx';
import { corner } from '../../../theme/brand.ts';
import { useTelegraphPalette, type TelegraphPalette } from '../theme/telegraphTheme.ts';
import { useSharedCardWidth } from '../sharing/useSharedCardWidth.ts';
import { spokenValue } from '../../../lib/spokenValue.ts';
import { say, pressedLook } from './look.ts';

export interface TicketInk { ground: string; words: string; quiet: string; line: string; fill: string; button: string; buttonText: string }

/** The colours of a ticket of yours or theirs, for what is drawn on it. */
export function ticketInk(p: TelegraphPalette, mine: boolean): TicketInk {
  return mine
    ? { ground: p.sentBubble, words: p.sentText, quiet: p.sentTextMute, line: 'rgba(255,255,255,0.28)', fill: 'rgba(255,255,255,0.14)', button: p.sentText, buttonText: p.scheme === 'dark' ? p.surface : p.sentBubble }
    : { ground: p.recvBubble, words: p.recvText, quiet: p.mute, line: p.scheme === 'dark' ? 'rgba(255,255,255,0.22)' : 'rgba(20,20,22,0.2)', fill: p.scheme === 'dark' ? p.chipFill : p.surfaceRaised, button: p.main, buttonText: p.mainOn };
}
export const useTicketInk = (mine: boolean): TicketInk => ticketInk(useTelegraphPalette(), mine);

export interface TicketAction {
  label: string; onPress: () => void; Icon?: LucideIcon; testID?: string; accessibilityLabel?: string; accessibilityHint?: string;
  accessibilityRole?: 'button' | 'link'; accessibilityState?: AccessibilityState; accessibilityValue?: AccessibilityValue; disabled?: boolean;
}

export function MessageTicket({ mine, kind, KindIcon, kindEnd, photo, title, titleLines = 3, facts, caption, children, bare, action, titleOpens, foot, onPress, accessibilityLabel, accessibilityHint, accessibilityRole = 'button', accessibilityValue, disabled, testID, style }: {
  mine: boolean;
  /** What this is, in plain words. */
  kind?: string; KindIcon?: LucideIcon; kindEnd?: React.ReactNode;
  /** The picture of the thing itself, already the right component for its kind of media. */
  photo?: React.ReactNode;
  title?: string | null; titleLines?: number;
  facts?: ReadonlyArray<string | null | undefined | false>;
  /** The sender's own words. */
  caption?: string | null;
  children?: React.ReactNode; action?: TicketAction | null;
  /** The title does what the action does. A screen reader hears one button, the action. */
  titleOpens?: boolean;
  /** Under the tear line of a card that is one button as a whole: what pressing it does. */
  foot?: string | null;
  /** Nothing but `children`, edge to edge: for pictures. */
  bare?: boolean;
  /** The body can be pressed too, for a card that always could. */
  onPress?: () => void; accessibilityLabel?: string; accessibilityHint?: string; accessibilityRole?: 'button' | 'link'; accessibilityValue?: AccessibilityValue; disabled?: boolean; testID?: string; style?: StyleProp<ViewStyle>;
}) {
  const p = useTelegraphPalette();
  const width = useSharedCardWidth();
  const ink = ticketInk(p, mine);
  const shown = (facts ?? []).filter((fact): fact is string => typeof fact === 'string' && fact.length > 0);
  const name = title ? <Text style={[s.title, { color: ink.words }]} numberOfLines={titleLines}>{title}</Text> : null;
  const inside = bare ? children : (
    <>
      {photo ? <View style={s.photo}>{photo}</View> : null}
      <View style={[s.body, action || foot ? s.bodyOverTear : null]}>
        {kind ? (
          <View style={s.kindRow}>
            {KindIcon ? <KindIcon size={15} strokeWidth={2.3} color={ink.quiet} /> : null}
            <Text style={[s.kind, { color: ink.quiet }]}>{kind}</Text>
            {kindEnd}
          </View>
        ) : null}
        {title && titleOpens && action ? <Pressable accessible={false} onPress={action.onPress} hitSlop={6}>{name}</Pressable> : name}
        {shown.map((fact, at) => <Text key={`${at}${fact}`} style={[s.fact, { color: ink.quiet }]}>{fact}</Text>)}
        {caption ? <Text style={[s.caption, { color: ink.words }]}>{caption}</Text> : null}
        {children}
      </View>
    </>
  );
  const footer = foot && !action ? (
    <>
      <TicketTear ground={p.surface} line={ink.line} size={18} />
      <View style={s.stub}>
        <Text style={[s.stubText, { color: ink.words }]}>{foot}</Text>
        <ArrowUpRight size={18} strokeWidth={2.4} color={ink.words} />
      </View>
    </>
  ) : null;
  // A card that is one button is read out as its words, unless the caller has better ones.
  const spoken = accessibilityLabel ?? [kind, title].filter(Boolean).join(': ');
  const more = accessibilityValue ?? spokenValue([...shown.map(fact => fact), caption, foot].filter(Boolean).join(', '));
  return (
    <View style={[s.ticket, { width, backgroundColor: ink.ground }, style]} testID={onPress ? undefined : testID}>
      {onPress ? (
        // A card that is one button keeps the retry of a picture that did not load as an action of its own.
        <ImagePressable accessibilityRole={accessibilityRole} accessibilityLabel={spoken} accessibilityHint={accessibilityHint} accessibilityValue={more} disabled={disabled} onPress={onPress} testID={testID}
          style={({ pressed }) => (pressed ? s.pressed : null)}>{inside}{footer}</ImagePressable>
      ) : <>{inside}{footer}</>}
      {action ? <TicketStub mine={mine} action={action} /> : null}
    </View>
  );
}

/** Something said about the shared thing instead of the thing: it is loading, gone, or cannot be checked now. */
export function TicketNote({ mine, text, caption, kind, KindIcon, dashed, testID, children }: {
  mine: boolean; text: string; caption?: string | null; kind?: string; KindIcon?: LucideIcon;
  /** The thing is gone: an outline without a ground, so that it cannot be taken for one that is there. */
  dashed?: boolean; testID?: string; children?: React.ReactNode;
}) {
  const p = useTelegraphPalette();
  const width = useSharedCardWidth();
  const ink = dashed ? { ...ticketInk(p, false), ground: 'transparent' } : ticketInk(p, mine);
  return (
    <View style={[s.ticket, { width, backgroundColor: ink.ground }, dashed ? [s.dashed, { borderColor: p.hairline }] : null]} testID={testID}>
      <View style={s.body}>
        {kind ? (
          <View style={s.kindRow}>
            {KindIcon ? <KindIcon size={15} strokeWidth={2.3} color={ink.quiet} /> : null}
            <Text style={[s.kind, { color: ink.quiet }]}>{kind}</Text>
          </View>
        ) : null}
        {caption ? <Text style={[s.caption, { color: ink.words }]}>{caption}</Text> : null}
        <Text style={[s.fact, { color: ink.quiet }]}>{text}</Text>
      </View>
      {children}
    </View>
  );
}

/** A smaller thing to do with it, beside the one under the tear line. */
export function TicketChip({ mine, label, Icon, onPress, testID, accessibilityLabel }: {
  mine: boolean; label: string; Icon: LucideIcon; onPress: () => void; testID?: string; accessibilityLabel?: string;
}) {
  const ink = useTicketInk(mine);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} testID={testID} onPress={onPress} hitSlop={{ top: 4, bottom: 4 }}
      style={({ pressed }) => [s.chip, { backgroundColor: ink.fill }, pressed && pressedLook]}>
      <Icon size={16} strokeWidth={2.2} color={ink.words} />
      <Text style={[s.chipText, { color: ink.words }]}>{label}</Text>
    </Pressable>
  );
}

/** The row those stand in. */
export const ticketChips = () => s.chips;

/** The tear line and the action under it, for a card that builds its own body. */
export function TicketStub({ mine, action }: { mine: boolean; action: TicketAction }) {
  const p = useTelegraphPalette();
  const ink = ticketInk(p, mine);
  const Icon = action.Icon ?? ArrowUpRight;
  return (
    <>
      <TicketTear ground={p.surface} line={ink.line} size={18} />
      <Pressable accessibilityRole={action.accessibilityRole ?? 'button'} accessibilityLabel={action.accessibilityLabel ?? action.label} accessibilityHint={action.accessibilityHint} accessibilityState={action.accessibilityState} accessibilityValue={action.accessibilityValue}
        disabled={action.disabled} onPress={action.onPress} testID={action.testID}
        style={({ pressed }) => [s.stub, pressed && pressedLook, action.disabled && s.off]}>
        <Text style={[s.stubText, { color: ink.words }]}>{action.label}</Text>
        <Icon size={18} strokeWidth={2.4} color={ink.words} />
      </Pressable>
    </>
  );
}

const s = StyleSheet.create({
  ticket: { maxWidth: '100%', borderRadius: corner.ticket, overflow: 'hidden' },
  pressed: { opacity: 0.82 },
  photo: { width: '100%', height: 148, overflow: 'hidden' },
  body: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 16, gap: 4 },
  bodyOverTear: { paddingBottom: 6 },
  kindRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 2 },
  kind: { ...say.small, fontWeight: '600', flexShrink: 1 },
  title: { ...say.title },
  fact: { ...say.body, fontSize: 14, lineHeight: 19 },
  caption: { ...say.body, marginTop: 4 },
  dashed: { borderWidth: 1.5, borderStyle: 'dashed' },
  chip: { minHeight: 38, borderRadius: 19, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 13, paddingVertical: 8 },
  chipText: { ...say.button, fontSize: 14, lineHeight: 18 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 },
  stub: { minHeight: 46, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingHorizontal: 16, paddingBottom: 6 },
  stubText: { ...say.button, flexShrink: 1 },
  off: { opacity: 0.5 },
});
