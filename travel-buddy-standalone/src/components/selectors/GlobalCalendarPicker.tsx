/**
 * GlobalCalendarPicker — app-wide date / date-range picker.
 *
 * Renders as a bottom-sheet modal with a full month grid.
 * Replaces native DateTimePicker for date fields across the app.
 *
 * Modes:
 *   "single"  — pick one date
 *   "range"   — pick start + end date
 *
 * Props:
 *   visible        — control sheet visibility
 *   mode           — "single" | "range"
 *   value          — ISO string (single) or { start, end } (range)
 *   minDate        — ISO string; earlier dates are disabled
 *   maxDate        — ISO string; later dates are disabled
 *   allowPast      — if false (default for future events), past dates greyed
 *   onConfirm      — called with ISO value on confirm
 *   onCancel       — called on cancel/backdrop press
 */
import React, { useState, useEffect } from 'react'; import { useKeyboardAway } from '../../hooks/useKeyboardAway.ts';
import {
  View, Text, Pressable, ScrollView, StyleSheet, useWindowDimensions,
} from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import { ChevronLeft, ChevronRight } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { space, radius, avatar, dot, maxTextScale } from '../../theme/tokens.ts';
import { brand, corner, displayText } from '../../theme/brand.ts';
import { SheetHead, choice, field, sheet } from '../ui/formKit.tsx';
import { TicketTear } from '../ui/Ticket.tsx';
import {
  toMidnight, isSameDay, isBeforeDay, isAfterDay, isBetweenDays,
  toISODate, fromISODate, formatDisplayDate, formatISODay,
  monthName,
} from '../../lib/dateTime/formatters.ts';

const DAY_LABELS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

type SingleValue = string | null;
type RangeValue = { start: string | null; end: string | null };

export type CalendarValue = SingleValue | RangeValue;

interface SingleProps {
  mode: 'single';
  value?: SingleValue;
  onConfirm: (value: SingleValue) => void;
}
interface RangeProps {
  mode: 'range';
  value?: RangeValue;
  onConfirm: (value: RangeValue) => void;
}

type Props = (SingleProps | RangeProps) & {
  visible: boolean;
  minDate?: string;
  maxDate?: string;
  allowPast?: boolean;
  /** ISO dates ("YYYY-MM-DD") that cannot be selected (e.g. buddy blocked/vacation days). */
  disabledDates?: string[];
  /** Optional note shown under the grid when disabledDates is non-empty. */
  disabledDatesNote?: string;
  onCancel: () => void;
  title?: string;
};

/** Build a 6-row × 7-col grid of Date | null for the given year/month */
function buildGrid(year: number, month: number): (Date | null)[][] {
  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells: (Date | null)[] = [];
  for (let i = 0; i < firstDay; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(new Date(year, month, d));
  while (cells.length % 7 !== 0) cells.push(null);
  const rows: (Date | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) rows.push(cells.slice(i, i + 7));
  return rows;
}

export function GlobalCalendarPicker(props: Props) {
  'use no memo'; const { visible, mode, minDate, maxDate, allowPast = false, disabledDates, disabledDatesNote, onCancel, title } = props;
  const disabledSet = React.useMemo(() => new Set(disabledDates ?? []), [disabledDates]);
  const insets = useSafeAreaInsets(), { width } = useWindowDimensions();
  const today = toMidnight(new Date());

  const [viewYear, setViewYear] = useState(today.getFullYear());
  const [viewMonth, setViewMonth] = useState(today.getMonth());

  // Local selection state
  const [singleSel, setSingleSel] = useState<Date | null>(null);
  const [rangeStart, setRangeStart] = useState<Date | null>(null);
  const [rangeEnd, setRangeEnd] = useState<Date | null>(null);
  const [selectingEnd, setSelectingEnd] = useState(false);

  const shown = useKeyboardAway(visible); // Sync from props.value when sheet opens
  useEffect(() => {
    if (!visible) return;
    if (mode === 'single') {
      const v = (props as SingleProps).value;
      const parsed = v ? fromISODate(v) : null;
      setSingleSel(parsed);
      if (parsed) { setViewYear(parsed.getFullYear()); setViewMonth(parsed.getMonth()); }
      else { setViewYear(today.getFullYear()); setViewMonth(today.getMonth()); }
    } else {
      const v = (props as RangeProps).value;
      const s = v?.start ? fromISODate(v.start) : null;
      const e = v?.end ? fromISODate(v.end) : null;
      setRangeStart(s);
      setRangeEnd(e);
      setSelectingEnd(false);
      if (s) { setViewYear(s.getFullYear()); setViewMonth(s.getMonth()); }
      else { setViewYear(today.getFullYear()); setViewMonth(today.getMonth()); }
    }
  }, [visible]);

  const minD = minDate ? fromISODate(minDate) : null;
  const maxD = maxDate ? fromISODate(maxDate) : null;

  function isDisabled(d: Date): boolean {
    if (!allowPast && isBeforeDay(d, today)) return true;
    if (minD && isBeforeDay(d, minD)) return true;
    if (maxD && isAfterDay(d, maxD)) return true;
    if (disabledSet.size > 0 && disabledSet.has(toISODate(d))) return true;
    return false;
  }

  function isBlockedDate(d: Date): boolean {
    return disabledSet.size > 0 && disabledSet.has(toISODate(d));
  }

  function prevMonth() {
    if (viewMonth === 0) { setViewYear((y) => y - 1); setViewMonth(11); }
    else setViewMonth((m) => m - 1);
  }
  function nextMonth() {
    if (viewMonth === 11) { setViewYear((y) => y + 1); setViewMonth(0); }
    else setViewMonth((m) => m + 1);
  }

  function handleDayPress(d: Date) {
    if (isDisabled(d)) return;
    if (mode === 'single') {
      setSingleSel(d);
    } else {
      if (!selectingEnd || !rangeStart) {
        setRangeStart(d);
        setRangeEnd(null);
        setSelectingEnd(true);
      } else {
        if (isBeforeDay(d, rangeStart)) {
          setRangeStart(d);
          setRangeEnd(rangeStart);
        } else {
          setRangeEnd(d);
        }
        setSelectingEnd(false);
      }
    }
  }

  function handleToday() {
    if (isDisabled(today)) return;
    setViewYear(today.getFullYear());
    setViewMonth(today.getMonth());
    if (mode === 'single') setSingleSel(today);
    else {
      setRangeStart(today);
      setRangeEnd(null);
      setSelectingEnd(true);
    }
  }

  function handleConfirm() {
    if (!canConfirm) return;
    if (mode === 'single') {
      (props as SingleProps).onConfirm(singleSel ? toISODate(singleSel) : null);
    } else {
      (props as RangeProps).onConfirm({
        start: rangeStart ? toISODate(rangeStart) : null,
        end: rangeEnd ? toISODate(rangeEnd) : null,
      });
    }
  }

  function handleClear() {
    if (mode === 'single') {
      setSingleSel(null);
      (props as SingleProps).onConfirm(null);
    } else {
      setRangeStart(null);
      setRangeEnd(null);
      setSelectingEnd(false);
      (props as RangeProps).onConfirm({ start: null, end: null });
    }
  }

  // Calendar grid
  const rows = buildGrid(viewYear, viewMonth);

  function dayStyle(d: Date | null) {
    if (!d) return null;
    const disabled = isDisabled(d);
    const blocked = isBlockedDate(d);
    const todayDay = isSameDay(d, today);

    if (mode === 'single') {
      const selected = singleSel && isSameDay(d, singleSel);
      return { disabled, blocked, today: todayDay, selected: !!selected, inRange: false, rangeStart: false, rangeEnd: false };
    } else {
      const isStart = rangeStart && isSameDay(d, rangeStart);
      const isEnd = rangeEnd && isSameDay(d, rangeEnd);
      const inRange = !!(rangeStart && rangeEnd && isBetweenDays(d, rangeStart, rangeEnd));
      return { disabled, blocked, today: todayDay, selected: !!(isStart || isEnd), inRange, rangeStart: !!isStart, rangeEnd: !!isEnd };
    }
  }

  // Availability can change after a date was selected or supplied by the caller.
  const canConfirm = mode === 'single'
    ? !!singleSel && !isDisabled(singleSel)
    : !!rangeStart && !isDisabled(rangeStart) && (!rangeEnd || !isDisabled(rangeEnd));

  // One size for all twelve months: the longest name, its year and the two buttons share the line.
  const monthSize = Math.max(22, Math.min(36, Math.floor((Math.min(width, 560) - 200) / 5.4)));

  return (
    <Modal visible={shown} transparent animationType="slide" onRequestClose={onCancel} statusBarTranslucent>
      <View style={sheet.room}>
        <Pressable accessible={false} style={sheet.shade} onPress={onCancel} />
        <View accessibilityViewIsModal onAccessibilityEscape={onCancel} style={[sheet.body, s.sheet, { paddingBottom: insets.bottom + 16 }]}>
          <SheetHead title={title ?? (mode === 'range' ? 'Select Dates' : 'Select Date')} onClose={onCancel} closeLabel="Close calendar" />

          <ScrollView style={s.scroll} contentContainerStyle={s.inside} showsVerticalScrollIndicator={false}>
            {/* What is chosen so far, read back in large print */}
            {mode === 'range' ? (
              <View style={s.ticket} accessibilityLiveRegion="polite">
                <Chosen label="From" day={rangeStart} waiting="Pick a start date" />
                <TicketTear vertical ground={brand.paper} line={brand.inkLine} />
                <Chosen label="To" day={rangeEnd} waiting={selectingEnd ? 'Pick an end date' : 'Open'} />
              </View>
            ) : (
              <View style={s.ticket} accessibilityLiveRegion="polite">
                <Chosen label="Date" day={singleSel} waiting="No date selected" />
              </View>
            )}

            <View style={s.monthNav}>
              <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={[s.monthLabel, displayText(monthSize)]} maxFontSizeMultiplier={maxTextScale.tight}>
                {monthName(viewMonth)} <Text style={s.year}>{viewYear}</Text>
              </Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Previous month" onPress={prevMonth} hitSlop={4} style={({ pressed }) => [s.navBtn, pressed && choice.pressed]}>
                <ChevronLeft size={22} color={brand.ink} strokeWidth={2.4} />
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel="Next month" onPress={nextMonth} hitSlop={4} style={({ pressed }) => [s.navBtn, pressed && choice.pressed]}>
                <ChevronRight size={22} color={brand.ink} strokeWidth={2.4} />
              </Pressable>
            </View>

            <View style={s.dayLabels}>
              {DAY_LABELS.map((l) => (
                <Text key={l} style={s.dayLabel} maxFontSizeMultiplier={maxTextScale.tight}>{l}</Text>
              ))}
            </View>

            {rows.map((row, ri) => (
              <View key={ri} style={s.row}>
                {row.map((d, ci) => {
                  if (!d) return <View key={ci} style={s.cell} />;
                  const ds = dayStyle(d);
                  if (!ds) return <View key={ci} style={s.cell} />;
                  // The range is one band of ink: it starts and ends in the middle of its two orange days, and is round
                  // where a week or the month breaks it.
                  const band = ds.inRange && !(ds.rangeStart && ds.rangeEnd);
                  const between = ds.inRange && !ds.selected;
                  return (
                    <Pressable
                      key={ci}
                      style={({ pressed }) => [s.cell, pressed && s.cellPressed]}
                      onPress={() => handleDayPress(d)}
                      accessibilityRole="button"
                      accessibilityLabel={formatDisplayDate(d)}
                      accessibilityState={{ disabled: ds.disabled, selected: ds.selected || !!ds.inRange }} aria-pressed={ds.selected || !!ds.inRange}
                      disabled={ds.disabled}
                    >
                      {band ? (
                        <View pointerEvents="none" style={[
                          s.band,
                          ds.rangeStart && s.bandStart,
                          ds.rangeEnd && s.bandEnd,
                          !ds.rangeStart && (ci === 0 || !row[ci - 1]) && s.bandLeft,
                          !ds.rangeEnd && (ci === 6 || !row[ci + 1]) && s.bandRight,
                        ]} />
                      ) : null}
                      <View style={[s.dayCircle, ds.selected && s.daySelected]}>
                        <Text maxFontSizeMultiplier={maxTextScale.tight} style={[
                          s.dayText,
                          ds.disabled && s.dayDisabled,
                          ds.blocked && s.dayBlockedText,
                          between && s.dayInRangeText,
                          ds.selected && s.daySelectedText,
                        ]}>
                          {d.getDate()}
                        </Text>
                        {ds.today ? <View style={[s.todayDot, between && s.todayDotOnInk, ds.selected && s.todayDotOnOrange]} /> : null}
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            ))}

            {/* Blocked-dates note */}
            {disabledSet.size > 0 && (
              <Text style={[field.hint, s.blockedNote]}>
                {disabledDatesNote ?? 'Crossed-out dates are unavailable.'}
              </Text>
            )}
          </ScrollView>

          <View style={s.footer}>
            <Pressable accessibilityRole="button" disabled={isDisabled(today)} accessibilityState={{ disabled: isDisabled(today) }} onPress={handleToday} style={({ pressed }) => [sheet.second, s.quick, isDisabled(today) && sheet.off, pressed && choice.pressed]}>
              <Text style={sheet.secondText} maxFontSizeMultiplier={maxTextScale.control}>Today</Text>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={handleClear} style={({ pressed }) => [sheet.second, s.quick, pressed && choice.pressed]}>
              <Text style={sheet.secondText} maxFontSizeMultiplier={maxTextScale.control}>Clear</Text>
            </Pressable>
            <Pressable
              style={({ pressed }) => [sheet.main, s.confirm, !canConfirm && sheet.mainOff, pressed && choice.pressed]}
              accessibilityRole="button"
              accessibilityState={{ disabled: !canConfirm }}
              onPress={handleConfirm}
              disabled={!canConfirm}
            >
              <Text style={[sheet.mainText, !canConfirm && sheet.mainTextOff]} maxFontSizeMultiplier={maxTextScale.control}>
                {mode === 'range' && selectingEnd && rangeStart && !rangeEnd
                  ? 'Skip end date'
                  : 'Confirm'}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

/** One half of the ticket: the day in large print, or what is still to be picked. */
function Chosen({ label, day, waiting }: { label: string; day: Date | null; waiting: string }) {
  return (
    <View style={s.chosen} accessible accessibilityLabel={`${label}: ${day ? formatDisplayDate(day) : waiting}`}>
      <Text style={s.chosenLabel}>{day ? `${label}, ${formatISODay(toISODate(day), 'en-US', { weekday: 'long' })}` : label}</Text>
      {day
        ? <Text style={s.chosenDay} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={maxTextScale.tight}>{`${monthName(day.getMonth()).slice(0, 3)} ${day.getDate()}`}</Text>
        : <Text style={s.chosenWaiting} maxFontSizeMultiplier={maxTextScale.control}>{waiting}</Text>}
    </View>
  );
}

/** Tall enough for a thumb. The width is a seventh of the sheet. */
const CELL = 48;

const s = StyleSheet.create({
  sheet: { maxHeight: '94%' },
  scroll: { flexGrow: 0, flexShrink: 1 },
  inside: { paddingHorizontal: space.md, paddingBottom: space.sm },

  ticket: { flexDirection: 'row', backgroundColor: brand.ink, borderRadius: corner.ticket, overflow: 'hidden', marginHorizontal: space.sm, marginBottom: space.lg, minHeight: 84 },
  chosen: { flex: 1, minWidth: 0, justifyContent: 'center', paddingHorizontal: space.lg, paddingVertical: 14, gap: 2 },
  chosenLabel: { fontSize: 13, lineHeight: 17, fontWeight: '600', color: brand.onInk },
  chosenDay: { ...displayText(30), color: brand.paper },
  chosenWaiting: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.paper },

  monthNav: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.sm, marginBottom: space.md },
  monthLabel: { flex: 1, color: brand.ink },
  year: { fontSize: 20, letterSpacing: -0.6, color: brand.secondary, fontWeight: '700' },
  navBtn: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },

  dayLabels: { flexDirection: 'row', marginBottom: 2 },
  dayLabel: { flex: 1, textAlign: 'center', fontSize: 13, lineHeight: 18, fontWeight: '600', color: brand.secondary },
  row: { flexDirection: 'row' },
  cell: { flex: 1, height: CELL, alignItems: 'center', justifyContent: 'center' },
  cellPressed: { opacity: 0.6 },
  band: { position: 'absolute', top: 3, bottom: 3, left: -0.5, right: -0.5, backgroundColor: brand.ink },
  bandStart: { left: '50%' },
  bandEnd: { right: '50%' },
  bandLeft: { borderTopLeftRadius: 21, borderBottomLeftRadius: 21 },
  bandRight: { borderTopRightRadius: 21, borderBottomRightRadius: 21 },
  dayCircle: { width: avatar.s42, height: avatar.s42, borderRadius: avatar.s42 / 2, alignItems: 'center', justifyContent: 'center' },
  daySelected: { backgroundColor: brand.orange },
  dayText: { fontSize: 18, lineHeight: 23, fontWeight: '700', letterSpacing: -0.4, color: brand.ink, fontVariant: ['tabular-nums'] },
  dayDisabled: { color: '#A9A9B0', fontWeight: '500' },
  dayBlockedText: { textDecorationLine: 'line-through' },
  dayInRangeText: { color: brand.paper },
  daySelectedText: { color: brand.ink, fontWeight: '900' },
  todayDot: { position: 'absolute', bottom: 4, width: dot.s5, height: dot.s5, borderRadius: dot.s5 / 2, backgroundColor: brand.orange },
  todayDotOnInk: { backgroundColor: brand.accent },
  todayDotOnOrange: { backgroundColor: brand.ink },
  blockedNote: { paddingHorizontal: space.sm, paddingTop: space.md },

  footer: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, paddingHorizontal: 20, paddingTop: space.md },
  quick: { minHeight: 56, paddingHorizontal: 18 },
  confirm: { flexGrow: 1, flexShrink: 1, flexBasis: 120, borderRadius: radius.pill },
});
