/**
 * CanILeaveCard — "Can I leave the airport?" verdict with the honest
 * breakdown: reasons, hard numbers, what we can't know (visas!), where the
 * numbers came from, and the guidance disclaimer.
 *
 * §2.1 "missing live intelligence degrades VISIBLY" and §22 "do not imply
 * equivalent intelligence globally" — census L9 and L250 — are why the
 * provenance strip below is INSIDE the always-visible unknowns box rather than
 * behind the "How we got these numbers" accordion. Both rows say the same
 * thing: a traveller at an airport nobody has ever curated read the same
 * numbers, presented identically, as one at a curated airport. A disclosure a
 * reader has to open is a disclosure most readers never see.
 */
import React, { useState } from 'react';
import { View, Text, StyleSheet, Pressable, useWindowDimensions } from 'react-native';
import { Check, ChevronDown, ChevronUp, Clock, HelpCircle, Plane, TriangleAlert, X, type LucideIcon } from 'lucide-react-native';
import { brand, corner, displayText } from '../../theme/brand.ts'; import { webState } from '../../lib/spokenOnWeb.ts';
import { avatar, color } from '../../theme/tokens.ts';
import { figureSize, Said } from '../../features/trips/layover/layoverLook.tsx';
import { COLUMN, GUTTER, lay, press, WARN } from './layoverKit.tsx';
import { fmtClock, fmtDur, inSentences } from './layoverFormat.ts'; import { dayAhead } from './layoverNewFlight.ts';
import { leaveClosedWords, summarizeAirportIntelligence, type leaveQuestion } from './layoverReturnFacts.ts';
import { describeReasonCodes, type LayoverReasonTone } from '../../lib/layoverReasonCodes.ts'; import { describeVerdict, type VerdictTone } from './layoverVerdictFacts.ts';
import type {
  LeaveAdvice,
  LayoverWindow,
  PublicAirport,
  LayoverAirportIntelligence,
} from '../../services/layover.ts';

interface Props {
  advice: LeaveAdvice;
  window: LayoverWindow;
  airport: PublicAirport;
  /**
   * OPTIONAL, and deliberately so: a caller that has not been given the
   * server's disclosure renders no provenance rather than a guessed one. The
   * one thing this card must never do is invent a maturity from
   * `airport.verified`, which is the field that conflated all three rungs in
   * the first place.
   */
  airportIntelligence?: LayoverAirportIntelligence | null; /** Where the traveller is, once leaving is no question any more (`leaveQuestion`). The answer is then folded and said to be the clock's alone. */ closed?: Exclude<ReturnType<typeof leaveQuestion>, 'open'> | null; /** The clock of the page, so that "tomorrow" ends when tomorrow begins. */ nowMs?: number;
}

// The LABEL and the TONE of a verdict come from `layoverVerdictFacts.ts` — the
// one table this card and the constraints card mounted beneath it both read,
// so the two cannot say different things about the same verdict (they did: an
// amber "entry unconfirmed" here over a green "You can go out" there). Only
// the colours live in this file. A verdict this build has never been taught
// is drawn cautionary by `describeVerdict`, never green.
//
// The answer stands on ink. A refusal takes the whole orange band, an unknown or a squeeze an orange mark, and only a
// plain yes the green one.
const VERDICT_TONE: Record<VerdictTone, { words: string; mark: string; sign: string; icon: LucideIcon }> = {
  affirm:  { words: brand.paper, mark: color.success, sign: brand.paper, icon: Check },
  caution: { words: brand.paper, mark: brand.orange, sign: brand.ink, icon: TriangleAlert }, // an unknown or a squeeze, not a no: the reason beneath says which
  refuse:  { words: brand.ink, mark: brand.ink, sign: brand.paper, icon: X },
  staying: { words: brand.paper, mark: brand.paper, sign: brand.ink, icon: Plane },
};

/**
 * Colour per Appendix A tone. NOT a ranking and never used to reorder: two
 * codes with the same tone still render in the order the server sent them.
 */
const REASON_TONE_FG: Record<LayoverReasonTone, string> = {
  blocking:    WARN,
  caution:     WARN,
  unknown:     brand.ink,
  opportunity: color.success,
};

const PROVENANCE_FG: Record<string, string> = {
  generic: WARN,
  partial: WARN,
  curated: color.success,
  live:    color.success,
};

export function CanILeaveCard({ advice, window: win, airport, airportIntelligence, closed = null, nowMs }: Props) {
  'use no memo'; const [expanded, setExpanded] = useState(false), [shown, setShown] = useState(false);
  const { width, fontScale } = useWindowDimensions();
  const verdict = describeVerdict(advice.verdict); const v = closed ? CLOCK_ONLY : VERDICT_TONE[verdict.tone], Mark = v.icon;
  const provenance = summarizeAirportIntelligence(airportIntelligence, airport.iataCode);
  // The server's list, de-duplicated and kept in its order. An unrecognised
  // code survives as itself — see `lib/layoverReasonCodes.ts`.
  const reasonCodes = describeReasonCodes(advice.reasonCodes);
  const backDay = dayAhead(win.hardReturnTime, airport.timezone, nowMs ?? Date.now()), numbers: [string, string][] = [
    [fmtDur(win.usableMinutes), 'outside,\nby the clock'],
    [fmtClock(win.earliestOutTime, airport.timezone), "earliest you're\nout the door"],
    [fmtClock(win.hardReturnTime, airport.timezone), `the latest\nto be back${backDay ? `,\n${backDay}` : ''}`],
  ];
  // Three beside each other while every number can be read at that size, and below each other otherwise.
  const share = (Math.min(width, COLUMN) - 2 * GUTTER - 2 * 24) / 3, size = Math.min(...numbers.map(([value]) => figureSize(value, share, fontScale, 30)));
  const stacked = size < 20;

  return (
    <View>
      <View style={styles.top}>
        <View style={[lay.column, styles.answer]}>
          <Text style={styles.question}>Can I leave the airport?</Text>
          {closed ? <ClockOnly closed={closed} refused={verdict.tone === 'refuse'} shown={shown} onPress={() => setShown((s) => !s)} /> : null}
          {closed && !shown ? null : <><View style={[styles.verdict, !closed && verdict.tone === 'refuse' && styles.refused]} testID={`layover-verdict-${verdict.tone}`}>
            <View style={[styles.mark, { backgroundColor: v.mark }]}><Mark size={26} strokeWidth={3} color={v.sign} /></View>
            <Said words={verdict.label} style={[styles.verdictText, { color: v.words }]} more={null} />
          </View>

          {advice.reasons.map((r) => (
            <Text key={r} style={styles.reason}>{inSentences(r)}</Text>
          ))}

          {/*
            §7.2 — "a conflict is not silently rendered as a normal itinerary".
            There is no window at all: the required buffer leaves nothing between
            landing and heading back. `usableMinutes: 0` said that; it did not say
            BY HOW MUCH, and the number the traveller is short by is the one fact
            that tells them whether a later flight would fix it. Rendered only when
            the server states it, never derived here.
          */}
          {typeof win.shortfallMinutes === 'number' && win.shortfallMinutes > 0 && (
            <View style={[lay.notice, lay.alarm]}>
              <TriangleAlert size={22} strokeWidth={2.4} color={brand.ink} style={lay.noticeIcon} />
              <Text style={lay.noticeText} testID="layover-window-shortfall">
                This layover is about {fmtDur(win.shortfallMinutes)} too short to leave and return.
                You would have to be back before you are out of the terminal.
              </Text>
            </View>
          )}

          {/* Numbers */}
          <View style={stacked ? styles.numbersList : styles.numbersRow}>
            {numbers.map(([value, name], i) => (
              <View key={name} style={stacked ? styles.numLine : styles.numBox}>
                <Text style={[styles.numValue, stacked ? null : displayText(size), i === 2 && styles.numReturn]}>{value}</Text>
                <Text style={[styles.numLabel, stacked && styles.numLabelBeside]}>{stacked ? name.replace('\n', ' ') : name}</Text>
              </View>
            ))}
          </View></>}
        </View>
      </View>

      <View style={[lay.column, styles.below]}>
        {/* Unknowns — always visible, never buried: also while the answer itself is folded, on the way back */}
        <View style={lay.tint}>
          <View style={lay.head}>
            <HelpCircle size={26} strokeWidth={2.2} color={brand.ink} />
            <Text style={lay.title}>What we can't know</Text>
          </View>
          {advice.unknowns.map((u) => (
            <Text key={u} style={lay.body}>{inSentences(u)}</Text>
          ))}

          {/* Where these minutes came from — §2.1 "degrade visibly" (L9, L250). */}
          {provenance && (
            <View style={lay.inset} testID="layover-airport-intelligence">
              <Text
                style={[lay.lead, { color: PROVENANCE_FG[provenance.tone] ?? WARN }]}
                testID={`layover-airport-intelligence-${provenance.tone}`}
              >
                {provenance.title}
              </Text>
              <Text style={lay.quiet}>{provenance.detail}</Text>
              <Text style={lay.quiet}>{provenance.liveLine}</Text>
            </View>
          )}
        </View>

        {closed && !shown ? <Text style={lay.quiet}>{advice.disclaimer}</Text> : <View style={lay.panel}>
          {/*
            Appendix A (census L278–L292) — THE MACHINE-READABLE HALF, RENDERED.

            `advice.reasonCodes` has been on every `/overview` and `/safety`
            response since the server declared `LAYOVER_REASON_CODES`, and this card
            drew only `advice.reasons` — the prose. The two are not the same
            disclosure: the codes are what the engine commits to, and two of the
            four a live session actually carries (`AIRPORT_MATURITY_LIMITED`,
            `RETURN_THRESHOLD_REACHED`) have no sentence in `reasons` at all.

            Rendered in THE SERVER'S ORDER, with the server's own tokens as testIDs
            so a surface test names the code rather than a paraphrase. The block is
            absent entirely when the list is empty: an empty heading reads as a
            disclosure that failed to load.
          */}
          {reasonCodes.length > 0 && (
            <View style={styles.reasonCodes} testID="layover-reason-codes">
              <Text style={lay.title}>Why this answer</Text>
              {reasonCodes.map((rc) => (
                <View
                  key={rc.code}
                  testID={`layover-reason-code-${rc.code}`}
                >
                  <Text style={[lay.lead, { color: REASON_TONE_FG[rc.tone] }]}>
                    {rc.title}
                  </Text>
                  {/* `null` for a code this build has never been taught — the token
                      above is then the whole of what is shown, which is the only
                      honest rendering of a sentence nobody wrote. */}
                  {rc.detail ? <Text style={lay.quiet}>{rc.detail}</Text> : null}
                </View>
              ))}
            </View>
          )}

          {/* Breakdown accordion */}
          <Pressable accessibilityRole="button" accessibilityState={{ expanded }} {...webState({ expanded })} style={press(lay.second, styles.expandRow)} onPress={() => setExpanded((e) => !e)}>
            <Text style={[lay.secondText, styles.expandText]}>How we got these numbers</Text>
            {expanded ? <ChevronUp size={22} strokeWidth={2.3} color={brand.ink} /> : <ChevronDown size={22} strokeWidth={2.3} color={brand.ink} />}
          </Pressable>
          {expanded && (
            <View style={styles.breakdown}>
              {[
                ['Total layover', fmtDur(win.totalMinutes)],
                ['Getting out (deplane, exit)', fmtDur(win.exitDelayMin)],
                ['Kept for security and boarding', fmtDur(win.breakdown.totalBuffer)],
                win.breakdown.immigrationExtra > 0 ? ['of which immigration', fmtDur(win.breakdown.immigrationExtra)] : null,
                win.breakdown.timeOfDayExtra > 0 ? ['extra late at night', fmtDur(win.breakdown.timeOfDayExtra)] : null,
                ['Left for the city', fmtDur(win.usableMinutes)],
              ].filter((x): x is [string, string] => x !== null).map(([k, val]) => (
                <View key={k} style={styles.bkRow}>
                  <Text style={[lay.quiet, styles.bkKey]}>{k}</Text>
                  <Text style={styles.bkVal}>{val}</Text>
                </View>
              ))}
            </View>
          )}
          <Text style={lay.quiet}>{advice.disclaimer}</Text>
        </View>}
      </View>
    </View>
  );
}

/** The answer for somebody who does not ask any more: no tick, no alarm, a clock. */
const CLOCK_ONLY = { words: brand.paper, mark: brand.inkLine, sign: brand.paper, icon: Clock } as const;

/** In place of the answer: why it is none, and the button that shows what the clock says all the same. */
function ClockOnly({ closed, refused, shown, onPress }: { closed: NonNullable<Props['closed']>; refused: boolean; shown: boolean; onPress: () => void }) {
  return (
    <>
      <Text style={styles.reason} testID="layover-verdict-closed">{leaveClosedWords(closed, refused)}</Text>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: shown }} {...webState({ expanded: shown })} style={press(lay.second, styles.clockOnly)} onPress={onPress} testID="layover-verdict-clock-only">
        <Text style={[lay.secondText, styles.expandText, styles.clockOnlyText]}>What the clock alone says</Text>
        {shown ? <ChevronUp size={22} strokeWidth={2.3} color={brand.paper} /> : <ChevronDown size={22} strokeWidth={2.3} color={brand.paper} />}
      </Pressable>
    </>
  );
}

const styles = StyleSheet.create({
  // On the same ink as the clock above it, and the end of that block.
  top:        { backgroundColor: brand.ink, borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8 },
  answer:     { paddingHorizontal: GUTTER, paddingBottom: 30, gap: 14 },
  question:   { fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.onInk },
  verdict:    { flexDirection: 'row', alignItems: 'flex-start', gap: 14, paddingVertical: 4 },
  refused:    { backgroundColor: brand.orange, borderRadius: corner.card, paddingHorizontal: 18, paddingVertical: 16 },
  mark:       { width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, alignItems: 'center', justifyContent: 'center' },
  verdictText:{ ...displayText(32), lineHeight: 35, flex: 1, paddingTop: 6 },
  reason:     { fontSize: 17, lineHeight: 24, letterSpacing: -0.25, color: brand.paper },

  numbersRow: { flexDirection: 'row', gap: 24, marginTop: 10 },
  numBox:     { flex: 1, gap: 5 },
  numbersList:{ gap: 12, marginTop: 6 },
  numLine:    { flexDirection: 'row-reverse', alignItems: 'baseline', justifyContent: 'space-between', gap: 14 },
  numValue:   { ...displayText(28), color: brand.paper, fontVariant: ['tabular-nums'] },
  numReturn:  { color: brand.accent },
  numLabel:   { fontSize: 14, lineHeight: 18, fontWeight: '600', letterSpacing: -0.15, color: brand.onInk },
  numLabelBeside: { flex: 1, fontSize: 16, lineHeight: 21 },

  below:      { paddingHorizontal: GUTTER, paddingTop: 20, gap: 12 },
  reasonCodes:{ gap: 14, paddingBottom: 6 },
  expandRow:  { justifyContent: 'space-between' },
  expandText: { flex: 1, textAlign: 'left' }, clockOnly: { backgroundColor: brand.inkLine, justifyContent: 'space-between' }, clockOnlyText: { color: brand.paper },
  breakdown:  { gap: 8, paddingVertical: 4 },
  bkRow:      { flexDirection: 'row', justifyContent: 'space-between', gap: 14 },
  bkKey:      { flex: 1 },
  bkVal:      { fontSize: 16, lineHeight: 21, color: brand.ink, fontWeight: '800', letterSpacing: -0.3, fontVariant: ['tabular-nums'] },
});
