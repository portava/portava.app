/**
 * TripFeasibilityCard — §7 on screen.
 *
 * WHY THE VERDICTS ARE NOT STYLED SYMMETRICALLY
 * =============================================
 * Only one of the three verdicts is a proof. INFEASIBLE is derived from a
 * straight-line lower bound, so a schedule that fails it cannot be rescued by
 * any real route — that is a fact and it is drawn like one. The other two are
 * not:
 *
 *   FEASIBLE_UNVERIFIED is "not impossible on paper". The real journey is
 *   longer than the number it was checked against, by an unknown amount, and
 *   the server's own `disclosure` says so. It is drawn in the muted style and
 *   the disclosure is not optional decoration — it is the rest of the sentence.
 *
 *   UNKNOWN is not reassurance either. It is rendered, not hidden, because a
 *   card that disappears when it cannot check anything reads exactly like a
 *   card that checked and found nothing wrong.
 *
 * A read that FAILS gets the same treatment for the same reason: it says so,
 * rather than vanishing. "You cannot get there in time" is precisely the kind
 * of finding an empty state must never be allowed to swallow.
 *
 * §7.4's OTHER THREE CHECKS, AND WHY ONLY SOME ARE SHOWN
 * =====================================================
 * The route returns stage locality, place identity and route availability
 * beside the travel verdict. Only the INCONSISTENT findings are rendered as
 * warnings. There is one UNCHECKABLE per plan without coordinates and a
 * permanent one for route availability, and a list full of "we could not check
 * this" teaches a reader to skim past the entry that says "this plan is in the
 * wrong city". They are COUNTED instead — the absence is stated without being
 * shouted, which is a different thing from hiding it.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { AlertTriangle, HelpCircle, CheckCircle2 } from 'lucide-react-native';

import { brand } from '../../../theme/brand.ts';
import { color } from '../../../theme/tokens.ts';
import { CardWaiting } from '../shared/tripLook.tsx'; import { PanelLead, PlanOutage, planCard } from './planKit.tsx';
import {
  fetchTripFeasibility,
  feasibilityHeadline,
  feasibilityUnknownDetail,
  consistencyProblems,
  consistencyUnchecked,
  type FeasibilityRead,
} from './tripFeasibility.ts';

interface Props {
  tripId: string;
  /** Test seam — the real fetcher by default. */
  load?: typeof fetchTripFeasibility;
}

export function TripFeasibilityCard({ tripId, load = fetchTripFeasibility }: Props) {
  const [read, setRead] = useState<FeasibilityRead | undefined>(undefined);

  const run = useCallback(async () => {
    setRead(undefined);
    try {
      setRead(await load(tripId));
    } catch (e: any) {
      // fetchTripFeasibility does not throw, but an unexpected throw must not
      // become "off" — that is the collapse this whole pass removed.
      setRead({ state: 'unavailable', detail: String(e?.message ?? 'unexpected error') });
    }
  }, [tripId, load]);

  useEffect(() => { void run(); }, [run]);

  if (read === undefined) return <CardWaiting testID="trip-feasibility-loading" />;

  // The ONLY case that renders nothing: the feature is not available here, so
  // nothing was measured and nothing is being withheld.
  if (read.state === 'off') return null;

  if (read.state === 'unavailable') {
    return (
      <PlanOutage testID="trip-feasibility-unavailable" title="Schedule check unavailable"
        detail="We couldn't check whether this trip's timings work. This is not a sign that they do." />
    );
  }

  const report = read.report;
  const infeasible = report.verdict === 'INFEASIBLE';
  const inconsistent = consistencyProblems(report).length > 0;
  const unknown = report.verdict === 'UNKNOWN';
  const Icon = infeasible ? AlertTriangle : unknown ? HelpCircle : CheckCircle2;
  const iconColor = infeasible ? brand.strong : unknown ? brand.ink : color.success;

  return (
    <View style={[planCard.panel, (infeasible || inconsistent) && planCard.wrapAlarm]} testID="trip-feasibility-card">
      <PanelLead icon={Icon} tone={iconColor} title={feasibilityHeadline(report)} header={false} />

      {unknown ? (
        <Text style={s.detail}>{feasibilityUnknownDetail(report)}</Text>
      ) : (
        // Not optional. FEASIBLE_UNVERIFIED without this sentence reads as
        // "checked and fine", which is a measurement nobody made.
        <Text style={s.detail}>{report.disclosure}</Text>
      )}

      {infeasible && report.offendingHopIndex !== null && (
        <Text style={s.detail}>
          The tightest hop is #{report.offendingHopIndex + 1} of {report.evaluatedHops}.
        </Text>
      )}

      {/* §7.4 stage locality and place identity — the checks that found a
          real disagreement, in words. */}
      {consistencyProblems(report).map((f) => (
        <Text key={`${f.check}:${f.planIds.join(',')}`} style={s.detail} testID={`consistency-${f.reason}`}>
          {f.detail}
        </Text>
      ))}

      {consistencyUnchecked(report) > 0 && (
        // Stated, not shouted. A green tick here would be claiming that
        // three of §7.4's four checks are all four of them.
        <Text style={s.detail} testID="consistency-unchecked">
          {consistencyUnchecked(report)} consistency check
          {consistencyUnchecked(report) === 1 ? '' : 's'} could not be run.
        </Text>
      )}

      {report.unresolvedPlaceIds.length > 0 && (
        // A dangling place id is a data defect, and it changes what the
        // verdict is worth: those hops were not checked at all.
        <Text style={s.detail}>
          {report.unresolvedPlaceIds.length} commitment
          {report.unresolvedPlaceIds.length === 1 ? '' : 's'} point at a place we can&apos;t find, so
          {report.unresolvedPlaceIds.length === 1 ? ' it was' : ' they were'} not checked.
        </Text>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  detail: { ...planCard.detail, marginTop: 8 },
});
