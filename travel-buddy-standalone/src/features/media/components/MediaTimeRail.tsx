/**
 * MediaTimeRail — temporal state rail (spec §17).
 *
 *   ○  Earlier         9 perspectives
 *   │
 *   ●  Now             Crowd: Busy
 *   │
 *   ○  Typically       Usually quieter before eight
 *   ┊
 *   ○  Likely next     Busier around ten    Likely · 64%
 *
 * Time and temporal state are first-class UI (§46): the rail runs down the page
 * and what is known of each time stands beside it. The four §17 bands render
 * with DISTINCT visual treatments: Earlier / Now are observed (solid, teal);
 * Typical is a derived historical pattern (indigo); Likely-Next is a forecast
 * (dashed, amber) and reads as "Likely", never as fact. Forecasts carry their
 * confidence band. The Now band shows a current-state label ONLY when the server
 * marks it genuinely live — otherwise a neutral "No current read" (§46.2: cached
 * / typical / predicted data is never dressed up as a live now).
 *
 * Two shapes are accepted: the rich §17 `bands` model (preferred, from
 * GET /media/timeline), and the legacy simple `segments` list. Both are drawn by
 * one `Stop`, so there is a single visual treatment, not a fork.
 */
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { color, radius, icon, dot } from '../../../theme/tokens.ts';
import { voice } from '../../../theme/brand.ts';
import type { ObservationClass } from '../types/media.ts';
import type { TimelineBand, TimelineBands } from '../types/mediaTimeline.ts';
import { OBSERVATION_COLOR, isForecastClass } from '../state/stateColors.ts';
import {
  RENDER_CLASS_OBSERVATION,
  confidenceChipLabel,
  itemWords,
  nowIsLive,
  nowStateLabel,
} from '../state/timeBands.ts';
import { FreshnessBadge } from './FreshnessBadge.tsx';
import { kit } from './worldKit.tsx';

export interface TimeRailSegment {
  key: string;
  /** Earlier / Now / Typically / Later (§17). */
  label: string;
  /** Short state note, e.g. "Getting busier". */
  note?: string | null;
  observationClass: ObservationClass;
  /** Marks the current moment (renders the ● anchor). */
  isNow?: boolean;
}

export interface MediaTimeRailProps {
  /** The rich §17 four-band model (preferred). */
  bands?: TimelineBands;
  /** Legacy simple segment list (still supported for callers without bands). */
  segments?: TimeRailSegment[];
  /**
   * Data is being shown from a retained (failed-refresh) load. When true the Now
   * band is forced to its neutral state — cached intelligence is never presented
   * as live (§39/§46.2) — and a "showing last update" hint is shown.
   */
  stale?: boolean;
}

export function MediaTimeRail({ bands, segments, stale = false }: MediaTimeRailProps) {
  if (bands) return <FourBandRail bands={bands} stale={stale} />;
  const list = segments ?? [];
  return (
    <View style={styles.wrap}>
      {list.map((seg, i) => (
        <Stop key={seg.key} label={seg.label} observationClass={seg.observationClass} isNow={seg.isNow} next={list[i + 1]?.observationClass}>
          {seg.note ? (
            <Text style={[styles.note, { color: OBSERVATION_COLOR[seg.observationClass] }]}>
              {isForecastClass(seg.observationClass) ? `Likely · ${seg.note}` : seg.note}
            </Text>
          ) : null}
        </Stop>
      ))}
    </View>
  );
}

// ── §17 four-band rail ────────────────────────────────────────────────────────

const classOf = (band: TimelineBand): ObservationClass => RENDER_CLASS_OBSERVATION[band.renderClass];

function FourBandRail({ bands, stale }: { bands: TimelineBands; stale: boolean }) {
  const seen = bands.earlier.items.filter((it) => it.media).length;
  return (
    <View style={styles.wrap}>
      {stale ? <Text style={styles.staleNote}>Reconnecting. Showing last update, not live.</Text> : null}
      <Stop label="Earlier" observationClass={classOf(bands.earlier)} next={classOf(bands.now)}>
        <Text style={styles.neutral}>{seen > 0 ? `${seen} ${seen === 1 ? 'perspective' : 'perspectives'}` : 'No perspectives yet'}</Text>
      </Stop>
      <NowRow now={bands.now} stale={stale} next={RENDER_CLASS_OBSERVATION.typical} />
      <TypicalRow band={bands.typical} />
      <LikelyNextRow band={bands.likelyNext} />
    </View>
  );
}

/** Now: the gated current-state — a live badge ONLY when genuinely live (§46.2). */
function NowRow({ now, stale, next }: { now: TimelineBand; stale: boolean; next: ObservationClass }) {
  // Retained/stale data is never live (§39): only a fresh gated read may be live.
  const live = !stale && nowIsLive(now);
  return (
    <Stop label="Now" observationClass="observed" isNow next={next}>
      {live ? (
        <FreshnessBadge freshness="live" label={nowStateLabel(now)} />
      ) : (
        <Text style={styles.neutral}>{stale ? 'No current read' : nowStateLabel(now)}</Text>
      )}
    </Stop>
  );
}

/** Typical: a derived historical pattern (indigo) — explicitly not live. */
function TypicalRow({ band }: { band: TimelineBand }) {
  return (
    <Stop label="Typically" observationClass={RENDER_CLASS_OBSERVATION.typical} next={RENDER_CLASS_OBSERVATION.predicted}>
      {band.items.length === 0 ? <Text style={styles.neutral}>No typical pattern yet</Text>
        : band.items.slice(0, 3).map((it, i) => (
          <Text key={`${it.claimType ?? 'typical'}-${i}`} style={styles.patternLine} numberOfLines={2}>
            {itemWords(it) ?? 'Typical pattern'}
          </Text>
        ))}
    </Stop>
  );
}

/** Likely-Next: a forecast (amber). Every item carries its confidence chip (§17). */
function LikelyNextRow({ band }: { band: TimelineBand }) {
  const accent = OBSERVATION_COLOR[RENDER_CLASS_OBSERVATION.predicted];
  return (
    <Stop label="Likely next" observationClass={RENDER_CLASS_OBSERVATION.predicted}>
      {band.items.length === 0 ? <Text style={styles.neutral}>No forecast yet</Text> : (
        <>
          {band.items.slice(0, 3).map((it, i) => (
            <View key={`${it.claimType ?? 'forecast'}-${i}`} style={styles.forecastLine}>
              <Text style={styles.forecastLabel} numberOfLines={2}>
                {itemWords(it) ?? 'Likely next'}
              </Text>
              <View style={[styles.confChip, { borderColor: accent }]}>
                <Text style={[styles.confChipText, { color: accent }]}>
                  {confidenceChipLabel(it.confidence, it.confidenceBand)}
                </Text>
              </View>
            </View>
          ))}
          <Text style={styles.forecastNote}>This is a forecast, so it is only likely, not certain.</Text>
        </>
      )}
    </Stop>
  );
}

// ── One time on the rail: its mark, the line to the next one, and what is known ─

function Stop({ label, observationClass, isNow = false, next, children }: {
  label: string; observationClass: ObservationClass; isNow?: boolean; next?: ObservationClass; children?: React.ReactNode;
}) {
  const accent = OBSERVATION_COLOR[observationClass];
  return (
    <View style={styles.stop}>
      <View style={styles.rail}>
        <View style={[styles.node, isNow ? styles.nodeNow : null, { borderColor: accent }]}>
          {isNow ? <View style={[styles.nodeDot, { backgroundColor: accent }]} /> : null}
        </View>
        {/* The line has the look of the time it leads to: dashed on the way to a forecast. */}
        {next ? <View style={[styles.connector, { borderColor: OBSERVATION_COLOR[next] }, isForecastClass(next) ? styles.connectorForecast : null]} /> : null}
      </View>
      <View style={[styles.words, next ? styles.wordsMore : null]}>
        <Text style={[styles.label, isNow && styles.labelNow, !isNow && { color: accent }]}>{label}</Text>
        {children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { ...kit.inset },
  stop: { flexDirection: 'row', gap: 16 },
  rail: { width: icon.s26, alignItems: 'center', paddingTop: 4 },
  node: { width: icon.s20, height: icon.s20, borderRadius: icon.s20 / 2, borderWidth: 3, alignItems: 'center', justifyContent: 'center', backgroundColor: color.ink },
  nodeNow: { width: icon.s26, height: icon.s26, borderRadius: icon.s26 / 2 },
  nodeDot: { width: dot.s12, height: dot.s12, borderRadius: dot.s12 / 2 },
  connector: { flex: 1, width: 0, borderLeftWidth: 3, marginVertical: 5 },
  connectorForecast: { borderStyle: 'dashed' },
  words: { flex: 1, gap: 5 },
  wordsMore: { paddingBottom: 28 },
  label: { ...voice.card, color: color.onInkMute },
  labelNow: { ...voice.section, color: color.onInk },
  note: { fontSize: 16, lineHeight: 22, fontWeight: '600' },

  neutral: { color: color.faint, fontSize: 16, lineHeight: 22, fontWeight: '500', letterSpacing: -0.2 },
  patternLine: { color: color.onInk, fontSize: 16, lineHeight: 22, fontWeight: '500', letterSpacing: -0.2 },
  forecastLine: { flexDirection: 'row', alignItems: 'center', columnGap: 10, rowGap: 6, flexWrap: 'wrap' },
  forecastLabel: { color: color.onInk, fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.2, flexShrink: 1 },
  confChip: { paddingHorizontal: 10, paddingVertical: 3, borderRadius: radius.pill, borderWidth: 1.5, borderStyle: 'dashed' },
  confChipText: { fontSize: 14, lineHeight: 19, fontWeight: '800', letterSpacing: -0.2, fontVariant: ['tabular-nums'] },
  forecastNote: { color: color.faint, fontSize: 14, lineHeight: 19, letterSpacing: -0.1 },
  staleNote: { color: color.warn, fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.2, marginBottom: 18 },
});
