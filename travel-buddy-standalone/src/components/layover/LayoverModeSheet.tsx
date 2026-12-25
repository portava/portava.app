/**
 * LayoverModeSheet — set up a layover session.
 *
 * Modern flow: universal airport autocomplete (IATA badges), real DATE +
 * time pickers in the airport's local time (overnight layovers supported),
 * live duration preview, then straight into the layover dashboard.
 */
import { zoneWords } from '../../lib/meetupTime.ts';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  View, Text, Modal, ScrollView, Pressable, Switch,
  TextInput, StyleSheet, ActivityIndicator, Platform,
} from 'react-native'; import { ClockRoom } from '../ui/ClockRoom.tsx';
import { useRouter } from 'expo-router';
import {
  X, Plane, Clock, MapPin, AlertCircle, CalendarDays, Moon, BadgeCheck,
} from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { GlobalTimePicker } from '../selectors/GlobalTimePicker.tsx';
import { GlobalCalendarPicker } from '../selectors/GlobalCalendarPicker.tsx';
import { color, space, radius, type as t } from '../../theme/tokens.ts';
import { KeyboardSafeScrollView } from '../ui/KeyboardSafeView.tsx'; import { BAGGAGE_MODE_COPY, BAGGAGE_MODE_ORDER, conservativeCheckedBags, creationNoteParam } from './layoverConstraintFacts.ts'; import { errorCopy } from '../../lib/errorCopy.ts';
import {
  createLayoverSession,
  searchAirports,
  type AirportProfile,
  type CreateSessionPayload,
  type FlightType,
  type ComfortLevel, type BaggageMode,
} from '../../services/layover.ts'; import { cityAndCountry } from './layoverWords.ts'; import { formatDate, formatTime, formatHoursMinutes, formatSpan, tr } from '../../i18n/index.ts'; import { dotted } from '../../lib/inLine.ts';

interface Props {
  visible: boolean;
  onClose: () => void;
  /** Optional — the sheet always routes to the layover dashboard itself. */
  onSessionCreated?: (sessionId: string, safeReturnSuggested: boolean) => void;
  tripId?: string | null;
  initialCity?: string | null;
}

const VIBE_OPTIONS = [
  { key: 'food',        label: tr('layover.food') },
  { key: 'nightlife',   label: tr('layover.nightlife') },
  { key: 'shopping',    label: tr('layover.shopping') },
  { key: 'culture',     label: tr('layover.culture') },
  { key: 'rest',        label: tr('layover.rest') },
  { key: 'meetups',     label: tr('layover.meetups') },
];

const COMFORT_OPTIONS: Array<{ key: ComfortLevel; label: string; desc: string }> = [
  { key: 'safe_only',   label: tr('layover.playItSafe'), desc: tr('layover.airportOnlyRightNextDoor') },
  { key: 'moderate',    label: tr('layover.balanced'),     desc: tr('layover.outAboutGenerousBuffers') },
  { key: 'adventurous', label: tr('layover.adventurous'),  desc: tr('layover.squeezeMostOutWindow') },
];

function pad(n: number) { return n < 10 ? `0${n}` : String(n); }

function todayLocalDate(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Naive local parse — used only for duration preview (tz-independent diff). */
function parseWall(date: string | null, time: string | null): Date | null {
  if (!date || !time) return null;
  const [y, mo, dd] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  if ([y, mo, dd, h, mi].some((x) => Number.isNaN(x))) return null;
  return new Date(y, mo - 1, dd, h, mi, 0, 0);
}

function fmtDateLabel(date: string | null): string {
  if (!date) return tr('layover.date');
  const d = parseWall(date, '12:00');
  return d ? formatDate(d, { weekday: 'short', month: 'short', day: 'numeric' }) : date;
}

function fmtTimeLabel(time: string | null): string {
  if (!time) return tr('layover.time');
  const d = parseWall(todayLocalDate(), time);
  return d ? formatTime(d, { hour: '2-digit', minute: '2-digit' }) : time;
}

export function LayoverModeSheet({ visible, onClose, onSessionCreated, tripId, initialCity }: Props) {
  const router = useRouter();
  const insets = useSafeAreaInsets();

  // Airport
  const [query, setQuery]             = useState(initialCity ?? '');
  const [results, setResults]         = useState<AirportProfile[]>([]);
  const [airport, setAirport]         = useState<AirportProfile | null>(null);
  const [searching, setSearching]     = useState(false);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * census-layover L294 (C2) — what the LAST search said when it was not a
   * list: a search that failed (or found the mode switched off) is not a
   * search that matched nothing, and the two used to render as the same empty
   * box. `noMatchFor` is the query a MEASURED empty answer was for.
   */
  const [searchProblem, setSearchProblem] = useState<string | null>(null);
  const [noMatchFor, setNoMatchFor]       = useState<string | null>(null);
  /**
   * Every keystroke takes a new ticket; an answer is applied only if its
   * ticket is still the newest. Without it a slow answer to "TP" landing after
   * the fast answer to "TPE" replaced the list the traveller was reading with
   * matches for a query they had already typed past.
   */
  const searchTicket = useRef(0);

  // Times (airport-local wall time)
  const [arrDate, setArrDate] = useState<string | null>(null);
  const [arrTime, setArrTime] = useState<string | null>(null);
  const [depDate, setDepDate] = useState<string | null>(null);
  const [depTime, setDepTime] = useState<string | null>(null);
  const [pickerFor, setPickerFor] = useState<null | 'arrDate' | 'arrTime' | 'depDate' | 'depTime'>(null);

  // Prefs
  const [flightType, setFlightType]                   = useState<FlightType>('international');
  const [immigrationRequired, setImmigrationRequired] = useState(false);
  const [baggageMode, setBaggageMode]                 = useState<BaggageMode>('UNKNOWN'); // §4 / census L35: unanswered is UNKNOWN, never "no bags"
  const [loungeAccess, setLoungeAccess]               = useState(false);
  const [wantsToLeave, setWantsToLeave]               = useState(true);
  const [comfortLevel, setComfortLevel]               = useState<ComfortLevel>('moderate');
  const [vibeChips, setVibeChips]                     = useState<string[]>([]);

  const [loading, setLoading] = useState(false);
  const [error, setError]     = useState<string | null>(null);

  // Debounced airport autocomplete
  useEffect(() => {
    if (searchTimer.current) clearTimeout(searchTimer.current);
    // Any answer still in flight belongs to a query that is no longer current.
    const ticket = ++searchTicket.current;
    setSearching(false);
    setSearchProblem(null);
    setNoMatchFor(null);
    const q = query.trim();
    if (airport && query.startsWith(airport.iataCode)) return; // selection label, not a query
    if (q.length < 2) { setResults([]); return; }
    searchTimer.current = setTimeout(async () => {
      setSearching(true);
      const found = await searchAirports(q);
      if (ticket !== searchTicket.current) return; // a newer query owns the list
      setSearching(false);
      if (!found.ok) {
        setResults([]);
        setSearchProblem(errorCopy(found.message, tr('layover.airportsNotSearched')));
      } else if (!found.featureEnabled) {
        setResults([]);
        setSearchProblem(tr('layover.layoverModeNotYetEnabledCheckBack'));
      } else {
        setResults(found.airports);
        setNoMatchFor(found.airports.length === 0 ? q : null);
      }
    }, 280);
    return () => { if (searchTimer.current) clearTimeout(searchTimer.current); };
  }, [query, airport]);

  const selectAirport = (ap: AirportProfile) => {
    setAirport(ap);
    // QA round 2, bug 15: "Pick your airport from the search results…" was only
    // cleared on the next submit (first line of handleCreate), so it stayed on
    // screen after the airport had been picked. Clear it the moment a selection
    // lands.
    setError(null);
    setResults([]);
    setQuery(`${ap.iataCode} — ${ap.name}`);
  };

  const clearAirport = () => {
    setAirport(null);
    setQuery('');
  };

  const preview = useMemo(() => {
    const a = parseWall(arrDate, arrTime);
    const d = parseWall(depDate, depTime);
    if (!a || !d) return null;
    const minutes = Math.round((d.getTime() - a.getTime()) / 60_000);
    if (minutes <= 0) return { minutes, label: tr('layover.departureMustAfterArrival'), invalid: true, overnight: false };
    if (minutes > 48 * 60) return { minutes, label: tr('layover.layoversLongerThan48hArentSupported'), invalid: true, overnight: false };
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    const overnight = arrDate !== depDate;
    return {
      minutes,
      invalid: false,
      overnight,
      label: overnight ? tr('layover.onTheGroundOvernight', { hoursMinutes: m > 0 ? formatHoursMinutes(h, m) : formatSpan(h, 'hour') }) : tr('layover.onTheGround', { hoursMinutes: m > 0 ? formatHoursMinutes(h, m) : formatSpan(h, 'hour') }),
    };
  }, [arrDate, arrTime, depDate, depTime]);

  const toggleVibe = (key: string) =>
    setVibeChips((prev) => prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]);

  const handleCreate = async () => {
    setError(null);
    if (!airport) {
      setError(tr('layover.pickAirportFromSearchResultsWeNeed'));
      return;
    }
    if (!arrDate || !arrTime || !depDate || !depTime) {
      setError(tr('layover.pickDateTimeBothArrivalDeparture'));
      return;
    }
    if (!preview || preview.invalid) {
      setError(preview?.label ?? tr('layover.checkYourTimes'));
      return;
    }

    setLoading(true);
    try {
      const payload: CreateSessionPayload = {
        arrivalLocal:   `${arrDate}T${arrTime}`,
        departureLocal: `${depDate}T${depTime}`,
        flightType,
        immigrationRequired,
        // §4 / census L35 — the four-way answer, and beside it the boolean a
        // server that predates `baggageMode` reads. That boolean is the
        // CAUTIOUS one: "not sure" is sent as "bags to collect", never as none.
        baggageMode,
        checkedBags: conservativeCheckedBags(baggageMode),
        loungeAccess,
        wantsToLeave,
        comfortLevel,
        vibeChips,
        tripId: tripId ?? null,
        ...(airport.id ? { airportId: airport.id, iata: airport.iataCode } : { iata: airport.iataCode }),
      };

      const result = await createLayoverSession(payload);
      if (!result.ok) {
        // census-layover L294 (C2) — the SERVER's sentence, for every refusal.
        // "This layover has already departed — set a departure time in the
        // future" is not a reason to try again, and used to be shown as one;
        // `feature_disabled` ("Airport / Layover Mode is not yet enabled") used
        // to be matched against a thrown string that could never contain its
        // code. The server owns the wording, so there is no second copy here.
        setError(errorCopy(result.message, tr('layover.couldNotStartLayoverPleaseTryAgain')));
        return;
      }
      onClose();
      onSessionCreated?.(result.session.id, result.safeReturnSuggested);
      const kept = creationNoteParam(result.constraints); router.push(`/layover/${result.session.id}${kept ? `?constraints=${kept}` : ''}` as any); // the server SAID what it did with the bag answer; a "not sure" it could not store is handed to the dashboard, which shows it as not stored
    } catch (err: unknown) {
      // `createLayoverSession` resolves in every case; this is the belt to that
      // braces, so a future throw cannot leave the button spinning.
      console.warn('[LayoverModeSheet] create threw:', err);
      setError(tr('layover.couldNotStartLayoverPleaseTryAgain'));
    } finally {
      setLoading(false);
    }
  };

  const tzNote = airport
    ? tr('layover.timesAreLocalTo', { iataCode: airport.iataCode, timezone: zoneWords(airport.timezone) })
    : tr('layover.pickAirportFromListSoTimesUse');

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}><ClockRoom sheet />
      <KeyboardSafeScrollView offset={insets.top} style={styles.container}>
        <View style={styles.header}>
          <Pressable onPress={onClose} style={styles.closeBtn} accessibilityLabel={tr('common.close')} hitSlop={8}>
            <X size={22} color={color.mute} />
          </Pressable>
          <Text style={styles.title}>{tr('layover.layoverMode')}</Text>
          <View style={{ width: 38 }} />
        </View>

        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          {/* Airport */}
          <Text style={styles.sectionLabel}>{tr('layover.wheresYourLayover')}</Text>
          <View style={styles.searchWrap}>
            <Plane size={16} color={color.faint} />
            <TextInput
              style={styles.searchInput}
              placeholder={tr('layover.airportCityIataCodeTpeTokyo')}
              placeholderTextColor={color.faint}
              value={query}
              onChangeText={(v) => { setQuery(v); if (airport) setAirport(null); }}
              autoCapitalize="characters"
              autoCorrect={false}
            />
            {searching
              ? <ActivityIndicator size="small" color={color.deep} />
              : airport
                ? <Pressable accessibilityRole="button" accessibilityLabel={tr('layover.clearAirport')} onPress={clearAirport} hitSlop={8}><X size={16} color={color.faint} /></Pressable>
                : null}
          </View>

          {searchProblem && !airport ? (
            <View style={styles.errorBox} testID="layover-airport-search-failed">
              <AlertCircle size={14} color="#C62828" />
              <Text style={styles.errorText}>{searchProblem}</Text>
            </View>
          ) : null}
          {noMatchFor && !airport && results.length === 0 ? (
            <Text style={styles.tzNote} testID="layover-airport-no-match">
              {tr('layover.noAirportsMatchTryCityThreeLetter', { noMatchFor })}
            </Text>
          ) : null}

          {results.length > 0 && !airport && (
            <View style={styles.resultsBox}>
              {results.slice(0, 6).map((ap) => (
                <Pressable key={`${ap.iataCode}-${ap.id ?? 'static'}`} style={styles.resultItem} onPress={() => selectAirport(ap)}>
                  <View style={styles.iataBadge}><Text style={styles.iataBadgeText}>{ap.iataCode}</Text></View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.resultName} numberOfLines={1}>{ap.name}</Text>
                    <Text style={styles.resultCity} numberOfLines={1}>{cityAndCountry(ap.city, ap.country)}</Text>
                  </View>
                  {ap.verified && <BadgeCheck size={15} color={color.deep} />}
                </Pressable>
              ))}
            </View>
          )}

          {airport && (
            <View style={styles.selectedCard}>
              <MapPin size={14} color={color.deep} />
              <Text style={styles.selectedText} numberOfLines={1}>
                {dotted(cityAndCountry(airport.city, airport.country), zoneWords(airport.timezone))}
              </Text>
            </View>
          )}

          {/* Times. They rest while the layover is made: this sheet closes afterwards, and on iOS closing it under an open picker leaves the app without touches. */}
          <Text style={styles.sectionLabel}>{tr('layover.youLand')}</Text>
          <View style={styles.row}>
            <Pressable style={[styles.pickerBtn, { flex: 1.4 }]} disabled={loading} onPress={() => setPickerFor('arrDate')}>
              <CalendarDays size={14} color={arrDate ? color.ink : color.faint} />
              <Text style={[styles.pickerText, !arrDate && styles.pickerPlaceholder]}>{fmtDateLabel(arrDate)}</Text>
            </Pressable>
            <Pressable style={[styles.pickerBtn, { flex: 1 }]} disabled={loading} onPress={() => setPickerFor('arrTime')}>
              <Clock size={14} color={arrTime ? color.ink : color.faint} />
              <Text style={[styles.pickerText, !arrTime && styles.pickerPlaceholder]}>{fmtTimeLabel(arrTime)}</Text>
            </Pressable>
          </View>

          <Text style={styles.sectionLabel}>{tr('layover.yourNextFlightLeaves')}</Text>
          <View style={styles.row}>
            <Pressable style={[styles.pickerBtn, { flex: 1.4 }]} disabled={loading} onPress={() => setPickerFor('depDate')}>
              <CalendarDays size={14} color={depDate ? color.ink : color.faint} />
              <Text style={[styles.pickerText, !depDate && styles.pickerPlaceholder]}>{fmtDateLabel(depDate)}</Text>
            </Pressable>
            <Pressable style={[styles.pickerBtn, { flex: 1 }]} disabled={loading} onPress={() => setPickerFor('depTime')}>
              <Clock size={14} color={depTime ? color.ink : color.faint} />
              <Text style={[styles.pickerText, !depTime && styles.pickerPlaceholder]}>{fmtTimeLabel(depTime)}</Text>
            </Pressable>
          </View>

          <Text style={styles.tzNote}>{tzNote}</Text>

          {preview && (
            <View style={[styles.previewChip, preview.invalid && styles.previewChipBad]}>
              {preview.overnight
                ? <Moon size={13} color={preview.invalid ? '#C62828' : color.onInk} />
                : <Clock size={13} color={preview.invalid ? '#C62828' : color.onInk} />}
              <Text style={[styles.previewText, preview.invalid && styles.previewTextBad]}>{preview.label}</Text>
            </View>
          )}

          {/* Flight type */}
          <Text style={styles.sectionLabel}>{tr('layover.nextFlightIs')}</Text>
          <View style={styles.segmented}>
            {(['domestic', 'international'] as FlightType[]).map((ft) => (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: Boolean(flightType === ft) }}
                key={ft}
                style={[styles.segment, flightType === ft && styles.segmentActive]}
                onPress={() => setFlightType(ft)}
              >
                <Text style={[styles.segmentText, flightType === ft && styles.segmentTextActive]}>
                  {ft === 'domestic' ? tr('layover.domestic') : tr('layover.international')}
                </Text>
              </Pressable>
            ))}
          </View>

          {/* Situation toggles */}
          <Text style={styles.sectionLabel}>{tr('layover.yourSituation')}</Text>
          <View style={styles.toggleCard}>
            {[
              { label: tr('layover.iGoThroughImmigration'), value: immigrationRequired, set: setImmigrationRequired },
              { label: tr('layover.iHaveLoungeAccess'),      value: loungeAccess,        set: setLoungeAccess },
              { label: tr('layover.iWantLeaveAirport'), value: wantsToLeave,      set: setWantsToLeave },
            ].map(({ label, value, set }, i, arr) => (
              <View key={label} style={[styles.toggleRow, i < arr.length - 1 && styles.toggleDivider]}>
                <Text style={styles.toggleLabel}>{label}</Text>
                <Switch
                  accessibilityLabel={label}
                  value={value}
                  onValueChange={set}
                  trackColor={{ true: color.deep, false: color.haze }}
                  thumbColor={Platform.OS === 'android' ? color.paperRaised : undefined}
                />
              </View>
            ))}
          </View>

          {/* Bags — §4 `baggage_mode`. This was a yes/no switch that started at
              "no", so a traveller who did not know was recorded as having no
              bags (census L35). It is a four-way choice that starts at "Not
              sure", and "Not sure" is charged the collect-and-re-check time. */}
          <Text style={styles.sectionLabel}>{tr('layover.yourBags')}</Text>
          <View style={styles.comfortRow} accessibilityRole="radiogroup" accessibilityLabel={tr('layover.yourBags')}>
            {BAGGAGE_MODE_ORDER.map((mode) => (
              <Pressable
                key={mode}
                style={[styles.comfortCard, baggageMode === mode && styles.comfortCardActive]}
                onPress={() => setBaggageMode(mode)}
                accessibilityRole="radio"
                accessibilityState={{ checked: baggageMode === mode, selected: baggageMode === mode }} // `checked` is the state a radio HAS; `selected` alone is not announced as the chosen radio by a screen reader
                accessibilityLabel={tr('layover.bags', { label: BAGGAGE_MODE_COPY[mode].label })}
                testID={`layover-start-baggage-${mode}`}
              >
                <Text style={[styles.comfortLabel, baggageMode === mode && styles.comfortLabelActive]}>{BAGGAGE_MODE_COPY[mode].label}</Text>
                <Text style={styles.comfortDesc}>{BAGGAGE_MODE_COPY[mode].blurb}</Text>
              </Pressable>
            ))}
          </View>

          {/* Comfort */}
          <Text style={styles.sectionLabel}>{tr('layover.comfortLevel')}</Text>
          <View style={styles.comfortRow}>
            {COMFORT_OPTIONS.map((opt) => (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: Boolean(comfortLevel === opt.key) }}
                key={opt.key}
                style={[styles.comfortCard, comfortLevel === opt.key && styles.comfortCardActive]}
                onPress={() => setComfortLevel(opt.key)}
              >
                <Text style={[styles.comfortLabel, comfortLevel === opt.key && styles.comfortLabelActive]}>{opt.label}</Text>
                <Text style={styles.comfortDesc}>{opt.desc}</Text>
              </Pressable>
            ))}
          </View>

          {/* Vibes */}
          <Text style={styles.sectionLabel}>{tr('layover.whatAreYouInto')}</Text>
          <View style={styles.chipRow}>
            {VIBE_OPTIONS.map((v) => (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: Boolean(vibeChips.includes(v.key)) }}
                key={v.key}
                style={[styles.chip, vibeChips.includes(v.key) && styles.chipActive]}
                onPress={() => toggleVibe(v.key)}
              >
                <Text style={[styles.chipText, vibeChips.includes(v.key) && styles.chipTextActive]}>{v.label}</Text>
              </Pressable>
            ))}
          </View>

          {error ? (
            <View style={styles.errorBox}>
              <AlertCircle size={14} color="#C62828" />
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : null}

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tr('layover.startLayover')}
            accessibilityState={{ busy: Boolean(loading) }}
            style={[styles.submitBtn, loading && styles.submitBtnDisabled]}
            onPress={handleCreate}
            disabled={loading}
          >
            {loading
              ? <ActivityIndicator color={color.onInk} />
              : <Text style={styles.submitBtnText}>{tr('layover.startLayover')}</Text>}
          </Pressable>
        </ScrollView>
      </KeyboardSafeScrollView>

      {/* Pickers */}
      <GlobalCalendarPicker
        mode="single"
        visible={pickerFor === 'arrDate'}
        title={tr('layover.arrivalDate')}
        value={arrDate}
        minDate={todayLocalDate(-1)}
        onConfirm={(v) => {
          setArrDate(v);
          if (v && !depDate) setDepDate(v);
          setPickerFor(null);
        }}
        onCancel={() => setPickerFor(null)}
      />
      <GlobalCalendarPicker
        mode="single"
        visible={pickerFor === 'depDate'}
        title={tr('layover.departureDate')}
        value={depDate ?? arrDate}
        minDate={arrDate ?? todayLocalDate(-1)}
        onConfirm={(v) => { setDepDate(v); setPickerFor(null); }}
        onCancel={() => setPickerFor(null)}
      />
      <GlobalTimePicker
        visible={pickerFor === 'arrTime'}
        title={tr('layover.arrivalTime')}
        value={arrTime}
        onChange={(v) => setArrTime(v)}
        onClose={() => setPickerFor(null)}
      />
      <GlobalTimePicker
        visible={pickerFor === 'depTime'}
        title={tr('layover.departureTime')}
        value={depTime}
        onChange={(v) => setDepTime(v)}
        onClose={() => setPickerFor(null)}
      />
    </Modal>
  );
}

const styles = StyleSheet.create({
  container:    { flex: 1, backgroundColor: color.paper },
  header:       { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: space.lg, paddingVertical: space.md, borderBottomWidth: 1, borderBottomColor: color.haze },
  closeBtn:     { padding: space.xs },
  title:        { ...t.heading, color: color.ink },
  body:         { padding: space.lg, paddingBottom: 48 },
  sectionLabel: { ...t.stamp, color: color.mute, textTransform: 'uppercase', marginTop: space.xl, marginBottom: space.sm },

  searchWrap:   { flexDirection: 'row', alignItems: 'center', gap: space.sm, backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: 2 },
  searchInput:  { flex: 1, ...t.body, lineHeight: undefined, minHeight: 46, color: color.ink, paddingVertical: space.md },
  resultsBox:   { backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, marginTop: space.xs, overflow: 'hidden' },
  resultItem:   { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md, borderBottomWidth: 1, borderBottomColor: color.haze },
  // QA round 2, bug 15b: a solid color.ink fill is this sheet's SELECTED state
  // (see segmentActive / chipActive below), so an unselected search result read
  // as already-picked. Outlined until it is actually chosen.
  iataBadge:    { backgroundColor: color.paper, borderWidth: 1, borderColor: color.haze, borderRadius: radius.sm, paddingHorizontal: 8, paddingVertical: 4, minWidth: 46, alignItems: 'center' },
  iataBadgeText:{ ...t.stamp, color: color.ink },
  resultName:   { ...t.bodyStrong, color: color.ink },
  resultCity:   { ...t.small, color: color.mute },
  selectedCard: { flexDirection: 'row', alignItems: 'center', gap: space.sm, backgroundColor: 'rgba(10,61,74,0.08)', borderRadius: radius.md, padding: space.md, marginTop: space.sm },
  selectedText: { ...t.small, color: color.deep, flex: 1 },

  row:          { flexDirection: 'row', gap: space.sm },
  pickerBtn:    { flexDirection: 'row', alignItems: 'center', gap: space.sm, backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: space.md },
  pickerText:   { ...t.body, color: color.ink, flexShrink: 1 },
  pickerPlaceholder: { color: color.faint },
  tzNote:       { ...t.small, color: color.faint, marginTop: space.sm },

  previewChip:  { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', backgroundColor: color.deep, borderRadius: radius.pill ?? 999, paddingHorizontal: space.md, paddingVertical: 6, marginTop: space.md },
  previewChipBad: { backgroundColor: '#FDECEA' },
  previewText:  { ...t.small, color: color.onInk, fontWeight: '600', flexShrink: 1 },
  previewTextBad: { color: '#C62828' },

  segmented:    { flexDirection: 'row', gap: space.sm },
  segment:      { flex: 1, paddingHorizontal: space.xs, paddingVertical: space.md, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, alignItems: 'center', backgroundColor: color.paperRaised },
  segmentActive: { backgroundColor: color.ink, borderColor: color.ink },
  segmentText:  { ...t.bodyStrong, textAlign: 'center', color: color.mute },
  segmentTextActive: { color: color.onInk },

  toggleCard:   { backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, paddingHorizontal: space.md },
  toggleRow:    { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: space.md },
  toggleDivider:{ borderBottomWidth: 1, borderBottomColor: color.haze },
  toggleLabel:  { ...t.body, color: color.ink, flex: 1, paddingEnd: space.md },

  comfortRow:   { gap: space.sm },
  comfortCard:  { borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, padding: space.md, backgroundColor: color.paperRaised },
  comfortCardActive: { borderColor: color.deep, backgroundColor: 'rgba(10,61,74,0.08)' },
  comfortLabel: { ...t.bodyStrong, color: color.ink },
  comfortLabelActive: { color: color.deep },
  comfortDesc:  { ...t.small, color: color.mute, marginTop: 2 },

  chipRow:      { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip:         { borderWidth: 1, borderColor: color.haze, borderRadius: 999, paddingHorizontal: space.md, paddingVertical: 8, backgroundColor: color.paperRaised },
  chipActive:   { backgroundColor: color.ink, borderColor: color.ink },
  chipText:     { ...t.small, color: color.mute },
  chipTextActive: { color: color.onInk },

  errorBox:     { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, backgroundColor: '#FDECEA', borderRadius: radius.md, padding: space.md, marginTop: space.lg },
  errorText:    { ...t.small, color: '#C62828', flex: 1, fontWeight: '500' },

  submitBtn:    { backgroundColor: color.signal, borderRadius: radius.lg, paddingVertical: space.lg, alignItems: 'center', marginTop: space.xl },
  submitBtnDisabled: { opacity: 0.6 },
  submitBtnText: { ...t.bodyStrong, color: color.onInk, fontSize: 16 },
});
