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
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { ChevronDown, ChevronUp, DoorOpen } from 'lucide-react-native'; import { HelpCircle } from '../icons/directional.tsx';
import { color, space, radius, type as t } from '../../theme/tokens.ts';
import { fmtClock, fmtDur } from './layoverFormat.ts';
import { summarizeAirportIntelligence } from './layoverReturnFacts.ts';
import { describeReasonCodes, type LayoverReasonTone } from '../../lib/layoverReasonCodes.ts'; import { describeVerdict, type VerdictTone } from './layoverVerdictFacts.ts';
import type {
  LeaveAdvice,
  LayoverWindow,
  PublicAirport,
  LayoverAirportIntelligence,
} from '../../services/layover.ts'; import { tr } from '../../i18n/index.ts';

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
  airportIntelligence?: LayoverAirportIntelligence | null;
}

// The LABEL and the TONE of a verdict come from `layoverVerdictFacts.ts` — the
// one table this card and the constraints card mounted beneath it both read,
// so the two cannot say different things about the same verdict (they did: an
// amber "entry unconfirmed" here over a green "You can go out" there). Only
// the colours live in this file. A verdict this build has never been taught
// is drawn cautionary by `describeVerdict`, never green.
const VERDICT_TONE: Record<VerdictTone, { bg: string; fg: string }> = {
  affirm:  { bg: 'rgba(46,125,91,0.12)',  fg: color.success },
  caution: { bg: 'rgba(200,133,26,0.14)', fg: color.warn }, // an unknown or a squeeze, not a no — the reason beneath says which
  refuse:  { bg: 'rgba(255,77,46,0.12)',  fg: color.signalDim }, staying: { bg: 'rgba(10,61,74,0.10)', fg: color.deep },
};

/**
 * Colour per Appendix A tone. NOT a ranking and never used to reorder: two
 * codes with the same tone still render in the order the server sent them.
 */
const REASON_TONE_FG: Record<LayoverReasonTone, string> = {
  blocking:    color.signalDim,
  caution:     color.warn,
  unknown:     color.mute,
  opportunity: color.success,
};

const PROVENANCE_FG: Record<string, string> = {
  generic: color.warn,
  partial: color.warn,
  curated: color.success,
  live:    color.success,
};

export function CanILeaveCard({ advice, window: win, airport, airportIntelligence }: Props) {
  const [expanded, setExpanded] = useState(false);
  const verdict = describeVerdict(advice.verdict); const v = { label: verdict.label, ...VERDICT_TONE[verdict.tone] };
  const provenance = summarizeAirportIntelligence(airportIntelligence, airport.iataCode);
  // The server's list, de-duplicated and kept in its order. An unrecognised
  // code survives as itself — see `lib/layoverReasonCodes.ts`.
  const reasonCodes = describeReasonCodes(advice.reasonCodes);

  return (
    <View style={styles.card}>
      <View style={styles.headRow}>
        <DoorOpen size={18} color={color.ink} />
        <Text style={styles.heading}>{tr('layover.canILeaveAirport')}</Text>
      </View>

      <View style={[styles.verdictPill, { backgroundColor: v.bg }]} testID={`layover-verdict-${verdict.tone}`}>
        <Text style={[styles.verdictText, { color: v.fg }]}>{v.label}</Text>
      </View>

      {advice.reasons.map((r) => (
        <Text key={r} style={styles.reason}>·  {r}</Text>
      ))}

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
          <Text style={styles.reasonCodesTitle}>{tr('layover.whyThisAnswer')}</Text>
          {reasonCodes.map((rc) => (
            <View
              key={rc.code}
              style={styles.reasonCodeRow}
              testID={`layover-reason-code-${rc.code}`}
            >
              <Text style={[styles.reasonCodeTitle, { color: REASON_TONE_FG[rc.tone] }]}>
                {rc.title}
              </Text>
              {/* `null` for a code this build has never been taught — the token
                  above is then the whole of what is shown, which is the only
                  honest rendering of a sentence nobody wrote. */}
              {rc.detail ? <Text style={styles.reasonCodeDetail}>{rc.detail}</Text> : null}
            </View>
          ))}
        </View>
      )}

      {/*
        §7.2 — "a conflict is not silently rendered as a normal itinerary".
        There is no window at all: the required buffer leaves nothing between
        landing and heading back. `usableMinutes: 0` said that; it did not say
        BY HOW MUCH, and the number the traveller is short by is the one fact
        that tells them whether a later flight would fix it. Rendered only when
        the server states it, never derived here.
      */}
      {typeof win.shortfallMinutes === 'number' && win.shortfallMinutes > 0 && (
        <Text style={styles.shortfall} testID="layover-window-shortfall">
          {tr('layover.thisLayoverAboutTooShortLeaveReturn', { dur: fmtDur(win.shortfallMinutes) })
}
        </Text>
      )}

      {/* Numbers */}
      <View style={styles.numbersRow}>
        <View style={styles.numBox}>
          <Text style={styles.numValue} numberOfLines={1} adjustsFontSizeToFit>{fmtDur(win.usableMinutes)}</Text>
          <Text style={styles.numLabel}>{tr('layover.usableOutAirport')}</Text>
        </View>
        <View style={styles.numBox}>
          <Text style={styles.numValue} numberOfLines={1} adjustsFontSizeToFit>{fmtClock(win.earliestOutTime, airport.timezone)}</Text>
          <Text style={styles.numLabel}>{tr('layover.earliestYoureOutDoor')}</Text>
        </View>
        <View style={styles.numBox}>
          <Text style={[styles.numValue, { color: color.signalDim }]} numberOfLines={1} adjustsFontSizeToFit>{fmtClock(win.hardReturnTime, airport.timezone)}</Text>
          <Text style={styles.numLabel}>{tr('layover.hardReturnDeadline')}</Text>
        </View>
      </View>

      {/* Breakdown accordion */}
      <Pressable style={styles.expandRow} onPress={() => setExpanded((e) => !e)}>
        <Text style={styles.expandText}>{tr('layover.howWeGotTheseNumbers')}</Text>
        {expanded ? <ChevronUp size={15} color={color.mute} /> : <ChevronDown size={15} color={color.mute} />}
      </Pressable>
      {expanded && (
        <View style={styles.breakdown}>
          {[
            [tr('layover.totalLayover'), fmtDur(win.totalMinutes)],
            [tr('layover.gettingOutDeplaneExit'), fmtDur(win.exitDelayMin)],
            [tr('layover.securityBoardingBuffer'), fmtDur(win.breakdown.totalBuffer)],
            win.breakdown.immigrationExtra > 0 ? [tr('layover.ofWhichImmigration'), fmtDur(win.breakdown.immigrationExtra)] : null,
            win.breakdown.timeOfDayExtra > 0 ? [tr('layover.lateNightExtra'), fmtDur(win.breakdown.timeOfDayExtra)] : null,
            [tr('layover.leftForTheCity'), fmtDur(win.usableMinutes)],
          ].filter((x): x is [string, string] => x !== null).map(([k, val]) => (
            <View key={k} style={styles.bkRow}>
              <Text style={styles.bkKey}>{k}</Text>
              <Text style={styles.bkVal}>{val}</Text>
            </View>
          ))}
        </View>
      )}

      {/* Unknowns — always visible, never buried */}
      <View style={styles.unknownBox}>
        <View style={styles.unknownHead}>
          <HelpCircle size={14} color={color.warn} />
          <Text style={styles.unknownTitle}>{tr('layover.whatWeCantKnow')}</Text>
        </View>
        {advice.unknowns.map((u) => (
          <Text key={u} style={styles.unknownText}>— {u}</Text>
        ))}

        {/* Where these minutes came from — §2.1 "degrade visibly" (L9, L250). */}
        {provenance && (
          <View style={styles.provenanceBox} testID="layover-airport-intelligence">
            <Text
              style={[styles.provenanceTitle, { color: PROVENANCE_FG[provenance.tone] ?? color.warn }]}
              testID={`layover-airport-intelligence-${provenance.tone}`}
            >
              {provenance.title}
            </Text>
            <Text style={styles.unknownText}>{provenance.detail}</Text>
            <Text style={styles.unknownText}>{provenance.liveLine}</Text>
          </View>
        )}
      </View>

      <Text style={styles.disclaimer}>{advice.disclaimer}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card:       { backgroundColor: color.paperRaised, borderRadius: radius.lg, borderWidth: 1, borderColor: color.haze, padding: space.lg, gap: space.sm },
  headRow:    { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  heading:    { ...t.heading, color: color.ink, flexShrink: 1 },
  verdictPill:{ alignSelf: 'flex-start', borderRadius: 999, paddingHorizontal: space.md, paddingVertical: 6 },
  verdictText:{ ...t.bodyStrong },
  reason:     { ...t.small, color: color.mute },
  reasonCodes:     { backgroundColor: color.paper, borderRadius: radius.md, padding: space.md, gap: space.xs, marginTop: space.xs },
  reasonCodesTitle:{ ...t.stamp, color: color.faint, textTransform: 'uppercase' },
  reasonCodeRow:   { gap: 2 },
  reasonCodeTitle: { ...t.small, fontWeight: '700' },
  reasonCodeDetail:{ ...t.small, color: color.mute },
  shortfall:  { ...t.small, color: color.signalDim, fontWeight: '600' },

  numbersRow: { flexDirection: 'row', gap: space.sm, marginTop: space.sm },
  numBox:     { flex: 1, backgroundColor: color.paper, borderRadius: radius.md, paddingVertical: space.md, paddingHorizontal: space.sm, alignItems: 'center', gap: 4 },
  numValue:   { ...t.heading, color: color.ink, fontVariant: ['tabular-nums'], textAlign: 'center' },
  numLabel:   { ...t.stamp, color: color.faint, textAlign: 'center' },

  expandRow:  { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: space.xs },
  expandText: { ...t.small, color: color.mute, fontWeight: '600', flexShrink: 1 },
  breakdown:  { backgroundColor: color.paper, borderRadius: radius.md, padding: space.md, gap: 6 },
  bkRow:      { flexDirection: 'row', justifyContent: 'space-between', gap: space.md },
  bkKey:      { ...t.small, color: color.mute, flexShrink: 1 },
  bkVal:      { ...t.small, color: color.ink, fontWeight: '600', fontVariant: ['tabular-nums'] },

  unknownBox: { backgroundColor: 'rgba(200,133,26,0.08)', borderRadius: radius.md, padding: space.md, gap: 4, marginTop: space.xs },
  unknownHead:{ flexDirection: 'row', alignItems: 'center', gap: 6 },
  unknownTitle:{ ...t.bodyStrong, color: color.warn, flexShrink: 1 },
  unknownText:{ ...t.small, color: color.mute },
  provenanceBox:{ borderTopWidth: 1, borderTopColor: 'rgba(200,133,26,0.25)', marginTop: space.xs, paddingTop: space.xs, gap: 2 },
  provenanceTitle:{ ...t.bodyStrong },

  disclaimer: { ...t.small, color: color.faint, fontStyle: 'italic' },
});
