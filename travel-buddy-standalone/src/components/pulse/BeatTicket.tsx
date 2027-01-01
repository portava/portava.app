import React, { useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Line, Path } from 'react-native-svg';
import { router } from 'expo-router';
import { ArrowUpRight } from 'lucide-react-native';
import type { SharedValue } from 'react-native-reanimated';
import { brand, corner, displayText, displayWidth, voice } from '../../theme/brand.ts';
import { dot } from '../../theme/tokens.ts';
import { eventHref } from '../../lib/feedAttribution.ts';
import { isLivePulseSession, livePulseViewKey } from '../../services/pendingVisibleEvidence.ts';
import type { CityEvent } from '../../types/models.ts';
import type { LivePulseItem } from '../../services/livePulse.ts';
import { VisibleRecommendation } from '../discovery/VisibleRecommendation.tsx';
import { useLivePulseActions } from '../LivePulseCard.tsx';
import { phaseOf, wordsFor, type Activity } from './cityBeat.ts';
import { Breathing } from './BeatLine.tsx';
import { useServeOnce, useVisibleEventOnce } from './serveOnce.tsx';
import { TICKET } from './useBeatMotion.ts';

interface Paper { ground: string; words: string; quiet: string; tear: string; edge?: string }
/** One paper for each of the three, so that the state is seen before a word is read. */
const PAPERS: Record<'running' | 'soon' | 'later', Paper> = {
  running: { ground: brand.paper, words: brand.ink, quiet: '#5D5D64', tear: '#A9A9B1' },
  /** It does not wait. Ink on orange throughout: nothing lighter is readable on it. */
  soon: { ground: brand.orange, words: brand.ink, quiet: brand.ink, tear: '#7E2414' },
  later: { ground: brand.dark, words: brand.paper, quiet: brand.onInk, tear: '#5A5A62', edge: '#46464D' },
};

export interface BeatTicketProps {
  activity: Activity;
  now: number;
  time: SharedValue<number>;
  still: boolean;
  /** The serve of the Live Pulse answer, and that of the city's list. */
  liveSession?: string | null;
  citySession?: string | null;
  onActionDone?: () => void;
  /** False right after the rail was dragged: that was no tap. */
  isTap?: () => boolean;
  /** The keyboard comes to it, and leaves it. */
  onFocus?: () => void;
  onBlur?: () => void;
  /** The mouse does. */
  onRest?: (rests: boolean) => void;
}

/**
 * An activity on the moving rail. It stands for exactly one card, the one of Live Pulse or the one of the city's list:
 * a tap does what the main button of that card does, and it is reported as that card.
 */
export function BeatTicket(props: BeatTicketProps) {
  return props.activity.live
    ? <LiveTicket {...props} item={props.activity.live} />
    : <CityTicket {...props} event={props.activity.event!} />;
}

function LiveTicket({ item, ...props }: BeatTicketProps & { item: LivePulseItem }) {
  const { liveSession: session = null, activity } = props, token = item.recommendationId;
  const { onPrimary, primaryLoading } = useLivePulseActions({ item, sessionId: session, onActionDone: props.onActionDone });
  const once = useServeOnce(token && isLivePulseSession(session) ? livePulseViewKey(item.item_id, token, session) : null);
  const face = (
    <Face {...props} onPress={item.primary_action ? onPrimary : undefined} busy={primaryLoading}
      action={item.primary_action?.label ?? (activity.full ? 'Full' : null)} />
  );
  if (!token) return face;
  return (
    <VisibleRecommendation surface="live_pulse" item={item.item_id} token={once.taken ? undefined : token} session={session} onConfirmed={once.noted} style={s.fill}>
      {face}
    </VisibleRecommendation>
  );
}

function CityTicket({ event, ...props }: BeatTicketProps & { event: CityEvent }) {
  'use no memo'; const visibleRef = useVisibleEventOnce(event.id, event.evidenceResponse);
  return (
    <View ref={visibleRef} collapsable={false} style={s.fill}>
      <Face {...props} action={props.activity.full ? 'Full' : 'View event'}
        onPress={() => router.push(eventHref(event.id, props.citySession, event.evidenceResponse) as any)} />
    </View>
  );
}

interface FaceProps extends BeatTicketProps { action: string | null; onPress?: () => void; busy?: boolean }

function Face({ activity, now, time, still, action, onPress, busy = false, isTap, onFocus, onBlur, onRest }: FaceProps) {
  const phase = phaseOf(activity, now), paper = PAPERS[phase === 'gone' ? 'running' : phase];
  const { state, big, note, progress } = wordsFor(activity, now);
  const tag = activity.mine === 'host' ? 'You host' : activity.mine ? 'You are going' : activity.fits ? 'Fits your time' : null;
  const quiet = [note, activity.place].filter(Boolean).join(' · ');
  const going = activity.going ? `${activity.going} going` : null;
  // "1 h 35 min left" is twice as long as "In 5 min". Each is as large as the ticket is wide.
  const size = Math.min(36, Math.floor((TICKET - 36) / displayWidth(big)));
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[activity.title, state, big, quiet, tag, going, action].filter(Boolean).join(', ')}
      accessibilityState={{ busy, disabled: !onPress }}
      disabled={!onPress}
      onPress={() => { if (isTap?.() ?? true) onPress?.(); }}
      onHoverIn={() => onRest?.(true)} onHoverOut={() => onRest?.(false)}
      onFocus={event => {
        // A click focuses as well. Only somebody who moves along with the keyboard needs the ticket to wait for them.
        const at = event?.target as unknown as { matches?: (what: string) => boolean } | undefined;
        if (Platform.OS === 'web' && at?.matches?.(':focus-visible')) onFocus?.();
      }}
      onBlur={() => onBlur?.()}
      style={({ pressed }) => [s.ticket, pressed && s.pressed]}
    >
      <Cut paper={paper} style={StyleSheet.absoluteFill} />
      <View style={s.body}>
        <View style={s.top}>
          {phase === 'running' && <View style={s.dot}><View style={s.middle}><Breathing time={time} still={still} size={26} color={brand.orange} /></View></View>}
          <Text style={[s.state, { color: paper.words }]}>{state}</Text>
          {tag ? <Text style={[s.tag, { color: paper.words, borderColor: paper.tear }]} numberOfLines={1}>{tag}</Text> : null}
        </View>
        <Text style={[displayText(size), s.big, { color: paper.words }]} maxFontSizeMultiplier={1.3}>{big}</Text>
        {progress !== null && (
          <View style={s.way}><View style={[s.gone, { width: `${Math.max(3, Math.round(progress * 100))}%` }]} /></View>
        )}
        <Text style={[s.title, { color: paper.words }]} numberOfLines={2}>{activity.title}</Text>
        {quiet ? <Text style={[s.quiet, { color: paper.quiet }]} numberOfLines={2}>{quiet}</Text> : null}
      </View>
      <View style={s.stub}>
        <Text style={[s.going, { color: paper.quiet }]} numberOfLines={1}>{going}</Text>
        {busy ? <ActivityIndicator size="small" color={paper.words} /> : action ? (
          <>
            <Text style={[s.action, { color: paper.words }]} numberOfLines={1}>{action}</Text>
            {onPress ? <ArrowUpRight size={19} strokeWidth={2.4} color={paper.words} /> : null}
          </>
        ) : null}
      </View>
    </Pressable>
  );
}

const STUB = 48, BITE = 9;

/** The paper with its bites cut out, so that the photograph shows through them while the ticket drifts over it. */
function Cut({ paper, style }: { paper: Paper; style?: StyleProp<ViewStyle> }) {
  const [{ width: w, height: h }, setSize] = useState({ width: 0, height: 0 });
  const r = corner.ticket, y = h - STUB;
  return (
    <View style={style} pointerEvents="none" aria-hidden onLayout={({ nativeEvent: { layout } }) => setSize(was => (
      was.width === layout.width && was.height === layout.height ? was : { width: layout.width, height: layout.height }))}>
      {w > 0 && h > STUB + r ? (
        <Svg width={w} height={h}>
          <Path fill={paper.ground} stroke={paper.edge} strokeWidth={paper.edge ? 1 : 0}
            d={`M${r} .5H${w - r}A${r} ${r} 0 0 1 ${w - 0.5} ${r}V${y - BITE}A${BITE} ${BITE} 0 0 0 ${w - 0.5} ${y + BITE}V${h - r}A${r} ${r} 0 0 1 ${w - r} ${h - 0.5}` +
              `H${r}A${r} ${r} 0 0 1 .5 ${h - r}V${y + BITE}A${BITE} ${BITE} 0 0 0 .5 ${y - BITE}V${r}A${r} ${r} 0 0 1 ${r} .5Z`} />
          <Line x1={18} y1={y} x2={w - 16} y2={y} stroke={paper.tear} strokeWidth={2} strokeDasharray="1 7" strokeLinecap="round" />
        </Svg>
      ) : <View style={[StyleSheet.absoluteFill, { borderRadius: r, backgroundColor: paper.ground }]} />}
    </View>
  );
}

const s = StyleSheet.create({
  fill: { flexGrow: 1 },
  ticket: { flexGrow: 1, width: TICKET },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.92 },
  body: { flexGrow: 1, paddingHorizontal: 18, paddingTop: 14, paddingBottom: 12 },
  top: { minHeight: 24, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 7 },
  dot: { marginRight: 2, width: dot.s10, height: dot.s10, borderRadius: dot.s10 / 2, backgroundColor: brand.orange },
  middle: { position: 'absolute', left: dot.s10 / 2, top: dot.s10 / 2, width: 0, height: 0 },
  state: { fontSize: 14, lineHeight: 19, fontWeight: '700', letterSpacing: -0.25, flexGrow: 1, flexShrink: 1 },
  tag: { ...voice.print, borderWidth: 1, borderRadius: 11, overflow: 'hidden', paddingHorizontal: 8, paddingVertical: 2, flexShrink: 0 },
  big: { marginTop: 1, fontVariant: ['tabular-nums'] },
  way: { height: 6, borderRadius: 3, marginTop: 7, marginBottom: 2, backgroundColor: '#E3E3E8', overflow: 'hidden' },
  gone: { height: 6, borderRadius: 3, backgroundColor: brand.orange },
  title: { fontSize: 17, lineHeight: 21, fontWeight: '700', letterSpacing: -0.4, marginTop: 7 },
  quiet: { fontSize: 14, lineHeight: 19, fontWeight: '500', letterSpacing: -0.2, marginTop: 3 },
  stub: { height: STUB, flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: 18, paddingRight: 14 },
  going: { fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.2, fontVariant: ['tabular-nums'], flexGrow: 1, flexShrink: 1 },
  action: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.3 },
});
