/**
 * AvailabilityGrid — day-level grid: rows = members, columns = specific dates.
 *
 * Modes:
 *  trip   — reads member.openDays (trip-scoped) with weeklyDays fallback
 *  circle — reads member.weeklyDays mapped to upcoming calendar dates
 *
 * Layout: sticky left column (member names) + horizontally-scrollable day columns.
 * Tapping a day column header opens a summary modal with free / not-set members
 * and an optional "Plan meetup this day" CTA.
 */
import React, { useState } from 'react';
import {
  View, Text, ScrollView, Pressable, StyleSheet, Platform,
} from 'react-native'; import { Modal } from './ui/Modal.tsx';
import { AvatarImage } from './ui/DisplayMediaImage.tsx';
import { closeThenNavigate } from '../lib/deferredNavigate.ts';
import { localTodayKey } from '../utils/localDate.ts';
import { CalendarPlus, Check, PenLine, X } from 'lucide-react-native';
import { type MemberAvailability, type Weekday } from '../services/availability.ts';
import { space, radius, avatar, icon, maxTextScale } from '../theme/tokens.ts';
import { brand, voice } from '../theme/brand.ts';
import { choice, field, sheet } from './ui/formKit.tsx'; import { spokenValue } from '../lib/spokenValue.ts'; import { primaryIdentityText } from '../lib/displayIdentity.ts';

// ── Layout constants ──────────────────────────────────────────────────────────

const NAME_W  = 112; // sticky left column width
const DAY_W   = 48;  // each day column width
const CELL    = 40;  // square cell size
const HEAD_H  = 60;  // header row height
const ROW_H   = 48;  // member row height

// ── Cell status helpers ───────────────────────────────────────────────────────

export type CellStatus = 'free' | 'unknown' | 'nodata';

const WEEKDAY_IDX = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DAY_ABBR    = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

function hasAnyData(member: MemberAvailability, mode: 'trip' | 'circle'): boolean {
  if (mode === 'trip' && member.openDays != null) {
    return Object.keys(member.openDays).length > 0;
  }
  return Object.keys(member.weeklyDays).length > 0;
}

function getCellStatus(
  member: MemberAvailability,
  date: string,
  mode: 'trip' | 'circle',
): CellStatus {
  if (!hasAnyData(member, mode)) return 'nodata';

  if (mode === 'trip' && member.openDays != null) {
    const override = member.openDays[date];
    if (!override) return 'nodata';
    return override.length > 0 ? 'free' : 'unknown';
  }

  const wd = WEEKDAY_IDX[new Date(date + 'T12:00:00').getDay()] as Weekday;
  return ((member.weeklyDays[wd] ?? []).length > 0) ? 'free' : 'unknown';
}

function dayLabel(date: string): { abbr: string; num: string } {
  const d = new Date(date + 'T12:00:00');
  return { abbr: DAY_ABBR[d.getDay()], num: String(d.getDate()) };
}

function formatFullDate(date: string): string {
  return new Date(date + 'T12:00:00').toLocaleDateString(undefined, {
    weekday: 'long', month: 'short', day: 'numeric',
  });
}

// ── Avatar ────────────────────────────────────────────────────────────────────

function MemberAvatar({ m, size = 22 }: { m: MemberAvailability; size?: number }) {
  return (
    <AvatarImage
      uri={m.avatarUrl}
      user={{ name: m.name ?? undefined, handle: m.handle ?? undefined }}
      size={size}
      bg={brand.ink}
    />
  );
}

// ── Cell ─────────────────────────────────────────────────────────────────────

function Cell({ status, isOwn }: { status: CellStatus; isOwn?: boolean }) {
  return (
    <View style={[
      g.cell,
      status === 'free'    ? g.cellFree    :
      status === 'nodata'  ? g.cellNoData  : g.cellUnknown,
      isOwn && g.cellMine,
    ]}>
      {status === 'free' && <Check size={19} color={brand.ink} strokeWidth={3} />}
      {status === 'nodata' && <Text style={g.cellQ} maxFontSizeMultiplier={maxTextScale.tight}>?</Text>}
    </View>
  );
}

// ── Day summary modal ─────────────────────────────────────────────────────────

interface SummaryProps {
  date: string | null;
  members: MemberAvailability[];
  mode: 'trip' | 'circle';
  onClose: () => void;
  onPlanMeetup?: (date: string) => void;
}

function DaySummaryModal({ date, members, mode, onClose, onPlanMeetup }: SummaryProps) {
  if (!date) return null;

  const freeMembers    = members.filter((m) => getCellStatus(m, date, mode) === 'free');
  const notFreeMembers = members.filter((m) => getCellStatus(m, date, mode) !== 'free');

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <Pressable accessible={false} style={ds.overlay} onPress={onClose}>
        <Pressable accessible={false} style={[sheet.body, ds.sheet]} onPress={() => {}}>
          <View style={ds.head}>
            <Text accessibilityRole="header" style={ds.dateTitle}>{formatFullDate(date)}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Close day summary" style={({ pressed }) => [sheet.close, pressed && choice.pressed]} onPress={onClose} hitSlop={8}>
              <X size={21} color={brand.ink} strokeWidth={2.3} />
            </Pressable>
          </View>

          <ScrollView style={ds.people} showsVerticalScrollIndicator={false}>
          {/* Free */}
          <Text accessibilityRole="header" style={ds.sectionLabel}>Free</Text>
          {freeMembers.length === 0 ? (
            <Text style={ds.empty}>No one has marked this day free yet.</Text>
          ) : (
            freeMembers.map((m) => (
              <Pressable disabled={!m.handle}
                key={m.userId}
                style={ds.memberRow}
                accessibilityRole={m.handle ? 'button' : undefined}
                accessibilityLabel={m.handle ? `View profile, ${primaryIdentityText(m)}` : undefined} accessibilityValue={spokenValue(m.handle && m.quickStatus?.status === 'free_now' && 'Free now')}
                onPress={m.handle ? () => closeThenNavigate(onClose, `/u/${m.handle}`) : undefined}
              >
                <MemberAvatar m={m} size={avatar.s44} />
                <Text style={ds.memberName}>{primaryIdentityText(m)}</Text>
                {m.quickStatus?.status === 'free_now' && (
                  <View style={ds.nowChip}><Text style={ds.nowChipText}>Now</Text></View>
                )}
              </Pressable>
            ))
          )}

          {/* Not free / no data */}
          {notFreeMembers.length > 0 && (
            <>
              <Text accessibilityRole="header" style={[ds.sectionLabel, ds.laterLabel]}>Not set or unavailable</Text>
              {notFreeMembers.map((m) => (
                <View key={m.userId} style={ds.memberRow}>
                  <View style={ds.quietFace}><MemberAvatar m={m} size={avatar.s44} /></View>
                  <Text style={[ds.memberName, ds.quietName]}>{primaryIdentityText(m)}</Text>
                </View>
              ))}
            </>
          )}

          </ScrollView>

          {/* Plan meetup CTA */}
          {onPlanMeetup && (
            <Pressable
              accessibilityRole="button" style={({ pressed }) => [sheet.main, ds.planBtn, pressed && choice.pressed]}
              onPress={() => { onClose(); onPlanMeetup(date); }}
            >
              <CalendarPlus size={20} color={brand.ink} strokeWidth={2.3} />
              <Text style={sheet.mainText}>Plan meetup this day</Text>
            </Pressable>
          )}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export interface AvailabilityGridProps {
  members: MemberAvailability[];
  days: string[];            // YYYY-MM-DD strings
  currentUserId: string;
  mode: 'trip' | 'circle';
  onEditOwn?: () => void;    // called when user taps their own name row
  onPlanMeetup?: (date: string) => void;
  /** Called when user taps a cell in their own row (trip mode only) */
  saving?: boolean;
  onOwnCellPress?: (date: string, status: CellStatus) => void;
  /** Controlled selected day — when provided the day-summary modal opens for this date */
  selectedDay?: string | null;
  /** Called when the grid's selected day changes (header tap or modal close) */
  onSelectedDayChange?: (day: string | null) => void;
}

export function AvailabilityGrid({
  members,
  days,
  currentUserId,
  mode,
  onEditOwn,
  onPlanMeetup,
  saving = false,
  onOwnCellPress,
  selectedDay: externalSelectedDay,
  onSelectedDayChange,
}: AvailabilityGridProps) {
  'use no memo'; const [internalDay, setInternalDay] = useState<string | null>(null);
  // Support controlled (selectedDay prop) and uncontrolled (internal state) modes
  const isControlled = externalSelectedDay !== undefined;
  const selectedDay = isControlled ? (externalSelectedDay ?? null) : internalDay;
  const setSelectedDay = (day: string | null) => {
    if (!isControlled) setInternalDay(day);
    onSelectedDayChange?.(day);
  };

  // Current user first, then alphabetical
  const sorted = [...members].sort((a, b) => {
    if (a.userId === currentUserId) return -1;
    if (b.userId === currentUserId) return 1;
    return (a.name ?? a.handle ?? '').localeCompare(b.name ?? b.handle ?? '');
  });

  if (days.length === 0 || sorted.length === 0) return null;

  return (
    <View>
      <View style={g.root}>
        {/* ── Sticky left column ── */}
        <View style={[g.nameCol, { width: NAME_W }]}>
          {/* spacer matching header height */}
          <View style={{ height: HEAD_H }} />

          {sorted.map((m) => {
            const isMe = m.userId === currentUserId;
            return (
              <Pressable accessibilityRole={isMe && onEditOwn ? "button" : "text"} disabled={!isMe || !onEditOwn}
                key={m.userId}
                style={[g.nameRow, { height: ROW_H }]}
                onPress={isMe ? onEditOwn : undefined}
                hitSlop={4}
              >
                <MemberAvatar m={m} size={icon.s26} />
                <Text
                  style={[g.nameTxt, isMe && g.nameTxtMe]}
                  numberOfLines={1} maxFontSizeMultiplier={maxTextScale.tight}
                >
                  {isMe ? 'You' : primaryIdentityText(m, '…')}
                </Text>
                {isMe && onEditOwn ? <PenLine size={15} color={brand.ink} strokeWidth={2.3} /> : null}
              </Pressable>
            );
          })}
        </View>

        {/* ── Scrollable day columns ── */}
        <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false}>
          <View>
            {/* Day headers */}
            <View style={[g.headerRow, { height: HEAD_H }]}>
              {days.map((d) => {
                const { abbr, num } = dayLabel(d);
                const isToday = d === localTodayKey();
                return (
                  <Pressable
                    key={d}
                    style={[g.dayHead, { width: DAY_W, height: HEAD_H }, isToday && g.dayHeadToday]}
                    accessibilityRole="button" accessibilityLabel={`Day summary, ${formatFullDate(d)}`} accessibilityValue={spokenValue(isToday && "Today")}
                    onPress={() => setSelectedDay(d)}
                  >
                    <Text style={[g.dayAbbr, isToday && g.dayAbbrToday]} maxFontSizeMultiplier={maxTextScale.tight}>{abbr}</Text>
                    <Text style={[g.dayNum, isToday && g.dayNumToday]} maxFontSizeMultiplier={maxTextScale.tight}>{num}</Text>
                  </Pressable>
                );
              })}
            </View>

            {/* Member rows */}
            {sorted.map((m) => {
              const isMe = m.userId === currentUserId;
              return (
                <View key={m.userId} style={[g.memberRow, { height: ROW_H }]}>
                  {days.map((d) => {
                    const status = getCellStatus(m, d, mode);
                    if (isMe && onOwnCellPress) {
                      const inherited = mode === 'trip' && m.openDays == null;
                      const editableStatus = inherited ? 'nodata' : status;
                      return (
                        <Pressable
                          key={d}
                          style={[g.cellWrap, { width: DAY_W, height: ROW_H }]}
                          accessibilityRole="button"
                          accessibilityLabel={`Edit my availability, ${formatFullDate(d)}`}
                          disabled={saving} accessibilityState={{busy:saving,disabled:saving}}
                          accessibilityValue={{text:inherited ? 'No trip override' : status === 'free' ? 'Free' : status === 'nodata' ? 'Not set' : 'Busy'}}
                          onPress={() => onOwnCellPress(d, editableStatus)}
                          hitSlop={2}
                        >
                          <Cell status={status} isOwn />
                        </Pressable>
                      );
                    }
                    return (
                      <View key={d} style={[g.cellWrap, { width: DAY_W, height: ROW_H }]}>
                        <Cell status={status} />
                      </View>
                    );
                  })}
                </View>
              );
            })}
          </View>
        </ScrollView>
      </View>

      {/* Legend */}
      <View style={g.legend}>
        <View style={[g.legendDot, g.cellFree]} />
        <Text style={g.legendTxt}>Free</Text>
        <View style={[g.legendDot, g.cellUnknown]} />
        <Text style={g.legendTxt}>Not set</Text>
        <View style={[g.legendDot, g.cellNoData]}><Text style={g.legendQ} maxFontSizeMultiplier={1}>?</Text></View>
        <Text style={g.legendTxt}>No data</Text>
      </View>

      {/* Day summary modal */}
      <DaySummaryModal
        date={selectedDay}
        members={sorted}
        mode={mode}
        onClose={() => setSelectedDay(null)}
        onPlanMeetup={onPlanMeetup}
      />
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const g = StyleSheet.create({
  root: { flexDirection: 'row', overflow: 'hidden' },

  nameCol: { flexShrink: 0 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingRight: 8 },
  nameTxt: { flexShrink: 1, fontSize: 14, lineHeight: 18, fontWeight: '600', letterSpacing: -0.2, color: brand.ink },
  nameTxtMe: { fontWeight: '800' },

  headerRow: { flexDirection: 'row' },
  dayHead: { alignItems: 'center', justifyContent: 'center', borderRadius: 16 },
  dayHeadToday: { backgroundColor: brand.ink },
  dayAbbr: { fontSize: 12, lineHeight: 16, fontWeight: '600', color: brand.secondary },
  dayAbbrToday: { color: brand.onInk },
  dayNum: { fontSize: 20, lineHeight: 24, fontWeight: '800', letterSpacing: -0.6, color: brand.ink, fontVariant: ['tabular-nums'] },
  dayNumToday: { color: brand.paper },

  memberRow: { flexDirection: 'row' },
  cellWrap: { alignItems: 'center', justifyContent: 'center' },
  cell: { width: CELL, height: CELL, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  cellFree:    { backgroundColor: brand.orange },
  cellUnknown: { backgroundColor: '#E2E3E8' },
  cellNoData:  { backgroundColor: 'transparent', borderWidth: 1.5, borderColor: '#D3D4DA' },
  cellMine:    { borderWidth: 2, borderColor: brand.ink },
  cellQ: { fontSize: 14, lineHeight: 18, fontWeight: '700', color: brand.secondary },

  legend: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: space.md, flexWrap: 'wrap' },
  legendDot: { width: 18, height: 18, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
  legendQ: { fontSize: 10, lineHeight: 12, fontWeight: '700', color: brand.secondary },
  legendTxt: { fontSize: 13, lineHeight: 18, fontWeight: '600', color: brand.secondary, marginRight: 8 },
});

const ds = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(20,20,22,0.55)', justifyContent: 'flex-end' },
  sheet: { paddingHorizontal: 20, paddingBottom: Platform.OS === 'ios' ? 40 : space.xl, maxHeight: '82%' },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, marginBottom: space.md },
  dateTitle: { ...voice.section, fontSize: 29, lineHeight: 33, flex: 1, paddingTop: 4, color: brand.ink },
  // Its own height, and no more than the sheet leaves: a circle can have more people than fit.
  people: { flexGrow: 0, flexShrink: 1 },
  sectionLabel: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.45, color: brand.ink, marginBottom: space.xs },
  laterLabel: { marginTop: space.lg },
  empty: { ...field.hint, fontSize: 16, lineHeight: 22, marginBottom: space.sm },
  memberRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 60 },
  memberName: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink, flex: 1 },
  quietFace: { opacity: 0.55 },
  quietName: { fontWeight: '600', color: brand.secondary },
  nowChip: { backgroundColor: brand.orange, paddingHorizontal: 12, paddingVertical: 5, borderRadius: radius.pill },
  nowChipText: { fontSize: 13, lineHeight: 17, fontWeight: '800', color: brand.ink },
  planBtn: { marginTop: space.lg },
});
