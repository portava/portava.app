/**
 * People in a list: a large face, a strong name and at most one round button. Followers, requests, saved, blocked,
 * muted and restricted accounts all stand in these rows, with the shapes for "on the way" and "could not be read".
 */
import React from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { AlertTriangle } from 'lucide-react-native';
import { brand, voice } from '../../theme/brand.ts';
import { webName, webState } from '../../lib/spokenOnWeb.ts';
import { spokenValue } from '../../lib/spokenValue.ts';
import { Avatar } from '../ui/Avatar.tsx';
import { BlockTitle } from '../ui/BlockTitle.tsx';
import { ShimmerBox } from '../ui/ShimmerBox.tsx';
import { TicketShape } from '../ui/Ticket.tsx'; const WEB = Platform.OS === 'web';

export const FACE = 64;

interface PersonRowProps {
  avatarUrl?: string | null;
  /** The words for the initials, where there is no picture. */
  initialsOf: string;
  name: string;
  /** A mark that stands behind the name: official, verified. */
  badge?: React.ReactNode;
  handle?: string | null;
  note?: string | null;
  /** Opens the person. Without it the face and the words are no button. */
  onPress?: () => void;
  /** The spoken name of that press, where it is more than the words in the row. */
  spoken?: string;
  /** Said after `spoken`, which hides the words in the row from a screen reader. By default all of them. */
  spokenFacts?: string | null;
  /** The round button of the row, a sibling of the press above. */
  action?: React.ReactNode;
  /** Two buttons take a line of their own under the name. */
  actionBelow?: boolean;
  face?: number;
  testID?: string;
}

/** One person. */
export function PersonRow({ avatarUrl, initialsOf, name, badge, handle, note, onPress, spoken, spokenFacts, action, actionBelow, face = FACE, testID }: PersonRowProps) {
  const facts = spokenFacts ?? [name !== spoken && name, handle, note].filter(Boolean).join(', ');
  const who = (
    <>
      <Avatar uri={avatarUrl} name={initialsOf} size={face} style={s.face} />
      <View style={s.words}>
        <View style={s.nameLine}>
          <Text style={s.name} numberOfLines={2}>{name}</Text>
          {badge}
        </View>
        {handle ? <Text style={s.quiet} numberOfLines={1}>{handle}</Text> : null}
        {note ? <Text style={s.quiet} numberOfLines={2}>{note}</Text> : null}
      </View>
    </>
  );
  return (
    <View style={[s.row, !!action && s.wraps]} testID={testID}>
      {onPress ? (
        <Pressable style={({ pressed }) => [s.who, pressed && s.pressed]} onPress={onPress} accessibilityRole="button"
          accessibilityLabel={spoken} accessibilityValue={spokenValue(spoken && facts)} {...webName(spoken, facts)}>
          {who}
        </Pressable>
      ) : <View style={s.who} accessible={!action}>{who}</View>}
      {action ? <View style={actionBelow ? s.below : s.beside}>{action}</View> : null}
    </View>
  );
}

type Tone = 'orange' | 'ink' | 'soft';

interface RoundActionProps {
  label: string;
  /** What a screen reader says, where that is more than the word on the button. */
  spoken?: string;
  onPress: () => void;
  tone?: Tone;
  busy?: boolean;
  /** Something else is on its way, so this one waits. */
  disabled?: boolean;
  /** The word while it is under way. By default a spinner takes the place of the label. */
  busyLabel?: string;
  icon?: React.ReactNode;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

/** The round button at the end of a row. In a browser it is not switched off while it is busy, because it would lose the keyboard: it only does nothing. */
export function RoundAction({ label, spoken, onPress, tone = 'soft', busy = false, disabled = false, busyLabel, icon, testID, style }: RoundActionProps) {
  const words = [s.actionWords, tone === 'ink' && s.onInk];
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={spoken ?? label} accessibilityValue={spokenValue(busy && busyLabel)} accessibilityState={{ busy, disabled: busy || disabled }} disabled={(busy && !WEB) || disabled}
      {...webState({ busy })}
      onPress={busy ? undefined : onPress} testID={testID} style={({ pressed }) => [s.action, s[tone], (busy || disabled) && s.waiting, pressed && s.pressed, style]}>
      {busy && !busyLabel ? <ActivityIndicator size="small" color={tone === 'ink' ? brand.paper : brand.ink} /> : <>{icon}<Text style={words}>{busy ? busyLabel : label}</Text></>}
    </Pressable>
  );
}

/** How many there are, in words, over the rows. */
export function PeopleCount({ children }: { children: string }) {
  return <Text style={s.count}>{children}</Text>;
}

/** The rows while they are on their way. */
export function PeopleSkeleton({ rows = 6, action = false, testID, label = 'Loading' }: { rows?: number; action?: boolean; testID?: string; label?: string }) {
  return (
    <View accessible accessibilityLabel={label} style={s.list} testID={testID}>
      {Array.from({ length: rows }, (_, i) => (
        <View key={i} style={s.row}>
          <ShimmerBox width={FACE} height={FACE} borderRadius={FACE / 2} />
          <View style={[s.words, s.barsGap]}>
            <ShimmerBox width={i % 3 === 1 ? '46%' : '68%'} height={17} borderRadius={9} />
            <ShimmerBox width={i % 2 ? '52%' : '38%'} height={12} borderRadius={6} />
          </View>
          {action ? <ShimmerBox width={92} height={44} borderRadius={22} /> : null}
        </View>
      ))}
    </View>
  );
}

/** A list that could not be read, in the words of its page. Never the empty page. */
export function PeopleError({ title, again, onRetry, testID }: { title: string; /** The spoken name of the button. */ again: string; onRetry: () => void; testID?: string }) {
  return (
    <View style={s.error} testID={testID}>
      <View style={s.mark}>
        <View style={StyleSheet.absoluteFill}><TicketShape width={78} height={56} fill={brand.ink} tilted /></View>
        <View><AlertTriangle size={28} color={brand.accent} strokeWidth={2.1} /></View>
      </View>
      <BlockTitle>{title}</BlockTitle>
      <RoundAction tone="ink" label="Try again" spoken={again} onPress={onRetry} style={s.again} />
    </View>
  );
}

/** The frame of a list of people: the edges of the page, and room to scroll out from under the bar. */
export const peopleList = StyleSheet.create({
  /** The page around header and list: in a wide window a column, so that no button is as long as the window. */
  page: { flex: 1, width: '100%', maxWidth: 720, alignSelf: 'center', backgroundColor: brand.paper },
  content: { paddingHorizontal: 20, paddingTop: 4, paddingBottom: 24 },
  /** Around an empty page or a failure, which stand in the middle of the room that is left. */
  middle: { flex: 1, justifyContent: 'center', paddingBottom: 48 },
});

const s = StyleSheet.create({
  list: { paddingHorizontal: 20, paddingTop: 14 },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 88, paddingVertical: 12, columnGap: 14, rowGap: 12 },
  // With large letters the button goes under the name instead of squeezing it.
  wraps: { flexWrap: 'wrap' },
  who: { flexGrow: 1, flexShrink: 1, flexBasis: 176, minHeight: FACE, flexDirection: 'row', alignItems: 'center', gap: 14 },
  face: { flexShrink: 0, backgroundColor: brand.tint },
  words: { flex: 1, minWidth: 0, gap: 1 },
  barsGap: { gap: 9 },
  nameLine: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  name: { ...voice.card, fontSize: 19, lineHeight: 23, color: brand.ink, flexShrink: 1 },
  quiet: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },
  // Also when it has gone to a line of its own, it stays in the column of the other buttons.
  beside: { flexShrink: 0, marginLeft: 'auto' },
  below: { flexBasis: '100%', flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingLeft: FACE + 14 },
  action: { minHeight: 46, minWidth: 46, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, borderRadius: 23, paddingHorizontal: 19, paddingVertical: 10 },
  orange: { backgroundColor: brand.orange },
  ink: { backgroundColor: brand.ink },
  soft: { backgroundColor: brand.soft },
  waiting: { opacity: 0.55 },
  actionWords: { ...voice.button, fontSize: 15, color: brand.ink },
  onInk: { color: brand.paper },
  count: { fontSize: 17, lineHeight: 23, letterSpacing: -0.3, color: brand.secondary, paddingTop: 2, paddingBottom: 6 },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  error: { width: '100%', maxWidth: 480, alignSelf: 'center', alignItems: 'flex-start', paddingHorizontal: 24, paddingVertical: 36, gap: 10 },
  mark: { width: 78, height: 56, alignItems: 'center', justifyContent: 'center', marginBottom: 16 },
  again: { marginTop: 14, minHeight: 54, borderRadius: 27, paddingHorizontal: 28 },
});
