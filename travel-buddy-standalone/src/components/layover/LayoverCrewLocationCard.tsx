/**
 * LayoverCrewLocationCard — §14 L4 "temporary location — explicit, scoped,
 * auto-expiring", beside the crew card (census-layover L132, L166, L277; the
 * map half of L124 is `LayoverMapCard`'s `crewLocations`, fed by `onRead`).
 *
 * A SIBLING of `LayoverCrewSection`, not a child: it makes its own read, and
 * it draws NOTHING unless that read says the traveller is in a crew and the server's `layover_crew_location_enabled` is
 * on, or a share of theirs may still run: that one keeps its Stop.
 *
 * ── THE SHARE IS TELEGRAPH'S SCOPED SHARE ───────────────────────────────────
 * The same window list (`SCOPED_LOCATION_MINUTES`, never past the server's
 * four-hour ceiling), the same default (one hour), the same precision ladder
 * opening on "Approximate area". What is added is the layover's own end: the
 * server cuts a share at the boarding time, or at the departure while no boarding
 * time is known, and at the crew's end. It says which, and the card names that.
 *
 * ── "EXACT" IS A SEPARATE SWITCH, OFF BY DEFAULT (L166) ─────────────────────
 * Telegraph's sheet offers Exact as a second tap. Spec §17.1 asks more of crew
 * sharing: a SEPARATE control, off by default. So Exact is not even offered
 * until the server says this traveller's precise-sharing switch for this crew
 * is on, and turning it off ends an exact share on the server at once.
 *
 * ── NO DEVICE POSITION ──────────────────────────────────────────────────────
 * The layover client imports no location API (census L164). A share is a
 * label the traveller types or a plan stop they pick; a stop's coordinates go
 * only with Venue or Exact, never with Approximate area.
 *
 * This card decides nothing about who may see what or when a share ends: both
 * arrive from the server (`GET /crew/location`).
 */
import React, { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { MapPin } from 'lucide-react-native';
import { color, radius, space, type as t } from '../../theme/tokens.ts';
import { fmtClock } from './layoverFormat.ts';
import { getPlanStops } from '../../services/layover.ts';
import {
  PRECISION_TEXT,
  PROXIMITY_TEXT, CREW_LOCATION_ANSWER_MS,
  getCrewLocation,
  setCrewPreciseControl,
  shareCrewLocation,
  shareExpiryFor,
  stopCrewLocation, type CrewLocationWrite,
  type CrewLocationRead, type CrewShareView,
  type CrewSharePrecision,
  type GeoPoint,
} from '../../services/layoverCrewLocation.ts';
import { SCOPED_LOCATION_DEFAULT_MINUTES, SCOPED_LOCATION_MINUTES } from '../../features/telegraph/composer/TypedComposePrompt.tsx'; import { KEEP_LAST_POSITIONS_MS } from '../../lib/refreshFailure.ts'; import { elapsedMs, moment, pause, timeGrant, timeLeftMs, type Moment } from '../../lib/liveShareTime.ts'; import { useAccountKey } from '../../hooks/useAccountKey.ts'; import { askedBefore, afterStop, beforeAnswer, mayArrive, restoreShare, shareAnswered, shareGone, shareMayArrive, shareMemory, shareSeen, shareSent, shareToStop, shareUnanswered, shareUnsettled, stopAnswered, stoppedAfter, watchShare, type LateChange, type OwnShare, type ShareMemory } from './crewShareMemory.ts';

interface Props {
  sessionId: string;
  timezone: string | null;
  refreshKey?: number; only?: OnlyMine;
  /**
   * Every read this card lands, so the screen can hand the SAME crewmates to
   * `LayoverMapCard`'s `crewLocations` (the map element, L124) without a
   * second read that could disagree with this one.
   */
  onRead?: (read: CrewLocationRead) => void;
}

interface Pick { id: string; label: string; point: GeoPoint }

function durationLabel(minutes: number): string {
  if (minutes < 60) return formatSpan(minutes, 'minute', 'short');
  const h = minutes / 60;
  return formatSpan(h, 'hour', 'long');
}

const WITHHELD_TEXT = tr('layover.someCrewmatesLocationsCouldNotChecked');

function CrewLocationCard({ sessionId, timezone, refreshKey = 0, onRead, only, account }: Props & { account: string | undefined }) {
  const [read, setRead] = useState<CrewLocationRead | null>(null);
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState('');
  const [precision, setPrecision] = useState<CrewSharePrecision>('area');
  const [minutes, setMinutes] = useState<number>(SCOPED_LOCATION_DEFAULT_MINUTES);
  const [picks, setPicks] = useState<Pick[]>([]);
  const [picked, setPicked] = useState<Pick | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null); const [, redraw] = useReducer((n: number) => n + 1, 0); /* after a change of `memory` */ const [crewKnown, setCrewKnown] = useState(false); // the last ANSWERED read said: feature on, and this traveller is in a crew

  // Newest read wins, as in LayoverCrewSection.
  const ticket = useRef(0); const last = useRef<LastAnswer | null>(null); const [stale, setStale] = useState(false); /* `stale`: the last answer is still shown after a read that got none */ const unsure = useRef<Unsettled | null>(null); const [memory] = useState(() => shareMemory(account, sessionId)); /* my own share, if one runs or may run: its Stop outlives the rest of the answer */ const own = shareToStop(memory); const stopsPressed = useRef(0); const lateMs = useRef(LATE_UNKNOWN_MS); const [late, setLate] = useState<LateChange | null>(null); const [ended, setEnded] = useState(false); /* my share has ended too early, and that is still to be read */ const say = useCallback((text: string | null) => { unsure.current = null; setNotice(text); setEnded(false); }, []);
  // Invalidate an outstanding read and any refresh requested by a late mutation.
  const activeSession = useRef<string | null>(null);
  useEffect(() => {
    activeSession.current = sessionId; if (shareUnsettled(memory)) { setCrewKnown(true); const newest = memory.open.at(-1); if (newest) setLate({ ...newest }); if (memory.open.some((a) => !a.restored && !stoppedAfter(memory, a))) { unsure.current = { settle: shareSettle, late: null }; setNotice(NO_ANSWER_YET); } } // back on a card that was left
    const unwatch = watchShare(memory, () => { redraw(); if (shareUnsettled(memory)) setCrewKnown(true); if (memory.open.some((a) => a.restored)) setLate((now) => now ?? { at: moment(), ms: 0 }); }); void restoreShare(memory, LATE_UNKNOWN_MS); return () => {
      activeSession.current = null; unwatch();
      ticket.current++; unsure.current = null;
    };
  }, [sessionId, memory]);
  // Held in a ref so an inline `onRead` cannot turn every parent render into a re-read.
  const onReadRef = useRef(onRead);
  onReadRef.current = onRead; const forget = useCallback(() => { const gone = { ok: false, reason: 'unavailable', message: '' } as const; last.current = null; setStale(false); setRead(gone); onReadRef.current?.(gone); }, []);
  const refresh = useCallback(async () => {
    if (activeSession.current !== sessionId || (only === 'known' && !shareUnsettled(memory))) return; if (last.current?.crew && elapsedMs(last.current.at) >= KEEP_LAST_POSITIONS_MS) forget(); // e.g. the phone slept: a timer stands still then
    const mine = ++ticket.current, asked = moment(), open = shareMayArrive(memory), over = memory.open.filter((a) => !mayArrive(a)), changeOpen = unsure.current?.late ? mayArrive(unsure.current.late) : open; // judged when the question leaves
    const answer = await getCrewLocation(sessionId); if (answer.ok) await beforeAnswer(memory, LATE_UNKNOWN_MS, answer.available && answer.inCrew && answer.mine !== null, answer.available ? null : asked); const r = answer.ok && !answer.available && shareUnsettled(memory) ? NOT_SAID : withoutEndedShares(answer, asked);
    if (mine !== ticket.current) return; if (r.ok && !(r.available && r.inCrew && r.mine) && askedBefore(memory, asked)) return refresh(); redraw(); if (!r.ok && r.reason !== 'refused' && last.current?.sessionId === sessionId && !last.current.changed && elapsedMs(last.current.at) < KEEP_LAST_POSITIONS_MS) { setStale(true); return; } last.current = r.ok ? { sessionId, at: asked, crew: r.available && r.inCrew } : null; setStale(false);
    setRead(r); if (r.ok) { const now = r.available && r.inCrew ? r : null; setCrewKnown(now !== null); let early: boolean; if (now) { lateMs.current = lateMsOf(now); early = shareSeen(memory, now.mine && ownShare(now.mine, asked, now.maxShareMinutes), over, asked, lateMs.current); } else early = shareGone(memory); setEnded((was) => !now?.mine && (was || early)); const text = unsure.current?.settle(now, changeOpen); if (text !== undefined) { setNotice(text); if (text === null) unsure.current = null; } if (!unsure.current && !memory.open.length) setLate(null); } // a failed read keeps what the server last said
    onReadRef.current?.(r); void cacheCrewProximity(sessionId, answer, asked.wall); /* census L154 (LAYOVER 165, lane B2-CREW): label + bucket + end only; a failed read writes nothing */
  }, [sessionId, forget, memory, only]);
  useEffect(() => { void refresh(); }, [refresh, refreshKey]);
  useAgeLimit(read, last, forget); useCrewShareUpkeep(read, setRead, onReadRef, refresh, last); useOwnShareEnd(own, refresh); useLateReads(late, memory, refresh); // shares end on screen when they end; a stop made elsewhere is learned by rereading

  const openSheet = useCallback(async () => {
    setOpen(true);
    say(null);
    // Places the traveller already has, with coordinates: their own plan stops.
    try {
      const stops = await getPlanStops(sessionId);
      setPicks((stops?.stops ?? [])
        .filter((s) => typeof s.lat === 'number' && typeof s.lng === 'number')
        .map((s) => ({ id: s.id, label: s.title, point: { lat: s.lat as number, lng: s.lng as number } })));
    } catch {
      setPicks([]);
    }
  }, [sessionId, say]);

  const reset = () => { setOpen(false); setLabel(''); setPrecision('area'); setMinutes(SCOPED_LOCATION_DEFAULT_MINUTES); setPicked(null); };

  const run = useCallback(async (key: string, act: () => Promise<CrewLocationWrite>, settle: Settle, after?: () => void) => {
    setBusy(key); say(null);
    const pressed = stopsPressed.current, out = await act(); redraw();
    setBusy((now) => (now === key ? null : now)); // Stop may have been pressed meanwhile
    if (!out.ok && key === 'share' && stopsPressed.current !== pressed) { if (out.reason === 'unreachable') { setLate({ at: moment(), ms: lateMs.current }); void refresh(); } return; } // Stop was pressed after it: what is said about that Stop, also that it failed, is what counts
    if (!out.ok) { setNotice(out.message); if (out.reason === 'unreachable') { const change = { at: moment(), ms: lateMs.current }; unsure.current = { settle, late: key === 'share' ? null : change }; setLate(change); void refresh(); } else unsure.current = { settle: (now) => (settle(now, true) === null ? null : undefined), late: { at: moment(), ms: 0 } }; /* a refusal goes once a read shows what was asked for */ return; } // it may have been saved, or may still be: only a read that begins now can tell
    after?.(); if (last.current) last.current.changed = true; // what was read before is out of date
    await refresh();
  }, [refresh, say, memory]); const stop = () => { const over = memory.open.filter((a) => !mayArrive(a)); stopsPressed.current += 1; Object.assign(memory, { arrived: false, stopPressed: true, stopAnsweredAt: null }); void run('stop', () => stopCrewLocation(sessionId), (now) => (now?.mine ? tr('layover.youStillSharingPleasePressStopAgain') : null), () => { setRead((now) => (now?.ok && now.available && now.inCrew ? { ...now, mine: null } : now)); stopAnswered(memory, over); if (shareMayArrive(memory)) setLate({ ...memory.open.at(-1)! }); }); }, sharing = own !== null && timeLeftMs(own.grant) > 0;

  const stopped = afterStop(memory), told = [stopped && (stopped !== 'arrived' || (read?.ok && read.available && read.inCrew && read.mine)) ? AFTER_STOP[stopped] : null, ended && ENDED_EARLY, notice].filter(Boolean).join('\n\n'); const unsettled = own ? <UnconfirmedShare busy={busy === 'stop'} onStop={stop} notice={told} /> : stopped ? <Text style={styles.notice} testID="layover-crew-location-notice">{told}</Text> : null; if (only) return <OwnShareOnly share={read?.ok && read.available && read.inCrew && sharing ? read.mine : null} may={own !== null} told={told} timezone={timezone} busy={busy === 'stop'} onStop={stop} />; if (read === null) return unsettled && <View style={styles.block}>{unsettled}</View>;
  if (!read.ok) { if (read.reason === 'refused' && !crewKnown) return null; if (!crewKnown) return <LayoverCrewProximityOffline sessionId={sessionId} timezone={timezone} onlyLiveShares />; // a failed read is not the server saying the feature is on or that this traveller is in a crew: draw nothing, as for feature off; once it has said so, the quiet line below
    return (
      <View style={styles.block}>
        <Text style={styles.note} testID="layover-crew-location-unavailable">{tr('layover.crewLocationsUnavailableRightNow')}</Text>{unsettled}{read.reason === 'refused' ? null : <LayoverCrewProximityOffline sessionId={sessionId} timezone={timezone} />}
      </View>
    );
  }
  // The server's flag is off, or this traveller is in no crew: nothing to draw.
  if (!read.available) return null;
  if (!read.inCrew) return ended ? <View style={styles.block}><Text style={styles.notice} testID="layover-crew-location-notice">{ENDED_EARLY}</Text></View> : null;

  const precise = read.preciseControl?.enabled === true;
  const offered: CrewSharePrecision[] = precise ? ['area', 'venue', 'exact'] : ['area', 'venue'];
  const windows = SCOPED_LOCATION_MINUTES.filter((m) => m <= read.maxShareMinutes);
  const maxShareMinutes = read.maxShareMinutes, sendMinutes = read.acceptsMinutes === true; // an older server refuses a field it does not know
  const send = () => {
    const text = label.trim();
    if (!text) { say(tr('layover.sayWhereFirst')); return; }
    const expiresAt = shareExpiryFor(minutes, Date.now(), maxShareMinutes);
    const request = (ms: number, at = moment()) => ({ at, ms, own: ownShare({ endsAt: expiresAt }, at, maxShareMinutes, ms) }), attempt = shareSent(memory, request(CREW_LOCATION_ANSWER_MS + lateMs.current));
    void run('share', async () => {
      const out = await shareCrewLocation(sessionId, { label: text, precision, expiresAt, ...(sendMinutes ? { minutes: Math.min(minutes, maxShareMinutes) } : {}), point: picked?.point ?? null });
      if (!out.ok && out.reason === 'unreachable') shareUnanswered(memory, attempt, request(lateMs.current));
      else shareAnswered(memory, attempt, out.ok ? request(0).own : null);
      return out;
    }, (now, open) => { const text = shareSettle(now, open); if (text === null) reset(); return text; }, reset);
  };

  return (
    <View style={styles.block} testID="layover-crew-location">
      <View style={styles.headRow}>
        <MapPin size={14} color={color.deep} />
        <Text style={styles.heading}>{tr('layover.whereTheCrewIs')}</Text>
      </View>
      <Text style={styles.note}>
        {whoSeesText(read, timezone)}
      </Text>

      <View style={styles.switchRow}>
        <View style={{ flex: 1 }}>
          <Text style={styles.body}>{tr('layover.allowExactLocationCrew')}</Text>
          {read.preciseControl ? <Text style={styles.note}>{tr('layover.offDefaultAreaVenueSharesNeverNeed')}</Text> : <Text style={styles.note} testID="layover-crew-location-precise-unread">{tr('layover.couldNotCheckWhetherExactLocationAllowed')}</Text>}
        </View>
        {read.preciseControl ? <Switch
          testID="layover-crew-location-precise-switch"
          accessibilityLabel={tr('layover.allowExactLocationCrew')}
          value={precise}
          disabled={busy !== null}
          onValueChange={(v) => { void run('precise', () => setCrewPreciseControl(sessionId, v), (now, open) => (now && !now.preciseControl ? undefined : !now || now.preciseControl?.enabled === v ? null : open ? undefined : tr('layover.yourSettingExactLocationNotChangedPlease'))); }}
        /> : null}
      </View>

      {read.mine && sharing ? (
        <RunningShare
          share={read.mine}
          timezone={timezone}
          busy={busy === 'stop'}
          onStop={stop}
        />
      ) : own ? <UnconfirmedShare busy={busy === 'stop'} onStop={stop} notice="" /> : !open ? (
        <Pressable
          testID="layover-crew-location-share-open"
          accessibilityRole="button"
          accessibilityLabel={tr('layover.shareWhereIAmMyCrew')}
          onPress={() => { void openSheet(); }}
          style={styles.secondaryBtn}
        >
          <Text style={styles.secondaryText}>{tr('layover.shareWhereIAm')}</Text>
        </Pressable>
      ) : null}

      {open && !read.mine ? (
        <View style={styles.sheet} testID="layover-crew-location-sheet">
          <TextInput
            testID="layover-crew-location-label"
            value={label}
            onChangeText={(v) => { setLabel(v); if (picked && v !== picked.label) setPicked(null); }}
            placeholder={tr('layover.whereEGNightMarketNorthGate')}
            placeholderTextColor={color.faint}
            maxLength={200}
            accessibilityLabel={tr('layover.whereYouAre')}
            style={styles.input}
          />
          {picks.length > 0 ? (
            <View style={styles.row} accessibilityLabel={tr('layover.onePlanStops')}>
              {picks.map((p) => (
                <Pressable
                  key={p.id}
                  testID={`layover-crew-location-pick-${p.id}`}
                  accessibilityRole="button"
                  accessibilityState={{ selected: picked?.id === p.id }}
                  onPress={() => { setPicked(p); setLabel(p.label); }}
                  style={[styles.chip, picked?.id === p.id ? styles.chipOn : null]}
                >
                  <Text style={[styles.chipText, picked?.id === p.id ? styles.chipTextOn : null]}>{p.label}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
          <View style={styles.row} accessibilityLabel={tr('layover.howPrecisely')}>
            {offered.map((p) => (
              <Pressable
                key={p}
                testID={`layover-crew-location-precision-${p}`}
                accessibilityRole="button"
                accessibilityLabel={PRECISION_TEXT[p]}
                accessibilityState={{ selected: precision === p }}
                onPress={() => setPrecision(p)}
                style={[styles.chip, precision === p ? styles.chipOn : null]}
              >
                <Text style={[styles.chipText, precision === p ? styles.chipTextOn : null]}>{PRECISION_TEXT[p]}</Text>
              </Pressable>
            ))}
          </View>
          {precision === 'area' && picked ? (
            <Text style={styles.note}>{tr('layover.approximateAreaSharesNameOnlyNoPin')}</Text>
          ) : null}
          <View style={styles.row} accessibilityLabel={tr('layover.howLongToShare')}>
            {windows.map((m) => (
              <Pressable
                key={m}
                testID={`layover-crew-location-duration-${m}`}
                accessibilityRole="button"
                accessibilityLabel={tr('layover.shareFor', { durationLabel: durationLabel(m) })}
                accessibilityState={{ selected: minutes === m }}
                onPress={() => setMinutes(m)}
                style={[styles.chip, minutes === m ? styles.chipOn : null]}
              >
                <Text style={[styles.chipText, minutes === m ? styles.chipTextOn : null]}>{durationLabel(m)}</Text>
              </Pressable>
            ))}
          </View>
          <Text style={styles.note}>{`${endsText(read, minutes, timezone)}${read.endsOnAirportReturn ? `${sentenceGap()}${tr('layover.itAlsoEndsWhenYouReportBack')}` : ''}`}</Text>
          <View style={styles.actions}>
            <Pressable accessibilityRole="button" accessibilityLabel={tr('common.cancel')} onPress={reset} style={styles.secondaryBtn}>
              <Text style={styles.secondaryText}>{tr('common.cancel')}</Text>
            </Pressable>
            <Pressable
              testID="layover-crew-location-send"
              accessibilityRole="button"
              accessibilityLabel={tr('layover.shareWithMyCrew')}
              disabled={busy !== null}
              onPress={send}
              style={styles.primaryBtn}
            >
              {busy === 'share' ? <ActivityIndicator size="small" color={color.onInk} /> : <Text style={styles.primaryText}>{tr('common.share')}</Text>}
            </Pressable>
          </View>
        </View>
      ) : null}

      {read.crewmates.length > 0 ? (
        <View style={styles.list}>
          {read.crewmates.map((c) => {
            const who = c.name ?? (c.handle ? `@${c.handle}` : tr('layover.aCrewmate'));
            return (
              <View key={c.userId} testID={`layover-crew-location-mate-${c.userId}`} style={styles.mate}>
                <Text style={styles.body}>{tr('layover.until2', { who, label: c.label, precisionText: PRECISION_TEXT[c.precision], clock: fmtClock(c.endsAt, timezone) })}</Text>
                {c.proximity ? <Text style={styles.note}>{tr('layover.is', { who, proximityText: PROXIMITY_TEXT[c.proximity] })}</Text> : null}
              </View>
            );
          })}
        </View>
      ) : read.crewmatesWithheld ? null : (
        <Text style={styles.note}>{tr('layover.nobodyElseCrewSharingRightNow')}</Text>
      )}
      {read.crewmatesWithheld ? <Text style={styles.note} testID="layover-crew-location-withheld">{WITHHELD_TEXT}</Text> : null}{stale ? <Text style={styles.note} testID="layover-crew-location-stale">{tr('layover.couldNotRefreshCrewLocationsShowing')}</Text> : null}
      {told ? <Text style={styles.notice} testID="layover-crew-location-notice">{told}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  block: { backgroundColor: color.paperRaised, borderRadius: radius.lg, borderWidth: 1, borderColor: color.haze, padding: space.lg, gap: space.sm },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  heading: { ...t.bodyStrong, color: color.ink },
  body: { ...t.small, color: color.ink },
  note: { ...t.small, color: color.mute },
  notice: { ...t.small, color: color.warn },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  mine: { gap: 6 },
  sheet: { gap: space.sm, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.md },
  input: { borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: 8, color: color.ink, minHeight: 44 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { paddingHorizontal: space.md, paddingVertical: 5, borderRadius: radius.pill, backgroundColor: color.haze },
  chipOn: { backgroundColor: color.deep },
  chipText: { ...t.small, color: color.mute },
  chipTextOn: { color: color.onInk, fontWeight: '700' },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: space.sm },
  primaryBtn: { paddingHorizontal: space.lg, paddingVertical: 8, borderRadius: radius.pill, backgroundColor: color.deep },
  primaryText: { ...t.small, color: color.onInk, fontWeight: '700' },
  secondaryBtn: { alignSelf: 'flex-start', paddingVertical: 6 },
  secondaryText: { ...t.small, color: color.deep, textDecorationLine: 'underline' },
  list: { gap: 6 },
  mate: { gap: 2 }, wide: { alignSelf: 'stretch' },
});

export default LayoverCrewLocationCard;

// ─────────────────────────────────────────────────────────────────────────────
// §16 L154 — the crew's proximity OFFLINE (LAYOVER 165, lane B2-CREW; appended so no cited line above moves)
// ─────────────────────────────────────────────────────────────────────────────
// Drawn only when the live read FAILED: what the last answered read said about each crewmate's share — a label and a
// proximity bucket, never a position — for as long as that share's own end has not passed. An expired share is not
// drawn (readCachedCrewProximity drops it), and the "as of" instant is always shown: this is a memory, not a reading.
import { cacheCrewProximity, cachedShareEndMs, readCachedCrewProximity, withoutOverShares, type CachedCrewProximity } from '../../lib/layoverPlanCache.ts'; import { formatSpan, tr, sentenceGap } from '../../i18n/index.ts';

export function LayoverCrewProximityOffline({ sessionId, timezone, now = Date.now, onlyLiveShares = false }: { sessionId: string; timezone: string | null; now?: () => number; /** Cold start with no answered read yet: draw only a memory that still holds a running share, never an empty one. */ onlyLiveShares?: boolean }) {
  const [cached, setCached] = useState<CachedCrewProximity | null>(null);
  useEffect(() => {
    let live = true;
    void readCachedCrewProximity(sessionId, now()).then((c) => { if (live) setCached(c); });
    return () => { live = false; };
  }, [sessionId, now]); useCrewProximityExpiry(cached, setCached, now);
  if (!cached || cached.sessionId !== sessionId || (onlyLiveShares && cached.crewmates.length === 0)) return null;
  return (
    <View style={styles.block} testID="layover-crew-proximity-offline">
      <Text style={styles.note}>{tr('layover.offlineOnlySharesHaveNotEndedShown', { clock: fmtClock(cached.cachedAt, timezone) })}</Text>
      {cached.crewmates.length === 0 ? (
        <Text style={styles.note} testID="layover-crew-proximity-offline-none">{cached.someLeftOut ? tr('layover.noRememberedShareCanShownCrewmateMay') : tr('layover.noCrewmateShareStillRunning')}</Text>
      ) : cached.crewmates.map((c) => (
        <Text key={c.userId} style={styles.body} testID={`layover-crew-proximity-offline-${c.userId}`}>
          {rememberedShareText(c, timezone)}
        </Text>
      ))}
    </View>
  );
}

/** Remove each cached share at its own expiry even when the offline card stays open. */
function useCrewProximityExpiry(cached: CachedCrewProximity | null, setCached: React.Dispatch<React.SetStateAction<CachedCrewProximity | null>>, now: () => number) {
  useEffect(() => {
    if (!cached || cached.crewmates.length === 0) return;
    const nextExpiry = Math.min(...cached.crewmates.map(cachedShareEndMs));
    const timer = setTimeout(() => {
      setCached((current) => current && withoutOverShares(current, now()));
    }, Math.max(0, Math.min(2_147_483_647, nextExpiry - now())));
    return () => clearTimeout(timer);
  }, [cached, now, setCached]);
}

/** How often an open card asks again, so a share a crewmate STOPPED leaves the card and the map. */
export const CREW_LOCATION_REREAD_MS = 60_000;

/** How long a share still runs. An unreadable end counts as ended. */
function shareLeftMs(share: { endsAt: string; secondsRemaining?: number }, asked: Moment): number {
  return timeLeftMs(timeGrant({ expiresAt: share.endsAt, secondsRemaining: share.secondsRemaining }, asked)) || 0;
}

/**
 * The read without the crewmates' shares that have ended; the SAME object when none has. My own share stays for as long
 * as the server returns it: whoever may still be seen needs the Stop, whatever the phone's clock says.
 */
function withoutEndedShares(read: CrewLocationRead, asked: Moment): CrewLocationRead {
  if (!read.ok || !read.available || !read.inCrew) return read;
  const crewmates = read.crewmates.filter((c) => shareLeftMs(c, asked) > 0);
  return crewmates.length === read.crewmates.length ? read : { ...read, crewmates };
}

/**
 * Keep the live read true while the card stays open: drop each share at its own end, and reread every minute and on
 * return from the background. What is dropped here goes to `onRead` too, so the map never outlives the list.
 */
function useCrewShareUpkeep(
  read: CrewLocationRead | null,
  setRead: React.Dispatch<React.SetStateAction<CrewLocationRead | null>>,
  onReadRef: React.MutableRefObject<((read: CrewLocationRead) => void) | undefined>,
  refresh: () => Promise<void>,
  last: React.RefObject<LastAnswer | null>,
) {
  useEffect(() => {
    const asked = last.current?.at;
    if (!read || !read.ok || !read.available || !read.inCrew || !asked || read.crewmates.length === 0) return;
    const wait = Math.min(...read.crewmates.map((c) => shareLeftMs(c, asked)));
    const timer = setTimeout(() => {
      const kept = withoutEndedShares(read, asked);
      setRead((current) => (current === read ? kept : current));
      if (kept !== read) onReadRef.current?.(kept);
    }, Math.max(0, Math.min(2_147_483_647, wait + 50))); // 50 ms: a timer that fires early would find nothing ended and not run again
    return () => clearTimeout(timer);
  }, [read, setRead, onReadRef, last]);

  // Taken off the screen (the return posture folds this block away): the map must not reopen with these positions.
  useEffect(() => () => { onReadRef.current?.({ ok: false, reason: 'unavailable', message: '' }); }, [onReadRef]);

  // Off, or in no crew: nothing is drawn, so there is nothing to keep current.
  const watching = read !== null && (!read.ok || (read.available && read.inCrew));
  useEffect(() => {
    if (!watching) return;
    let wasAway = AppState.currentState === 'background';
    const timer = setInterval(() => { if (!wasAway) void refresh(); }, CREW_LOCATION_REREAD_MS);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') wasAway = true;
      else if (state === 'active' && wasAway) { wasAway = false; void refresh(); }
    });
    return () => { clearInterval(timer); sub.remove(); };
  }, [watching, refresh]);
}

function ownShare(share: { endsAt: string; secondsRemaining?: number }, asked: Moment, maxShareMinutes: number, lateMs = 0): OwnShare {
  // An older server names only the time of the end. Then only its longest share is certain, not the phone's clock.
  const ms = share.secondsRemaining === undefined ? maxShareMinutes * 60_000 : share.secondsRemaining * 1000;
  return { grant: timeGrant({ expiresAt: share.endsAt, secondsRemaining: share.secondsRemaining }, asked)!, atMostMs: ms + lateMs + 60_000 };
}

/** At its end my share is no longer said to run, and the server is asked. The two seconds are for its rounding. */
function useOwnShareEnd(own: OwnShare | null, refresh: () => Promise<void>) {
  const [, redraw] = useState(0);
  useEffect(() => {
    const left = own ? timeLeftMs(own.grant) : 0;
    if (!(left > 0)) return;
    const over = setTimeout(() => redraw((n) => n + 1), left + 50);
    const ask = setTimeout(() => { void refresh(); }, left + 2_000);
    return () => { clearTimeout(over); clearTimeout(ask); };
  }, [own, refresh]);
}

/**
 * What an answered read says about a change that got no answer. A text: it did not happen. Null: it did, and the card
 * shows it. Undefined: this read cannot tell. `open`: when the read began, the change could still arrive, so that it is
 * missing proves nothing.
 */
type CrewNow = Extract<CrewLocationRead, { inCrew: true }>;
type Settle = (now: CrewNow | null, open: boolean) => string | null | undefined;
/** `late`: null for a share, which may arrive for as long as `ShareMemory` says. */
interface Unsettled { settle: Settle; late: LateChange | null }

/** For what is still on its way when the app gives up. The server counts its own limit from the arrival. */
const ON_ITS_WAY_MS = 15_000;
/** An older server names no limit. Five minutes is as long as one of its database requests can wait for an answer. */
const LATE_UNKNOWN_MS = 5 * 60_000;
/** How often the card asks while a change may still arrive. */
export const CREW_LOCATION_LATE_READ_MS = 5_000;

function lateMsOf(now: CrewNow): number {
  return now.lateWriteSeconds === undefined ? LATE_UNKNOWN_MS : now.lateWriteSeconds * 1000 + ON_ITS_WAY_MS;
}

const NO_ANSWER_YET = tr('layover.yourRequestShareHasNoAnswerYet');
/** Told once, when an answered read no longer shows my share, its time was not over and I did not press Stop here. */
const ENDED_EARLY = tr('layover.theLocationShareShownHereHasEnded');
/** Stands behind each text below that still waits for something. */
const STAY = tr('layover.portavaCanCheckOnlyWhileScreenOpen');
/** Told for as long as `ShareMemory` says so, beside whatever else there is to say. */
const AFTER_STOP: Record<NonNullable<ReturnType<typeof afterStop>>, string> = {
  may_arrive: tr('layover.sharingStoppedEarlierRequestShareHad', { stay: STAY }),
  unchecked: tr('layover.sharingStoppedButEarlierRequestShare'),
  arrived: tr('layover.youSharingAlthoughPressedStopEarlier'),
  before_start: tr('layover.mayStillArrive', { stay: STAY }),
  may_arrive_before_start: tr('layover.sharingStoppedMayStillArrive', { stay: STAY }),
  unchecked_before_start: tr('layover.sharingStoppedMayHaveArrivedAfterPortava'),
};
/**
 * "Not available" while a share of mine runs or may still arrive. An older server says so too when it cannot read its
 * switch. Positions go, as they must if it is really off; my share, its Stop and the reads go on.
 */
const NOT_SAID: CrewLocationRead = { ok: false, reason: 'refused', message: '' };
const shareSettle: Settle = (now, open) => (!now || now.mine ? null : open ? undefined : tr('layover.yourLocationNotBeingSharedPleaseTry'));

/** Asks every few seconds until a read has begun after the last moment the change could arrive. Then the minute's read goes on. */
function useLateReads(late: LateChange | null, memory: ShareMemory, refresh: () => Promise<void>) {
  useEffect(() => {
    if (!late) return;
    const gone = new AbortController();
    void (async () => {
      for (let last = false; !last;) {
        await pause(CREW_LOCATION_LATE_READ_MS, gone.signal);
        if (gone.signal.aborted) return;
        last = !mayArrive(late) && !shareMayArrive(memory);
        await refresh();
      }
    })();
    return () => gone.abort();
  }, [late, memory, refresh]);
}

/** Mounted anew for another account or layover and after signing out: nobody's position stays, here or on the map. */
export function LayoverCrewLocationCard(props: Props) {
  const account = useAccountKey();
  return <CrewLocationCard key={`${account} ${props.sessionId}`} account={account} {...props} />;
}

/** The newest answer: for which layover, when it was asked for, whether it shows a crew, and whether this traveller changed something since. */
interface LastAnswer { sessionId: string; at: Moment; crew: boolean; changed?: boolean }

/**
 * Positions leave the card and the map when the last answer is too old. No read has to end for that: one can wait for
 * minutes without an answer.
 */
function useAgeLimit(read: CrewLocationRead | null, last: React.RefObject<LastAnswer | null>, forget: () => void) {
  useEffect(() => {
    if (!read?.ok || !read.available || !read.inCrew || !last.current) return;
    const timer = setTimeout(forget, Math.max(0, KEEP_LAST_POSITIONS_MS - elapsedMs(last.current.at)));
    return () => clearTimeout(timer);
  }, [read, last, forget]);
}

/** Usable whatever else is on its way; it waits only for its own answer, and that wait has a limit. */
function StopSharing({ busy, onStop }: { busy: boolean; onStop: () => void }) {
  return (
    <Pressable
      testID="layover-crew-location-stop"
      accessibilityRole="button"
      accessibilityLabel={tr('layover.stopSharingMyLocationCrew')}
      disabled={busy}
      onPress={onStop}
      style={styles.secondaryBtn}
    >
      {busy ? <ActivityIndicator size="small" color={color.deep} /> : <Text style={styles.secondaryText}>{tr('layover.stopSharing')}</Text>}
    </Pressable>
  );
}

/** My own share, when no answer says whether it still runs. */
function UnconfirmedShare({ notice, ...stop }: { busy: boolean; onStop: () => void; notice: string }) {
  return (
    <View style={styles.mine} testID="layover-crew-location-may-share">
      <Text style={styles.body}>{tr('layover.youMayStillSharingLocationCrew')}</Text>
      <StopSharing {...stop} />
      {notice ? <Text style={styles.notice} testID="layover-crew-location-notice">{notice}</Text> : null}
    </View>
  );
}

/** My own share while a read shows it. */
function RunningShare({ share, timezone, ...stop }: { share: CrewShareView; timezone: string | null; busy: boolean; onStop: () => void }) {
  return (
    <View style={styles.mine} testID="layover-crew-location-mine">
      <Text style={styles.body}>
        {tr('layover.youAreSharingUntil', { label: share.label, precisionText: PRECISION_TEXT[share.precision], clock: fmtClock(share.endsAt, timezone) })}
      </Text>
      <StopSharing {...stop} />
    </View>
  );
}

/**
 * The card without the crew, for where the crew is not drawn: only my own share, its Stop and what is still to say about
 * it, or nothing. `mine` asks the server like the whole card; `known` asks only when this phone knows of a share.
 */
type OnlyMine = 'mine' | 'known';
function OwnShareOnly({ share, may, told, timezone, ...stop }: { share: CrewShareView | null; may: boolean; told: string; timezone: string | null; busy: boolean; onStop: () => void }) {
  if (!share && !may && !told) return null;
  return (
    <View style={[styles.block, styles.wide]} testID="layover-own-share">
      <Text style={styles.heading}>{tr('layover.yourLocationCrew')}</Text>
      {share ? <RunningShare share={share} timezone={timezone} {...stop} /> : may ? <UnconfirmedShare notice="" {...stop} /> : null}
      {told ? <Text style={styles.notice} testID="layover-crew-location-notice">{told}</Text> : null}
    </View>
  );
}

/**
 * The end that no share outlasts, as the server counts it. Null when an older server does not say what it is, and when
 * the layover lasts longer than the longest share: then only the length counts.
 */
function lastEnd(now: CrewNow, timezone: string | null): { clock: string; is: 'boarding' | 'departure' | 'crew_ends' } | null {
  const is = now.shareEndsWith;
  return is && is !== 'longest' && Number.isFinite(Date.parse(now.shareEndsBy ?? '')) ? { clock: fmtClock(now.shareEndsBy, timezone), is } : null;
}

/** Who sees a share, and until when at most. A sentence of its own for each thing that ends every share. */
function whoSeesText(now: CrewNow, timezone: string | null): string {
  const length = { durationLabel: durationLabel(now.maxShareMinutes) };
  const end = lastEnd(now, timezone);
  if (!end) return tr('layover.onlyCrewSeesShareOnlyUntilEnds', length);
  const until = { ...length, clock: end.clock };
  return end.is === 'boarding' ? tr('layover.onlyCrewSeesShareUntilBoarding', until)
    : end.is === 'departure' ? tr('layover.onlyCrewSeesShareUntilDeparture', until) : tr('layover.onlyCrewSeesShareUntilCrewEnds', until);
}

/** When the share that is being set up will end by itself. */
function endsText(now: CrewNow, minutes: number, timezone: string | null): string {
  const length = { durationLabel: durationLabel(minutes) };
  const end = lastEnd(now, timezone);
  if (!end) return tr('layover.endsByItselfAfter', length);
  const until = { ...length, clock: end.clock };
  return end.is === 'boarding' ? tr('layover.endsByItselfUntilBoarding', until)
    : end.is === 'departure' ? tr('layover.endsByItselfUntilDeparture', until) : tr('layover.endsByItselfUntilCrewEnds', until);
}

/** A crewmate's share as this phone remembers it. */
function rememberedShareText(c: CachedCrewProximity['crewmates'][number], timezone: string | null): string {
  const share = { name: c.name ?? (c.handle ? `@${c.handle}` : tr('layover.aCrewmate')), label: c.label, clock: fmtClock(c.endsAt, timezone) };
  return c.proximity ? tr('layover.untilWithProximity', { ...share, proximity: PROXIMITY_TEXT[c.proximity] }) : tr('layover.until3', share);
}
