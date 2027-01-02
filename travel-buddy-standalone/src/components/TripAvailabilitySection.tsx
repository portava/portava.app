/**
 * TripAvailabilitySection — day-level availability grid for a trip's members.
 *
 * Columns = trip dates (startDate → endDate, max 30, from today onwards).
 * Rows    = accepted trip members.
 * Cells   = green (free) / grey (not set) / dim (no data).
 *
 * Above the grid: BestDaysBanner showing up to 3 days where ≥2 members overlap.
 * Tapping a column header or banner chip opens a day-summary modal.
 * "Plan meetup this day" fires onPlanMeetup(date) so the parent
 * can open MeetupCreationSheet pre-filled.
 *
 * Own-row cells are tappable — opens an inline toggle sheet (free/busy/clear).
 * Optimistic update is applied immediately; reverted on API error.
 */
import React, { useCallback, useState } from 'react'; import { showAlert } from '../lib/showAlert.ts';
import {
  View, Text, Pressable, StyleSheet, ActivityIndicator,
  Platform,
} from 'react-native'; import { Modal } from './ui/Modal.tsx';
import { router } from 'expo-router';
import { usePrivateSurfaceKey, usePrivateFocusEffect } from '../hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import { CalendarCheck, CalendarX, Check, ChevronDown, ChevronUp, Eraser, X } from 'lucide-react-native';
import {
  getTripAvailability, patchTripOpenDays,
  type MemberAvailability, type TimeBlock,
} from '../services/availability.ts';
import { AvailabilityGrid, type CellStatus } from './AvailabilityGrid.tsx';
import { BestDaysBanner } from './BestDaysBanner.tsx';
import { avatar } from '../theme/tokens.ts';
import { brand, corner, voice } from '../theme/brand.ts';
import { SIDE, tripCard } from '../features/trips/shared/tripLook.tsx';
import { sheet } from './ui/formKit.tsx';
import { localDateKey } from '../utils/localDate.ts';

// ── Helpers ───────────────────────────────────────────────────────────────────

const ALL_BLOCKS: TimeBlock[] = ['morning', 'afternoon', 'evening', 'late'];

function generateTripDays(startDate?: string, endDate?: string): string[] {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const tripStart = startDate ? new Date(startDate + 'T00:00:00') : today;
  const start     = tripStart >= today ? tripStart : today;

  const tripEnd = endDate
    ? new Date(endDate + 'T00:00:00')
    : new Date(start.getTime() + 13 * 86_400_000);

  const maxEnd = new Date(start.getTime() + 29 * 86_400_000);
  const end    = tripEnd < maxEnd ? tripEnd : maxEnd;

  const days: string[] = [];
  const cur = new Date(start);
  while (cur <= end) {
    days.push(localDateKey(cur)); // LOCAL day — cur is built from local midnight
    cur.setDate(cur.getDate() + 1);
  }
  return days;
}

function formatShortDate(date: string): string {
  return new Date(date + 'T12:00:00').toLocaleDateString(undefined, {
    weekday: 'short', month: 'short', day: 'numeric',
  });
}

const COLLAPSE_THRESHOLD = 7;

// ── Cell toggle bottom sheet ──────────────────────────────────────────────────

interface CellEditSheetProps {
  date: string | null;
  currentStatus: CellStatus;
  onChoose: (choice: 'free' | 'busy' | 'clear') => void;
  onClose: () => void;
}

function CellEditSheet({ date, currentStatus, onChoose, onClose }: CellEditSheetProps) {
  if (!date) return null;

  const options: { key: 'free' | 'busy' | 'clear'; label: string; Icon: typeof CalendarCheck; active: boolean }[] = [
    { key: 'free',  label: 'Mark as Free',  Icon: CalendarCheck, active: currentStatus === 'free' },
    { key: 'busy',  label: 'Mark as Busy',  Icon: CalendarX,     active: currentStatus === 'unknown' },
    { key: 'clear', label: 'Clear',         Icon: Eraser,        active: currentStatus === 'nodata' },
  ];

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <Pressable accessible={false} tabIndex={-1} style={ts.overlay} onPress={onClose}>
        <Pressable accessible={false} tabIndex={-1} style={ts.sheet} onPress={() => {}}>
          <Pressable accessibilityRole="button" accessibilityLabel="Close availability editor" style={ts.closeBtn} onPress={onClose}>
            <X size={21} strokeWidth={2.3} color={brand.ink} />
          </Pressable>

          <Text accessibilityRole="header" style={ts.sheetTitle}>{formatShortDate(date)}</Text>
          <Text style={ts.sheetSub}>Update your availability for this day</Text>

          {options.map((opt) => (
            <Pressable
              key={opt.key} accessibilityRole="radio" accessibilityState={{checked:opt.active}} aria-checked={opt.active}
              accessibilityLabel={opt.key === 'free' ? 'Mark as Free' : opt.key === 'busy' ? 'Mark as Busy' : 'Clear'}
              style={({ pressed }) => [ts.optionRow, opt.active && ts.optionRowActive, pressed && { opacity: 0.85 }]}
              onPress={() => { onChoose(opt.key); onClose(); }}
            >
              <opt.Icon size={23} strokeWidth={2.2} color={opt.active ? brand.paper : brand.ink} />
              <Text style={[ts.optionLabel, opt.active && ts.optionLabelActive]}>
                {opt.label}
              </Text>
              {opt.active && <Check size={22} strokeWidth={2.6} color={brand.paper} />}
            </Pressable>
          ))}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

// ── Component ─────────────────────────────────────────────────────────────────

interface Props {
  tripId: string;
  currentUserId: string;
  startDate?: string;
  endDate?: string;
  onPlanMeetup?: (date: string) => void;
}

export function TripAvailabilitySection(props: Props) {
  const scope = usePrivateSurfaceKey();
  return <TripAvailability key={JSON.stringify([scope,props.currentUserId,props.tripId,props.startDate,props.endDate])} {...props}/>;
}

function TripAvailability({
  tripId,
  currentUserId,
  startDate,
  endDate,
  onPlanMeetup,
}: Props) {
  'use no memo'; const [members,     setMembers]     = useState<MemberAvailability[]>([]);
  const [bestDays,    setBestDays]    = useState<{ date: string; count: number }[]>([]);
  const [loading,     setLoading]     = useState(true);
  const [error,       setError]       = useState<string | null>(null);
  const [collapsed,   setCollapsed]   = useState(false);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [editSheet,   setEditSheet]   = useState<{ date: string; status: CellStatus } | null>(null);

  const active = React.useRef<AbortController | null>(null);
  const saving = React.useRef(false);
  const [pending, setPending] = useState(false);
  const load = useCallback(async () => {
    const controller = active.current;
    if (!controller || controller.signal.aborted) return;
    const owner = captureMessagingOwnerRequest();
    setLoading(true);
    setError(null);
    setMembers([]);
    setBestDays([]);
    setSelectedDay(null);
    setEditSheet(null);
    if (!owner || owner.ownerId !== currentUserId) {
      setLoading(false);
      setError('Sign in again to view availability.');
      return;
    }
    const res = await getTripAvailability(tripId,{owner,signal:controller.signal});
    if (controller.signal.aborted || !owner.isCurrent()) return;
    setLoading(false);
    if (res.ok && res.data) {
      const ms = res.data.members;
      setMembers(ms);
      setBestDays(res.data.bestDays);
      if (ms.length > COLLAPSE_THRESHOLD) setCollapsed(true);
    } else setError('Could not load trip availability.');
  }, [tripId,currentUserId]);

  usePrivateFocusEffect(useCallback(() => {
    const controller = new AbortController();
    active.current = controller;
    void load();
    return () => {
      controller.abort();
      active.current = null;
      saving.current = false;
      setPending(false);
      setMembers([]);
      setBestDays([]);
      setSelectedDay(null);
      setEditSheet(null);
      setLoading(true);
    };
  }, [load]));

  // ── Own-cell tap handler ────────────────────────────────────────────────────
  const handleOwnCellPress = useCallback((date: string, status: CellStatus) => {
    if (active.current && !saving.current) setEditSheet({ date, status });
  }, []);

  // ── Toggle choice → optimistic update → API ─────────────────────────────────
  const handleToggle = useCallback(async (choice: 'free' | 'busy' | 'clear') => {
    const me = members.find((m) => m.userId === currentUserId);
    if (!me) return;

    const prevOpenDays = me.openDays ?? {};
    const date = editSheet?.date;
    const controller = active.current;
    const owner = captureMessagingOwnerRequest();
    if (!date || !controller || controller.signal.aborted || saving.current || !owner || owner.ownerId !== currentUserId) return;
    saving.current = true;
    setPending(true);

    const newOpenDays: Record<string, TimeBlock[]> = { ...prevOpenDays };
    if (choice === 'free')       newOpenDays[date] = ALL_BLOCKS;
    else if (choice === 'busy')  newOpenDays[date] = [];
    else                         delete newOpenDays[date];

    setMembers((prev) =>
      prev.map((m) => m.userId === currentUserId ? { ...m, openDays: newOpenDays } : m),
    );

    const result = await patchTripOpenDays(tripId, newOpenDays, {owner,signal:controller.signal});
    if (controller.signal.aborted || !owner.isCurrent()) return;
    if (!result.ok) {
      showAlert('Could not confirm the update', 'Checking the saved availability again.');
      await load();
    }
    if (controller.signal.aborted || !owner.isCurrent()) return;
    saving.current = false;
    setPending(false);
  }, [members, currentUserId, editSheet, tripId, load]);

  const days      = generateTripDays(startDate, endDate);
  const freeNow   = members.filter((m) => m.quickStatus?.status === 'free_now').length;
  const canToggle = members.length > COLLAPSE_THRESHOLD;

  if (loading) {
    return (
      <View style={s.wrap}>
        <View style={s.headRow}>
          <Text accessibilityRole="header" style={s.heading}>Member Availability</Text>
        </View>
        <View style={s.center}>
          <ActivityIndicator color={brand.ink} />
        </View>
      </View>
    );
  }

  if (error) return (
    <View style={s.wrap}>
      <Text accessibilityRole="alert" style={s.noDates}>{error}</Text>
      <Pressable accessibilityRole="button" style={s.editBtn} onPress={load}>
        <Text style={s.editBtnText}>Retry availability</Text>
      </Pressable>
    </View>
  );
  if (members.length === 0) return null;

  return (
    <View style={s.wrap}>
      {/* Header — tappable to collapse if large group */}
      <Pressable accessibilityRole={canToggle ? "button" : "header"} disabled={!canToggle} accessibilityState={canToggle ? { expanded: !collapsed } : undefined} aria-expanded={canToggle ? !collapsed : undefined}
        style={s.headRow}
        onPress={canToggle ? () => setCollapsed((v) => !v) : undefined}
        hitSlop={4}
      >
        <Text style={s.heading}>Member Availability</Text>

        {freeNow > 0 && (
          <View style={s.badge}>
            <Text style={s.badgeText}>{freeNow} free now</Text>
          </View>
        )}

        {canToggle && (
          collapsed
            ? <ChevronDown size={24} strokeWidth={2.3} color={brand.ink} />
            : <ChevronUp   size={24} strokeWidth={2.3} color={brand.ink} />
        )}
      </Pressable>

      {/* Best days banner — above the grid */}
      {!collapsed && bestDays.length > 0 && (
        <BestDaysBanner
          bestDays={bestDays}
          totalMembers={members.length}
          onDayPress={(date) => setSelectedDay(date)}
        />
      )}

      {/* Grid */}
      {!collapsed && (
        <View style={s.card}>
          {days.length > 0 ? (
            <AvailabilityGrid
              members={members}
              days={days}
              currentUserId={currentUserId}
              mode="trip"
              onEditOwn={() => router.push('/availability')}
              onPlanMeetup={onPlanMeetup}
              saving={pending}
              onOwnCellPress={handleOwnCellPress}
              selectedDay={selectedDay}
              onSelectedDayChange={setSelectedDay}
            />
          ) : (
            <Text style={s.noDates}>
              Add trip dates to see the day-by-day availability grid.
            </Text>
          )}

          <Pressable accessibilityRole="button" style={s.editBtn} onPress={() => router.push('/availability')}>
            <Text style={s.editBtnText}>Update my availability</Text>
          </Pressable>
        </View>
      )}

      {canToggle && collapsed && (
        <Pressable accessibilityRole="button" style={s.editBtn} onPress={() => setCollapsed(false)}>
          <Text style={s.editBtnText}>Show all {members.length} members</Text>
        </Pressable>
      )}

      {/* Cell edit sheet */}
      <CellEditSheet
        date={editSheet?.date ?? null}
        currentStatus={editSheet?.status ?? 'nodata'}
        onChoose={handleToggle}
        onClose={() => setEditSheet(null)}
      />
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  wrap:    { paddingHorizontal: SIDE, marginTop: 36, gap: 14 },
  headRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 6 },
  heading: { ...voice.section, color: brand.ink, flexGrow: 1, flexShrink: 1 },
  badge: { paddingHorizontal: 12, paddingVertical: 5, borderRadius: 14, backgroundColor: brand.orange },
  badgeText: { fontSize: 14, lineHeight: 18, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },
  card: { padding: 16, gap: 14, borderRadius: corner.card, backgroundColor: brand.soft },
  center:      { height: 60, alignItems: 'flex-start', justifyContent: 'center' },
  noDates:     tripCard.body,
  editBtn:     { ...tripCard.button, backgroundColor: brand.ink },
  editBtnText: { ...tripCard.buttonText, color: brand.paper },
});

const ts = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(20,20,22,0.55)', justifyContent: 'flex-end' },
  sheet: { ...sheet.body, paddingHorizontal: 20, paddingBottom: Platform.OS === 'ios' ? 40 : 28, gap: 10 },
  closeBtn: { position: 'absolute', top: 18, right: 18, zIndex: 1, width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  sheetTitle: { ...sheet.title, flex: undefined, paddingRight: 56 },
  sheetSub:   { ...tripCard.body, color: brand.secondary, marginBottom: 8 },
  optionRow: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 60, paddingHorizontal: 20, paddingVertical: 14, borderRadius: 30, backgroundColor: brand.soft },
  optionRowActive: { backgroundColor: brand.ink },
  optionLabel:       { ...tripCard.title, flex: 1 },
  optionLabelActive: { color: brand.paper },
});
