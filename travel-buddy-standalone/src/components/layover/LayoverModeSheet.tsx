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
  View, Text, ScrollView, Pressable,
  TextInput, StyleSheet, ActivityIndicator,
} from 'react-native'; import { Modal } from '../ui/Modal.tsx'; import { ClockRoom } from '../ui/ClockRoom.tsx';
import { useRouter } from 'expo-router';
import {
  X, Plane, Clock, AlertCircle, CalendarDays, Moon, BadgeCheck, Circle, CircleDot,
  Landmark, ShoppingBag, Sofa, Users, UtensilsCrossed, type LucideIcon,
} from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { GlobalTimePicker } from '../selectors/GlobalTimePicker.tsx';
import { GlobalCalendarPicker } from '../selectors/GlobalCalendarPicker.tsx';
import { icon } from '../../theme/tokens.ts'; import { webState } from '../../lib/spokenOnWeb.ts';
import { brand, corner, displayText, voice } from '../../theme/brand.ts';
import { SettingsSwitch } from '../settings/SettingsUI.tsx'; import { choice, DANGER, DANGER_GROUND, field, SheetHead } from '../ui/formKit.tsx'; import { lay, press } from './layoverKit.tsx';
import { KeyboardSafeScrollView } from '../ui/KeyboardSafeView.tsx'; import { BAGGAGE_MODE_COPY, BAGGAGE_MODE_ORDER, conservativeCheckedBags, creationNoteParam } from './layoverConstraintFacts.ts'; import { errorCopy } from '../../lib/errorCopy.ts';
import {
  createLayoverSession,
  searchAirports,
  type AirportProfile,
  type CreateSessionPayload,
  type FlightType,
  type ComfortLevel, type BaggageMode,
} from '../../services/layover.ts';

interface Props {
  visible: boolean;
  onClose: () => void;
  /** Optional — the sheet always routes to the layover dashboard itself. */
  onSessionCreated?: (sessionId: string, safeReturnSuggested: boolean) => void;
  tripId?: string | null;
  initialCity?: string | null;
}

const VIBE_OPTIONS: Array<{ key: string; label: string; icon: LucideIcon }> = [
  { key: 'food',        label: 'Food', icon: UtensilsCrossed },
  { key: 'nightlife',   label: 'Nightlife', icon: Moon },
  { key: 'shopping',    label: 'Shopping', icon: ShoppingBag },
  { key: 'culture',     label: 'Culture', icon: Landmark },
  { key: 'rest',        label: 'Rest', icon: Sofa },
  { key: 'meetups',     label: 'Meetups', icon: Users },
];

const COMFORT_OPTIONS: Array<{ key: ComfortLevel; label: string; desc: string }> = [
  { key: 'safe_only',   label: 'Play it safe', desc: 'Airport-only or right next door' },
  { key: 'moderate',    label: 'Balanced',     desc: 'Out and about with generous buffers' },
  { key: 'adventurous', label: 'Adventurous',  desc: 'Squeeze the most out of your time' },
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
  if (!date) return 'Date';
  const d = parseWall(date, '12:00');
  return d ? d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) : date;
}

function fmtTimeLabel(time: string | null): string {
  if (!time) return 'Time';
  const d = parseWall(todayLocalDate(), time);
  return d ? d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : time;
}

export function LayoverModeSheet({ visible, onClose, onSessionCreated, tripId, initialCity }: Props) {
  const router = useRouter();
  const insets = useSafeAreaInsets();

  // Airport
  const [query, setQuery]             = useState(initialCity ?? '');
  const [results, setResults]         = useState<AirportProfile[]>([]);
  const [airport, setAirport]         = useState<AirportProfile | null>(null);
  const [searching, setSearching]     = useState(false); const [typing, setTyping] = useState(false);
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
        setSearchProblem(errorCopy(found.message, 'Airports could not be searched right now. Please try again.'));
      } else if (!found.featureEnabled) {
        setResults([]);
        setSearchProblem('Layover Mode is not yet enabled. Check back soon!');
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
    setQuery(`${ap.iataCode}, ${ap.name}`);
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
    if (minutes <= 0) return { minutes, label: 'Departure must be after arrival', invalid: true, overnight: false };
    if (minutes > 48 * 60) return { minutes, label: 'Layovers longer than 48h aren’t supported', invalid: true, overnight: false };
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    const overnight = arrDate !== depDate;
    return {
      minutes,
      invalid: false,
      overnight,
      label: `${h}h${m > 0 ? ` ${m}m` : ''} on the ground${overnight ? ' · overnight' : ''}`,
    };
  }, [arrDate, arrTime, depDate, depTime]);

  const toggleVibe = (key: string) =>
    setVibeChips((prev) => prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]);

  const handleCreate = async () => {
    setError(null);
    if (!airport) {
      setError('Pick your airport from the search results. We need its timezone to get your times right.');
      return;
    }
    if (!arrDate || !arrTime || !depDate || !depTime) {
      setError('Pick the date and time for both arrival and departure.');
      return;
    }
    if (!preview || preview.invalid) {
      setError(preview?.label ?? 'Check your times.');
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
        setError(errorCopy(result.message, 'Could not start your layover. Please try again.'));
        return;
      }
      onClose();
      onSessionCreated?.(result.session.id, result.safeReturnSuggested);
      const kept = creationNoteParam(result.constraints); router.push(`/layover/${result.session.id}${kept ? `?constraints=${kept}` : ''}` as any); // the server SAID what it did with the bag answer; a "not sure" it could not store is handed to the dashboard, which shows it as not stored
    } catch (err: unknown) {
      // `createLayoverSession` resolves in every case; this is the belt to that
      // braces, so a future throw cannot leave the button spinning.
      console.warn('[LayoverModeSheet] create threw:', err);
      setError('Could not start your layover. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const tzNote = airport
    ? `Times are local to ${airport.iataCode} (${zoneWords(airport.timezone)})`
    : 'Pick an airport from the list so times use its local timezone';

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}><ClockRoom sheet />
      <KeyboardSafeScrollView offset={insets.top} style={styles.container}>
        <View style={styles.header}><SheetHead title="Layover Mode" onClose={onClose} /></View>

        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          {/* Airport */}
          <Text style={styles.sectionLabel}>Where's your layover?</Text>
          <View style={[styles.searchWrap, typing && field.on]}>
            <Plane size={22} strokeWidth={2.2} color={brand.ink} />
            <TextInput
              style={styles.searchInput}
              placeholder="Airport, city or code" accessibilityLabel="Airport, city or IATA code"
              placeholderTextColor={brand.secondary}
              value={query} onFocus={() => setTyping(true)} onBlur={() => setTyping(false)}
              onChangeText={(v) => { setQuery(v); if (airport) setAirport(null); }}
              autoCapitalize="characters"
              autoCorrect={false}
            />
            {searching
              ? <ActivityIndicator accessible accessibilityLabel="Searching airports" size="small" color={brand.ink} />
              : airport
                ? <Pressable accessibilityRole="button" accessibilityLabel="Clear airport" onPress={clearAirport} hitSlop={{ top: 10, right: 14, bottom: 10, left: 8 }} style={press(field.clear)}><X size={17} strokeWidth={2.4} color={brand.ink} /></Pressable>
                : null}
          </View>

          {searchProblem && !airport ? (
            <View style={styles.errorBox} testID="layover-airport-search-failed">
              <AlertCircle size={22} strokeWidth={2.3} color={DANGER} />
              <Text style={styles.errorText}>{searchProblem}</Text>
            </View>
          ) : null}
          {noMatchFor && !airport && results.length === 0 ? (
            <Text style={styles.tzNote} testID="layover-airport-no-match">
              No airports match &ldquo;{noMatchFor}&rdquo;. Try the city or the three-letter code.
            </Text>
          ) : null}

          {results.length > 0 && !airport && (
            <View style={styles.resultsBox}>
              {results.slice(0, 6).map((ap) => (
                <Pressable accessibilityRole="button" key={`${ap.iataCode}-${ap.id ?? 'static'}`} style={press(styles.resultItem)} onPress={() => selectAirport(ap)}>
                  <Text style={styles.iata}>{ap.iataCode}</Text>
                  <View style={styles.words}>
                    <Text style={lay.lead} numberOfLines={2}>{ap.name}</Text>
                    <Text style={lay.quiet} numberOfLines={1}>{ap.city}, {ap.country}</Text>
                  </View>
                  {ap.verified && <BadgeCheck size={22} strokeWidth={2.2} color={brand.ink} />}
                </Pressable>
              ))}
            </View>
          )}

          {airport && (
            <View style={styles.selectedCard}>
              <Text style={styles.code} maxFontSizeMultiplier={1.4}>{airport.iataCode}</Text>
              <Text style={styles.selectedText} numberOfLines={3}>
                {airport.city}, {airport.country} · {zoneWords(airport.timezone)}
              </Text>
            </View>
          )}

          {/* Times. They rest while the layover is made: this sheet closes afterwards, and on iOS closing it under an open picker leaves the app without touches. */}
          <Text style={styles.sectionLabel}>You land</Text>
          <View style={styles.row}>
            <Pressable accessibilityRole="button" accessibilityLabel={`Landing date: ${arrDate ? fmtDateLabel(arrDate) : 'not chosen'}`} style={press(styles.pickerBtn, styles.day)} disabled={loading} onPress={() => setPickerFor('arrDate')}>
              <CalendarDays size={21} strokeWidth={2.2} color={brand.ink} style={styles.pickerIcon} />
              <Text style={[styles.pickerText, !arrDate && styles.pickerPlaceholder]}>{fmtDateLabel(arrDate)}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel={`Landing time: ${arrTime ? fmtTimeLabel(arrTime) : 'not chosen'}`} style={press(styles.pickerBtn, styles.hour)} disabled={loading} onPress={() => setPickerFor('arrTime')}>
              <Clock size={21} strokeWidth={2.2} color={brand.ink} style={styles.pickerIcon} />
              <Text style={[styles.pickerText, !arrTime && styles.pickerPlaceholder]}>{fmtTimeLabel(arrTime)}</Text>
            </Pressable>
          </View>

          <Text style={styles.sectionLabel}>Your next flight leaves</Text>
          <View style={styles.row}>
            <Pressable accessibilityRole="button" accessibilityLabel={`Date of your next flight: ${depDate ? fmtDateLabel(depDate) : 'not chosen'}`} style={press(styles.pickerBtn, styles.day)} disabled={loading} onPress={() => setPickerFor('depDate')}>
              <CalendarDays size={21} strokeWidth={2.2} color={brand.ink} style={styles.pickerIcon} />
              <Text style={[styles.pickerText, !depDate && styles.pickerPlaceholder]}>{fmtDateLabel(depDate)}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel={`Time of your next flight: ${depTime ? fmtTimeLabel(depTime) : 'not chosen'}`} style={press(styles.pickerBtn, styles.hour)} disabled={loading} onPress={() => setPickerFor('depTime')}>
              <Clock size={21} strokeWidth={2.2} color={brand.ink} style={styles.pickerIcon} />
              <Text style={[styles.pickerText, !depTime && styles.pickerPlaceholder]}>{fmtTimeLabel(depTime)}</Text>
            </Pressable>
          </View>

          <Text style={styles.tzNote}>{tzNote}</Text>

          {preview && (
            <View style={[styles.previewChip, preview.invalid && styles.previewChipBad]}>
              {preview.overnight
                ? <Moon size={26} strokeWidth={2.2} color={preview.invalid ? DANGER : brand.accent} />
                : <Clock size={26} strokeWidth={2.2} color={preview.invalid ? DANGER : brand.accent} />}
              <Text style={[styles.previewText, preview.invalid && styles.previewTextBad]}>{preview.label}</Text>
            </View>
          )}

          {/* Flight type */}
          <Text style={styles.sectionLabel}>Next flight is</Text>
          <View style={styles.segmented}>
            {(['domestic', 'international'] as FlightType[]).map((ft) => (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: Boolean(flightType === ft) }} {...webState({ selected: Boolean(flightType === ft) })}
                key={ft}
                style={press(choice.chip, styles.segment, flightType === ft && choice.on)}
                onPress={() => setFlightType(ft)}
              >
                <Text style={[choice.text, flightType === ft && choice.textOn]}>
                  {ft === 'domestic' ? 'Domestic' : 'International'}
                </Text>
              </Pressable>
            ))}
          </View>

          {/* Situation toggles */}
          <Text style={styles.sectionLabel}>Your situation</Text>
          <View style={styles.toggleCard}>
            {[
              { label: 'I go through immigration', value: immigrationRequired, set: setImmigrationRequired },
              { label: 'I have lounge access',      value: loungeAccess,        set: setLoungeAccess },
              { label: 'I want to leave the airport', value: wantsToLeave,      set: setWantsToLeave },
            ].map(({ label, value, set }, i, arr) => (
              <View key={label} style={[styles.toggleRow, i < arr.length - 1 && styles.toggleDivider]}>
                <Text style={styles.toggleLabel}>{label}</Text>
                <SettingsSwitch
                  accessibilityLabel={label}
                  value={value}
                  onValueChange={set}
                />
              </View>
            ))}
          </View>

          {/* Bags — §4 `baggage_mode`. This was a yes/no switch that started at
              "no", so a traveller who did not know was recorded as having no
              bags (census L35). It is a four-way choice that starts at "Not
              sure", and "Not sure" is charged the collect-and-re-check time. */}
          <Text style={styles.sectionLabel}>Your bags</Text>
          <View style={styles.comfortRow} accessibilityRole="radiogroup" accessibilityLabel="Your bags">
            {BAGGAGE_MODE_ORDER.map((mode) => (
              <Pressable
                key={mode}
                style={press(choice.tile, styles.option, baggageMode === mode && choice.on)}
                onPress={() => setBaggageMode(mode)}
                accessibilityRole="radio"
                accessibilityState={{ checked: baggageMode === mode, selected: baggageMode === mode }} {...webState({ checked: baggageMode === mode }, 'radio')} // `checked` is the state a radio HAS; `selected` alone is not announced as the chosen radio by a screen reader
                accessibilityLabel={`Bags: ${BAGGAGE_MODE_COPY[mode].label}`} accessibilityHint={BAGGAGE_MODE_COPY[mode].blurb}
                testID={`layover-start-baggage-${mode}`}
              >
                {baggageMode === mode ? <CircleDot size={22} strokeWidth={2.4} color={brand.paper} style={styles.mark} /> : <Circle size={22} strokeWidth={2} color="#85858D" style={styles.mark} />}
                <View style={styles.words}>
                  <Text style={[lay.lead, baggageMode === mode && choice.textOn]}>{BAGGAGE_MODE_COPY[mode].label}</Text>
                  <Text style={[lay.quiet, baggageMode === mode && choice.smallOn]}>{BAGGAGE_MODE_COPY[mode].blurb}</Text>
                </View>
              </Pressable>
            ))}
          </View>

          {/* Comfort */}
          <Text style={styles.sectionLabel}>Comfort level</Text>
          <View style={styles.comfortRow}>
            {COMFORT_OPTIONS.map((opt) => (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: Boolean(comfortLevel === opt.key) }} {...webState({ selected: Boolean(comfortLevel === opt.key) })}
                key={opt.key}
                style={press(choice.tile, styles.option, comfortLevel === opt.key && choice.on)}
                onPress={() => setComfortLevel(opt.key)}
              >
                {comfortLevel === opt.key ? <CircleDot size={22} strokeWidth={2.4} color={brand.paper} style={styles.mark} /> : <Circle size={22} strokeWidth={2} color="#85858D" style={styles.mark} />}
                <View style={styles.words}>
                  <Text style={[lay.lead, comfortLevel === opt.key && choice.textOn]}>{opt.label}</Text>
                  <Text style={[lay.quiet, comfortLevel === opt.key && choice.smallOn]}>{opt.desc}</Text>
                </View>
              </Pressable>
            ))}
          </View>

          {/* Vibes */}
          <Text style={styles.sectionLabel}>What are you into?</Text>
          <View style={styles.chipRow}>
            {VIBE_OPTIONS.map((v) => (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: Boolean(vibeChips.includes(v.key)) }} {...webState({ selected: Boolean(vibeChips.includes(v.key)) })}
                key={v.key}
                style={press(choice.chip, vibeChips.includes(v.key) && choice.on)}
                onPress={() => toggleVibe(v.key)}
              >
                <v.icon size={19} strokeWidth={2.2} color={vibeChips.includes(v.key) ? brand.paper : brand.ink} />
                <Text style={[choice.text, vibeChips.includes(v.key) && choice.textOn]}>{v.label}</Text>
              </Pressable>
            ))}
          </View>

          {error ? (
            <View style={styles.errorBox}>
              <AlertCircle size={22} strokeWidth={2.3} color={DANGER} />
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : null}

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Start layover"
            accessibilityState={{ busy: Boolean(loading) }}
            style={press(lay.main, styles.submitBtn, loading && styles.submitBtnDisabled)}
            onPress={handleCreate}
            disabled={loading}
          >
            {loading
              ? <ActivityIndicator color={brand.ink} />
              : <Text style={lay.mainText}>Start layover</Text>}
          </Pressable>
        </ScrollView>
      </KeyboardSafeScrollView>

      {/* Pickers */}
      <GlobalCalendarPicker
        mode="single"
        visible={pickerFor === 'arrDate'}
        title="Arrival date"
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
        title="Departure date"
        value={depDate ?? arrDate}
        minDate={arrDate ?? todayLocalDate(-1)}
        onConfirm={(v) => { setDepDate(v); setPickerFor(null); }}
        onCancel={() => setPickerFor(null)}
      />
      <GlobalTimePicker
        visible={pickerFor === 'arrTime'}
        title="Arrival time"
        value={arrTime}
        onChange={(v) => setArrTime(v)}
        onClose={() => setPickerFor(null)}
      />
      <GlobalTimePicker
        visible={pickerFor === 'depTime'}
        title="Departure time"
        value={depTime}
        onChange={(v) => setDepTime(v)}
        onClose={() => setPickerFor(null)}
      />
    </Modal>
  );
}

const styles = StyleSheet.create({
  container:    { flex: 1, backgroundColor: brand.paper },
  header:       { paddingTop: 18 },
  body:         { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 6, paddingBottom: 56 },
  sectionLabel: { ...voice.card, color: brand.ink, marginTop: 34, marginBottom: 13 },
  words:        { flex: 1, minWidth: 0, gap: 2 },

  searchWrap:   { ...field.box, ...field.row, minHeight: 60, borderRadius: 20, paddingVertical: 4 },
  searchInput:  { flex: 1, minWidth: 0, minHeight: 48, ...field.typed, fontSize: 17, fontWeight: '600' },
  resultsBox:   { marginTop: 8 },
  // An airport that is found is not chosen yet: plain on the page. The chosen one is the ink ticket below.
  resultItem:   { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 72, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: brand.line },
  iata:         { ...displayText(26), color: brand.ink, minWidth: 62 },
  selectedCard: { ...lay.ink, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 18, rowGap: 6, marginTop: 12, borderRadius: corner.card },
  code:         { ...displayText(58), color: brand.paper },
  selectedText: { ...lay.lead, color: brand.paper, flexGrow: 1, flexShrink: 1, flexBasis: 130 },

  row:          { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  day:          { flexGrow: 1.3, flexBasis: 160 }, // side by side from 360 points on; on a smaller phone, or in large print, one under the other and never broken in two
  hour:         { flexGrow: 1, flexBasis: 143 }, pickerIcon: { flexShrink: 0 },
  pickerBtn:    { flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 64, backgroundColor: brand.soft, borderRadius: 20, paddingHorizontal: 14, paddingVertical: 13 },
  pickerText:   { ...lay.title, fontSize: 18, lineHeight: 24, flex: undefined, flexShrink: 1, fontVariant: ['tabular-nums'] },
  pickerPlaceholder: { color: brand.secondary, fontWeight: '700' },
  tzNote:       { ...lay.quiet, marginTop: 11 },

  // How long one is on the ground is what all of this is about.
  previewChip:  { flexDirection: 'row', alignItems: 'center', gap: 14, backgroundColor: brand.ink, borderRadius: corner.card, paddingHorizontal: 20, paddingVertical: 19, marginTop: 18 },
  previewChipBad: { backgroundColor: DANGER_GROUND },
  previewText:  { ...voice.section, color: brand.paper, flex: 1, fontVariant: ['tabular-nums'] },
  previewTextBad: { ...lay.lead, color: DANGER },

  segmented:    { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  segment:      { flexGrow: 1, minHeight: 56, borderRadius: 28 },

  toggleCard:   { backgroundColor: brand.soft, borderRadius: corner.card, paddingHorizontal: 20, paddingVertical: 6 },
  toggleRow:    { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 16, minHeight: 64, paddingVertical: 12 },
  toggleDivider:{ borderBottomWidth: 1, borderBottomColor: '#DFE0E5' },
  toggleLabel:  { ...lay.lead, flex: 1 },

  comfortRow:   { gap: 10 },
  option:       { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'flex-start', gap: 13, borderRadius: 24, paddingHorizontal: 18, paddingVertical: 16 },
  mark:         { marginTop: 1, width: icon.s22, flexShrink: 0 },

  chipRow:      { flexDirection: 'row', flexWrap: 'wrap', gap: 9 },

  errorBox:     { flexDirection: 'row', alignItems: 'flex-start', gap: 12, backgroundColor: DANGER_GROUND, borderRadius: 20, padding: 16, marginTop: 20 },
  errorText:    { ...lay.lead, color: DANGER, flex: 1 },

  submitBtn:    { marginTop: 30, minHeight: 62, borderRadius: 31 },
  submitBtnDisabled: { opacity: 0.6 },
});
